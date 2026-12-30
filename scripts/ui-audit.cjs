#!/usr/bin/env node
'use strict';
// CO-141 · Garde-fou d'alignement : ouvre chaque page de Cockpit (téléphone, tablette, bureau) dans Chromium headless,
// lance l'audit de public/align-audit.js et compare le résultat à la référence tests/fixtures/ui-align-baseline.json.
// Tout défaut absent de la référence fait échouer (code 1) : un développement ne peut plus ajouter de décalage sans le voir.
//   node scripts/ui-audit.cjs                       audit complet (serveur lancé dans un bac à sable)
//   node scripts/ui-audit.cjs --pages overview --views desktop --shots /tmp/regle   captures annotées
//   node scripts/ui-audit.cjs --update              retire de la référence les défauts corrigés (elle ne fait que diminuer)
//   node scripts/ui-audit.cjs --update --accept "raison"   y admet un défaut nouveau, choix assumé et daté (_accepted)
//   node scripts/ui-audit.cjs --all                 liste aussi les défauts déjà connus
//   node scripts/ui-audit.cjs --views desktop --pages overview --probe "[...document.querySelectorAll('.widget')].map(e => e.getBoundingClientRect().left)"
// Sans Chromium (CI, poste Windows) : « ignoré », code 0. COCKPIT_CHROMIUM change le chemin du navigateur.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { devtools, launch, stopTree, freePort, respond, memAvailableMb } = require('./visual-check.cjs');

const ROOT = path.join(__dirname, '..');
const BASELINE = path.join(ROOT, 'tests', 'fixtures', 'ui-align-baseline.json');
const { homeScript, HOME_READY, projectsScript, PROJECTS_READY } = require('./ui-audit-home.cjs');
// « @maison » (CO-148) : la même page avec une maison Home Assistant connectée (pièces, lampes, capteurs… de démonstration, ui-audit-home.cjs).
const PAGES = ['overview', 'agents', 'projects', 'home', 'news', 'tv', 'games', 'system', 'overview@maison', 'home@maison', 'system@maison', 'system@maison2', 'projects@tableau', 'projects@grille'];
// « @tableau » et « @grille » (CO-158) : la page Projets avec des projets et une tâche de démonstration, sur téléphone seulement.
const PROJECT_VIEWS = { tableau: 'board', grille: 'grid' };
const VIEWS = {
  phone: { width: 390, height: 844, mobile: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' },
  tablet: { width: 1180, height: 820, mobile: true },
  // Un ordinateur affiche la même disposition que la tablette, en plus large (CO-147).
  desktop: { width: 1440, height: 900, mobile: false }
};
const THEMES = ['instrument'];
// Heure figée (l'horloge et les dates changent la largeur des textes) : 15 janvier 2026, 10 h 00, puis le temps s'écoule.
const FROZEN = Date.UTC(2026, 0, 15, 9, 0, 0);
const sleep = ms => new Promise(r => setTimeout(r, ms));

function parse(argv) {
  const o = { pages: PAGES, views: Object.keys(VIEWS), themes: THEMES, url: '', shots: '', update: false, all: false, json: false, baseline: BASELINE, settle: 1500, probe: '', parallel: 3 };
  for (let i = 0; i < argv.length; i++) {
    const [key, inline] = argv[i].split(/=(.*)/s), value = () => { const v = inline ?? argv[++i]; if (v === undefined) throw new Error(key + ' : valeur attendue.'); return v; };
    const list = (v, known, what) => { const l = v.split(',').map(s => s.trim()).filter(Boolean); const bad = l.filter(x => !known.includes(x)); if (bad.length || !l.length) throw new Error(`${what} inconnu(s) : ${bad.join(', ') || '(vide)'} — choix : ${known.join(', ')}`); return l; };
    if (key === '--pages') o.pages = list(value(), PAGES, 'Page');
    else if (key === '--views') o.views = list(value(), Object.keys(VIEWS), 'Écran');
    else if (key === '--themes') o.themes = list(value(), THEMES, 'Thème');
    else if (key === '--url') o.url = value();
    else if (key === '--shots') o.shots = value();
    else if (key === '--baseline') o.baseline = path.resolve(value());
    else if (key === '--settle') o.settle = Number(value());
    else if (key === '--probe') o.probe = value();
    else if (key === '--parallel') { o.parallel = Number(value()); if (!(o.parallel >= 1 && o.parallel <= 6)) throw new Error('--parallel : entre 1 et 6.'); }
    else if (key === '--update') o.update = true;
    else if (key === '--accept') { o.accept = value().trim(); if (!o.accept) throw new Error('--accept : raison attendue.'); }
    else if (key === '--all') o.all = true;
    else if (key === '--json') o.json = true;
    else throw new Error('Option inconnue : ' + argv[i]);
  }
  return o;
}
const keyOf = (theme, view, page) => `${theme}/${view}/${page}`;
// (La clé « _accepted » de la référence garde l'historique des défauts admis ; ce n'est pas une vue.)
// Différence avec la référence : seuls les constats nouveaux comptent (clé = règle, bord, sélecteurs ; pas les pixels).
function compare(found, baseline) {
  const fresh = {};
  for (const [where, issues] of Object.entries(found)) {
    const known = new Set(Array.isArray(baseline[where]) ? baseline[where] : []);
    const extra = issues.filter(i => !known.has(i.key));
    if (extra.length) fresh[where] = extra;
  }
  return fresh;
}
const readBaseline = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };

