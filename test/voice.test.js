import assert from 'node:assert/strict';
// voice.js utilise localStorage / window : environnement minimal
globalThis.localStorage = { getItem: () => null, setItem() {} };
globalThis.window = {};
const { stepPhrase, sayDuration, sayPace, endPhrase, startPhrase } = await import('../public/voice.js');
const { smooth, stepBands } = await import('../public/charts.js');

assert.equal(sayDuration(240), '4 minutes');
assert.equal(sayDuration(90), '1 minute 30');
assert.equal(sayDuration(30), '30 secondes');
assert.equal(sayPace(140), '2 minutes 20 au 500');
assert.equal(stepPhrase({ kind: 'work', durationS: 240, spm: 24, paceS: 140, note: 'Pousse avec les jambes' }, 5),
  'Effort, 4 minutes. Cadence 24, allure 2 minutes 20 au 500. Levier sur 5. Pousse avec les jambes');
assert.equal(stepPhrase({ kind: 'rest', distanceM: 250, rpe: 3, note: '' }), 'Récupération, 250 mètres. Ressenti 3 sur 10.');
assert.match(startPhrase({ title: 'Découverte', resistance: 4, steps: [{ kind: 'warmup', durationS: 300, spm: 20, note: 'Tranquille' }] }),
  /^C'est parti pour Découverte\. Échauffement, 5 minutes\. Cadence 20\. Levier sur 4\. Tranquille$/);
assert.equal(endPhrase(2010, 600), 'Séance terminée, bravo ! 2010 mètres en 10 minutes.');

assert.deepEqual(smooth([{ x: 0, y: 20 }, { x: 1, y: 22 }, { x: 2, y: null }, { x: 3, y: 24 }], 2).map((p) => p.y), [20, 21, 22, 24]);
const bands = stepBands([{ t: 0, step: 0, kind: 'warmup' }, { t: 1, step: 0, kind: 'warmup' }, { t: 2, step: 1, kind: 'work' }, { t: 5, step: 1, kind: 'work' }]);
assert.deepEqual(bands.map((b) => [b.kind, b.from, b.to]), [['warmup', 0, 2], ['work', 2, 5]]);
console.log('OK — voix et courbes');
