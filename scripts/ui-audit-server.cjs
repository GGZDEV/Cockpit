#!/usr/bin/env node
'use strict';
// CO-141 · Serveur de Cockpit pour l'audit d'alignement (scripts/ui-audit.cjs) : le vrai serveur, mais une veille figée.
// Les flux RSS viennent d'ici (titres courts, longs, très longs ; avec et sans image) au lieu d'Internet : d'un passage à
// l'autre, la page mesurée est la même, et un défaut ne dépend pas de l'actualité du jour.
// Variables : PORT, HOST (127.0.0.1), COCKPIT_STATE_DIR (dossier d'état jetable, fourni par ui-audit.cjs).
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { createServer } = require('../server.js');
const { createRss } = require('../rss.cjs');

const port = Number(process.env.PORT || 0), host = process.env.HOST || '127.0.0.1';
const at = hours => new Date(Date.UTC(2026, 0, 15, 9, 0, 0) - hours * 3600e3).toUTCString();
const TITLES = [
  'Court',
  'Un titre de longueur moyenne pour une carte',
  'Un titre nettement plus long, qui passe sur deux lignes au moins dans une carte de la veille et doit rester propre',
  'Unmotsansespacequidébordedesacartesionnelecoupepasproprementàlafindelaligne',
  'Titre avec « guillemets », chiffres 2026 et accents : éàçù',
  'Mise à jour 2.98.0 publiée'
];
const SUMMARY = 'Résumé de l’article : quelques phrases pour remplir deux ou trois lignes, comme un vrai chapeau d’article de presse ou de blog technique.';
function feed(name, n, withImages) {
  const items = Array.from({ length: n }, (_, k) => `<item><title>${TITLES[k % TITLES.length]} (${name} ${k + 1})</title><link>https://exemple.invalid/${name}/${k + 1}</link>`
    + `<guid>${name}-${k + 1}</guid><pubDate>${at(k * 2 + 1)}</pubDate><description>${k % 3 === 2 ? '' : SUMMARY}</description>`
    + (withImages && k % 2 === 0 ? `<enclosure url="http://${host}:${port}/mark.svg" type="image/svg+xml" length="0"/>` : '') + '</item>').join('');
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${name}</title><link>https://exemple.invalid/${name}</link>${items}</channel></rss>`;
}
const FEEDS = { 'www.lemonde.fr': feed('Le Monde', 12, true), 'www.numerama.com': feed('Numerama', 10, true), 'korben.info': feed('Korben', 8, false), 'hnrss.org': feed('Hacker News', 12, false) };
const fetchImpl = async url => {
  const body = FEEDS[new URL(url).hostname];
  if (!body) throw new Error('hors ligne (audit)');
  return new Response(body, { status: 200, headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } });
};
const stateDir = process.env.COCKPIT_STATE_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-audit-'));
const server = createServer({ rss: createRss({ dataDir: path.join(stateDir, 'rss'), fetchImpl }), stateDir });
server.listen(port, host, () => console.log(`Cockpit (audit) prêt : http://${host}:${server.address().port}`));