// Préparation de chaque chargement : page, thème, horloge. Exécuté avant les scripts de Cockpit.
const prelude = (page, theme) => (([name, home]) => `(() => {
  try { localStorage.setItem('mb.page', ${JSON.stringify(JSON.stringify(name))}); localStorage.setItem('mb.theme', ${JSON.stringify(JSON.stringify(theme))}); localStorage.setItem('mb.da3', 'true'); } catch {}
  const Real = Date, start = Real.now(), shift = ${FROZEN} - start;
  class Frozen extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + shift); } static now() { return Real.now() + shift; } }
  globalThis.Date = Frozen;
})();${PROJECT_VIEWS[home] ? projectsScript(PROJECT_VIEWS[home]) : home ? homeScript(home === 'maison2') : ''}`)(page.split('@'));

async function auditAll(options, { chromium, env = process.env, log = () => {} } = {}) {
  const source = fs.readFileSync(path.join(ROOT, 'public', 'align-audit.js'), 'utf8');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-regle-'));
  const track = [];
  // Le serveur réécrit public/runtime.json (fichier suivi, propre à chaque machine) : remis tel quel à la fin.
  const runtimeFile = path.join(ROOT, 'public', 'runtime.json'), runtimeBefore = fs.existsSync(runtimeFile) ? fs.readFileSync(runtimeFile) : null;
  let server = null, browser = null;
  try {
    let base = options.url;
    if (!base) {
      const port = await freePort();
      // Bac à sable : état vide, veille figée (ui-audit-server.cjs), aucune publication possible.
      server = launch(process.execPath, [path.join(__dirname, 'ui-audit-server.cjs')], { cwd: tmp, env: { ...env, PORT: String(port), HOST: '127.0.0.1', COCKPIT_STATE_DIR: path.join(tmp, 'state'), COCKPIT_WORKSPACES: path.join(tmp, 'ws'),
        COCKPIT_DEPLOYER_URL: 'http://127.0.0.1:9', COCKPIT_DEPLOYER_TOKEN: 'x', COCKPIT_DIRECT: '0' } });
      track.push(server);
      base = 'http://127.0.0.1:' + port;
      const deadline = Date.now() + 60000;
      while (!(await respond(base + '/'))) {
        if (server.exitCode !== null) throw new Error('Le serveur s’est arrêté : ' + server.output.trim().split('\n').slice(-3).join(' | '));
        if (Date.now() > deadline) throw new Error('Le serveur ne répond pas après 60 s.');
        await sleep(300);
      }
    }
    const profile = path.join(tmp, 'chromium');
    browser = launch(chromium, ['--headless=new', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--mute-audio', '--force-device-scale-factor=1',
      '--user-data-dir=' + profile, '--remote-debugging-port=0', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), 'about:blank'], { env });
    track.push(browser);
    let port = '';
    for (const deadline = Date.now() + 20000; !port; await sleep(100)) {
      if (browser.exitCode !== null) throw new Error('Chromium s’est arrêté : ' + browser.output.trim().split('\n').at(-1));
      if (Date.now() > deadline) throw new Error('Chromium ne démarre pas.');
      try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim(); } catch { /* pas encore */ }
    }
    // Plusieurs onglets en parallèle, chacun dans son propre contexte (stockage local séparé : page et thème ne se mélangent pas).
    const browserWs = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl;
    const root = devtools(browserWs); await root.opened;
    const userAgent = (await root.send('Browser.getVersion')).userAgent.replace('HeadlessChrome', 'Chrome');
    const errors = [], found = {};
    const jobs = options.themes.flatMap(theme => options.views.map(view => ({ theme, view })));
    async function worker() {
      const { browserContextId } = await root.send('Target.createBrowserContext');
      const { targetId } = await root.send('Target.createTarget', { url: 'about:blank', browserContextId });
      const cdp = devtools(`ws://127.0.0.1:${port}/devtools/page/${targetId}`);
      await cdp.opened;
      let loaded = () => {}, script = null;
      cdp.on((method, p) => {
        if (method === 'Page.loadEventFired') loaded();
        else if (method === 'Runtime.exceptionThrown') errors.push(p.exceptionDetails?.exception?.description?.split('\n')[0] || p.exceptionDetails?.text);
      });
      await Promise.all(['Page.enable', 'Runtime.enable'].map(m => cdp.send(m)));
      const evaluate = async expression => { const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description || r.exceptionDetails.text).split('\n')[0]); return r.result.value; };
      try {
        for (let job = jobs.shift(); job; job = jobs.shift()) {
          const { theme } = job, viewName = job.view, view = VIEWS[viewName];
          await cdp.send('Emulation.setDeviceMetricsOverride', { width: view.width, height: view.height, deviceScaleFactor: 1, mobile: view.mobile });
          await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: view.mobile });
          await cdp.send('Emulation.setUserAgentOverride', { userAgent: view.userAgent || userAgent }).catch(() => {});
          for (const pageId of options.pages) {
            if (viewName !== 'phone' && PROJECT_VIEWS[pageId.split('@')[1]]) continue;
            const mb = memAvailableMb();
            if (mb !== null && mb < 300) throw new Error(`Mémoire disponible insuffisante (${mb} Mo).`);
            if (script) await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: script });
            script = (await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: prelude(pageId, theme) })).identifier;
            const done = new Promise(resolve => { loaded = resolve; });
            await cdp.send('Page.navigate', { url: `${base}/?surface=${viewName === 'desktop' ? 'tablet' : viewName}` });
            await Promise.race([done, sleep(20000)]);
            await evaluate('document.fonts ? document.fonts.ready.then(() => true) : true');
            await sleep(options.settle);
            // Maison de démonstration : mesurée une fois connectée et ses listes arrivées, même sur une machine chargée.
            if (pageId.includes('@')) for (const end = Date.now() + 15000; !await evaluate(PROJECT_VIEWS[pageId.split('@')[1]] ? PROJECTS_READY : HOME_READY); await sleep(200)) if (Date.now() > end) throw new Error(`${pageId} : la démonstration ne s’est pas chargée.`);
            // Les animations figées à leur état final : on mesure la page posée, pas une transition.
            await evaluate(`(() => { const s = document.createElement('style'); s.setAttribute('data-align-ignore', ''); s.textContent = '*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition:none!important;caret-color:transparent!important}'; document.head.append(s); })()`);
            await sleep(150);
            await evaluate(source + ';0');
            const where = keyOf(theme, viewName, pageId);
            // Sonde : une expression évaluée dans la page (mesures avant correction), résultat affiché tel quel.
            if (options.probe) log(`${where} · sonde : ${JSON.stringify(await evaluate(options.probe).catch(e => 'erreur : ' + e.message))}`);
            const issues = await evaluate(`CockpitAlign.report(document.body)`);
            found[where] = issues.map(i => ({ key: i.key, text: i.text, rule: i.rule, delta: i.delta, rectA: i.rectA, rectB: i.rectB }));
            log(`${where} : ${issues.length} constat(s)`);
            if (options.shots) {
              fs.mkdirSync(options.shots, { recursive: true });
              await evaluate(`(() => { const list = ${JSON.stringify(found[where])}; const layer = document.createElement('div'); layer.setAttribute('data-align-ignore', '');
                layer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none';
                for (const [n, i] of list.entries()) for (const [r, c] of [[i.rectA, '#ff2d55'], [i.rectB, '#ffb020']]) { if (!r) continue; const d = document.createElement('div');
                  d.style.cssText = 'position:absolute;box-sizing:border-box;border:1px solid ' + c + ';left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px';
                  if (c === '#ff2d55') { const t = document.createElement('span'); t.textContent = n + 1; t.style.cssText = 'position:absolute;left:-1px;top:-14px;font:600 10px/13px monospace;background:#ff2d55;color:#fff;padding:0 3px'; d.append(t); }
                  layer.append(d); }
                document.body.append(layer); })()`);
              const shot = Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
              fs.writeFileSync(path.join(options.shots, `${theme}-${viewName}-${pageId}.png`), shot);
            }
          }
        }
      } finally { cdp.close(); }
    }
    const lanes = Math.max(1, Math.min(options.parallel, jobs.length));
    await Promise.all(Array.from({ length: lanes }, worker));
    root.close();
    // Ordre stable du rapport (les onglets finissent dans le désordre).
    const order = options.themes.flatMap(t => options.views.flatMap(v => options.pages.map(p => keyOf(t, v, p))));
    const sorted = Object.fromEntries(order.filter(k => found[k]).map(k => [k, found[k]]));
    return { found: sorted, errors: [...new Set(errors)].slice(0, 20) };
  } finally {
    for (const child of track.reverse()) await stopTree(child, 1500);
    if (runtimeBefore && !options.url) { try { if (!fs.readFileSync(runtimeFile).equals(runtimeBefore)) fs.writeFileSync(runtimeFile, runtimeBefore); } catch { /* illisible : laissé tel quel */ } }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function main(argv, { env = process.env, chromium = env.COCKPIT_CHROMIUM || '/usr/bin/chromium', out = s => process.stdout.write(s + '\n') } = {}) {
  const options = parse(argv);
  if (!fs.existsSync(chromium)) { out(`Alignement : ignoré (Chromium introuvable : ${chromium}).`); return 0; }
  const mb = memAvailableMb();
  if (mb !== null && mb < 400) { out(`Alignement : ignoré (mémoire disponible ${mb} Mo).`); return 0; }
  const { found, errors } = await auditAll(options, { chromium, env, log: options.json ? () => {} : options.all || options.shots || options.probe ? out : line => { if (line.includes(' sonde : ')) out(line); } });
  const baseline = readBaseline(options.baseline);
  let fresh = compare(found, baseline);
  // Confirmation : un défaut nouveau doit se reproduire sur un second chargement (une police ou une image tardive ne fait pas échouer).
  if (Object.keys(fresh).length) {
    const again = {};
    for (const where of Object.keys(fresh)) {
      const [theme, view, page] = where.split('/');
      Object.assign(again, (await auditAll({ ...options, themes: [theme], views: [view], pages: [page], shots: '' }, { chromium, env })).found);
    }
    for (const where of Object.keys(fresh)) {
      const still = new Set((again[where] || []).map(i => i.key));
      fresh[where] = fresh[where].filter(i => still.has(i.key));
      if (!fresh[where].length) delete fresh[where];
    }
  }
  const news = Object.values(fresh).reduce((n, l) => n + l.length, 0);
  if (options.update) {
    // La référence ne fait que diminuer : un défaut nouveau n'y entre qu'avec --accept « raison » (choix assumé, écrit dans l'historique).
    if (news && !options.accept) {
      out(`Référence inchangée : ${news} défaut(s) nouveau(x). Corrigez-les, ou acceptez-les explicitement avec --accept "raison".`);
      for (const [where, issues] of Object.entries(fresh)) for (const i of issues) out(`  ✖ ${where} · ${i.text}`);
      return 1;
    }
    const next = { ...baseline };
    for (const [where, issues] of Object.entries(found)) {
      const keep = new Set([...(baseline[where] || []), ...(fresh[where] || []).map(i => i.key)]);
      const list = [...new Set(issues.map(i => i.key))].filter(k => keep.has(k)).sort();
      if (list.length) next[where] = list; else delete next[where];
    }
    if (news) next._accepted = [...(baseline._accepted || []), { date: new Date().toISOString().slice(0, 10), reason: options.accept, keys: Object.entries(fresh).flatMap(([w, l]) => l.map(i => w + ' · ' + i.key)) }];
    const sorted = Object.fromEntries(Object.keys(next).sort().map(k => [k, next[k]]));
    fs.mkdirSync(path.dirname(options.baseline), { recursive: true });
    fs.writeFileSync(options.baseline, JSON.stringify(sorted, null, 1) + '\n');
    out(`Référence réécrite : ${Object.entries(sorted).filter(([k]) => k !== '_accepted').reduce((n, [, l]) => n + l.length, 0)} défaut(s) connu(s) (${path.relative(ROOT, options.baseline)}).`);
    return 0;
  }
  const total = Object.values(found).reduce((n, l) => n + l.length, 0);
  if (options.json) { out(JSON.stringify({ ok: !news, total, fresh, found: options.all ? found : undefined, errors }, null, 1)); return news ? 1 : 0; }
  if (options.all) for (const [where, issues] of Object.entries(found)) for (const i of issues) out(`  ${where} · ${i.text}`);
  if (errors.length) out('Erreurs JavaScript relevées : ' + errors.join(' | '));
  const views = Object.keys(found).length;
  if (!news) { out(total ? `Alignement : OK sur ${views} vues (${total} défaut(s) déjà connu(s) de la référence, aucun nouveau).` : `Alignement : OK, aucun défaut sur ${views} vues.`); return 0; }
  out(`Alignement : ${news} nouveau(x) défaut(s) :`);
  for (const [where, issues] of Object.entries(fresh)) for (const i of issues) out(`  ✖ ${where} · ${i.text}`);
  out('Voir : node scripts/ui-audit.cjs --themes … --views … --pages … --shots /tmp/regle (captures annotées). Corriger le CSS, jamais la référence.');
  return 1;
}

if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => { process.stdout.write('Alignement : échec de l’audit (' + error.message + ')\n'); process.exitCode = 2; });
module.exports = { main, parse, compare, prelude, PAGES, VIEWS };
