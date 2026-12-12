const test = require('node:test');
const assert = require('node:assert/strict');
const { createCollector } = require('../claude-direct.cjs');

const line = value => JSON.stringify(value);
const result = (text, extra = {}) => line({ type: 'result', subtype: 'success', is_error: false, result: text, total_cost_usd: 1, ...extra });

test('a background task finishing after the final answer does not replace it (CO-105)', () => {
  const c = createCollector();
  c.push(result('Récapitulatif complet de la tâche'));
  // La tâche de fond se termine : Claude Code relance un tour, qui rend sa propre réponse (courte).
  c.push(line({ type: 'user', message: { role: 'user', content: '<task-notification>…</task-notification>' } }));
  c.push(result('Rien de nouveau : la capture est terminée.', { total_cost_usd: 2 }));
  const out = c.outcome({ code: 0 });
  assert.equal(out.ok, true);
  assert.match(out.text, /^Récapitulatif complet de la tâche/, 'la réponse principale reste en tête');
  assert.match(out.text, /Rien de nouveau/, 'la suite est ajoutée, pas substituée');
  assert.equal(c.metrics().costTotal, 2, 'les compteurs viennent du dernier résultat (cumul)');
});

test('a single answer is returned unchanged; a repeated identical reply is not duplicated', () => {
  const c = createCollector();
  c.push(result('Fait.'));
  assert.equal(c.outcome({ code: 0 }).text, 'Fait.');
  c.push(result('Fait.'));
  assert.equal(c.outcome({ code: 0 }).text, 'Fait.');
});

test('an error in a follow-up turn keeps the answer already given; an error alone is still an error', () => {
  const c = createCollector();
  c.push(result('Récapitulatif'));
  c.push(line({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['boom'] }));
  assert.deepEqual(c.outcome({ code: 0 }), { ok: true, text: 'Récapitulatif' });
  const e = createCollector();
  e.push(line({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['boom'] }));
  assert.equal(e.outcome({ code: 1 }).ok, false);
});
