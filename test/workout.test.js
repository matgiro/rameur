import assert from 'node:assert/strict';
import { Workout, stepSize, sessionMinutes } from '../public/workout.js';

const w = new Workout({ steps: [
  { kind: 'warmup', durationS: 60, note: 'a' },
  { kind: 'work', distanceM: 250, note: 'b' },
  { kind: 'cooldown', durationS: 30, note: 'c' },
] });
assert.equal(w.update(59, 200), null);
assert.equal(w.update(60, 210), 'step');            // fin échauffement au temps
assert.deepEqual(w.remaining(70, 310), { value: 150, unit: 'm', ratio: 0.4 });
assert.equal(w.update(90, 459), null);
assert.equal(w.update(95, 460), 'step');            // fin effort à la distance
assert.equal(w.update(125, 500), 'finished');
assert.equal(w.update(130, 520), null);
assert.equal(stepSize({ durationS: 90 }), '1 min 30 s');
assert.equal(stepSize({ distanceM: 500 }), '500 m');
assert.equal(sessionMinutes({ steps: [{ durationS: 600 }, { distanceM: 1000 }] }), 15);
console.log('OK — moteur de séance');
