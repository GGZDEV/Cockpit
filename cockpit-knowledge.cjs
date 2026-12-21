'use strict';
// CO-134 · Connaissance de Cockpit pour l'assistant : il cherche et lit la documentation et le code de l'instance qui tourne
// (dossier du serveur), pour répondre lui-même aux questions d'architecture, de mode d'emploi ou de faisabilité.
// Lecture seule et liste blanche : documentation, code serveur et interface ; jamais les données, l'état, les secrets
// (web.env, *.env, data/), les dépendances embarquées ni les jeux.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;
const EXT = new Set(['.md', '.cjs', '.js', '.mjs', '.json', '.css', '.html', '.sh', '.example', '.in', '.yml', '.yaml']);
const SKIP_DIRS = new Set(['.git', 'node_modules', 'data', 'vendor', 'integrations', 'easter-egg', 'fonts', 'screenshots', 'schema', 'brand', 'tests', 'design', '.claude', '.github']);
const SECRET = /(^|\/)(web\.env|[^/]*\.env|[^/]*secret[^/]*|[^/]*\.key|[^/]*token[^/]*\.json)$/i;
const MAX_FILE = 400 * 1024;
const fold = value => String(value ?? '').replace(/[’‘]/g, "'").normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function allowed(rel) {
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  const parts = rel.split(/[\\/]/);
  if (parts.some(p => SKIP_DIRS.has(p) || p.startsWith('.') && p !== '.')) return false;
  if (SECRET.test(rel) || /package-lock\.json$|runtime\.json$|browser-status\.json$/.test(rel)) return false;
  return EXT.has(path.extname(rel)) || /\.env\.example$/.test(rel);
}

function createKnowledge({ root = ROOT } = {}) {
  let cache = null, cachedAt = 0;
  // Index des fichiers lisibles (relu au plus toutes les 60 s : le dossier change seulement au déploiement).
  function files() {
    if (cache && Date.now() - cachedAt < 60000) return cache;
    const out = [];
    const walk = dir => {
      let entries = []; try { entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const rel = dir ? dir + '/' + e.name : e.name;
        if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(rel); }
        else if (e.isFile() && allowed(rel)) out.push(rel);
      }
    };
    walk('');
    cache = out.sort(); cachedAt = Date.now();
    return cache;
  }
  const read = rel => { try { const st = fs.statSync(path.join(root, rel)); return st.size > MAX_FILE ? '' : fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return ''; } };

  // Sommaire de la documentation, donné dans les consignes de l'assistant pour qu'il sache où chercher.
  function docIndex() {
    return files().filter(f => f.endsWith('.md') && (f.startsWith('docs/') || ['README.md', 'CHANGELOG.md'].includes(f))).map(f => {
      const title = (read(f).match(/^#\s+(.+)$/m)?.[1] || '').trim().slice(0, 90);
      return f + (title ? ' — ' + title : '');
    }).join('\n');
  }

  // Recherche plein texte : chaque mot (accents et casse ignorés) compte ; la documentation passe avant le code.
  function search(query, { limit = 12 } = {}) {
    const words = [...new Set(fold(query).split(/[^a-z0-9_.-]+/).filter(w => w.length > 2).map(w => w.length > 7 ? w.slice(0, 7) : w))].slice(0, 12); // racine grossière : « synchroniser » trouve « synchronisation »
    if (!words.length) throw Object.assign(new Error('Donnez quelques mots à chercher.'), { status: 400 });
    const results = [];
    for (const rel of files()) {
      const body = read(rel); if (!body) continue;
      const lines = body.split('\n'), folded = fold(body);
      const present = words.filter(w => folded.includes(w) || fold(rel).includes(w));
      if (!present.length) continue;
      const hits = [];
      lines.forEach((line, i) => { const l = fold(line); const n = words.filter(w => l.includes(w)).length; if (n) hits.push({ i, n }); });
      hits.sort((a, b) => b.n - a.n || a.i - b.i);
      const doc = rel.endsWith('.md') ? 2 : 1;
      const score = (present.length / words.length) * 10 * doc + Math.min(hits[0]?.n || 0, 6) + (fold(rel).includes(words[0]) ? 2 : 0);
      results.push({ fichier: rel, score, extraits: hits.slice(0, 3).map(h => ({ ligne: h.i + 1, texte: lines[h.i].trim().slice(0, 240) })) });
    }
    return results.sort((a, b) => b.score - a.score).slice(0, limit).map(({ score, ...r }) => r);
  }

  // Lecture d'un passage (300 lignes au plus) ; le nom peut être partiel (« ASSISTANT-VOCAL » → docs/ASSISTANT-VOCAL.md).
  function readFile(name, from = 1, count = 200) {
    const wanted = String(name || '').trim().replace(/^\.?\//, '');
    const list = files();
    const rel = list.find(f => f === wanted) || list.find(f => f.endsWith('/' + wanted)) || list.find(f => fold(f).includes(fold(wanted)));
    if (!rel) throw Object.assign(new Error('Fichier introuvable ou non lisible : « ' + wanted.slice(0, 80) + ' ».'), { status: 404 });
    const lines = read(rel).split('\n'), start = Math.max(1, Math.floor(Number(from) || 1)), n = Math.max(1, Math.min(300, Math.floor(Number(count) || 200)));
    return { fichier: rel, lignes: start + '-' + Math.min(lines.length, start + n - 1) + ' sur ' + lines.length, texte: lines.slice(start - 1, start - 1 + n).join('\n').slice(0, 24000) };
  }
  return { files, docIndex, search, read: readFile };
}

module.exports = { createKnowledge, allowed };
