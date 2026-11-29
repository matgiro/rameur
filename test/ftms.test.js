import assert from 'node:assert/strict';
import { parseRowerData, formatPace, formatTime } from '../public/ftms.js';

const frame = (flags, bytes) => new DataView(new Uint8Array([flags & 0xff, flags >> 8, ...bytes]).buffer);

// Trame complète type : cadence+coups, distance, allure, puissance, énergie, FC, temps écoulé
const flags = 0x0004 | 0x0008 | 0x0020 | 0x0100 | 0x0200 | 0x0800; // bit0 = 0
const d = parseRowerData(frame(flags, [
  48, 0x2c, 0x01,        // spm 24, 300 coups
  0x10, 0x27, 0x00,      // 10000 m
  0x73, 0x00,            // 115 s/500
  0x96, 0x00,            // 150 W
  0xfa, 0x00, 0x58, 0x02, 0x0a, // 250 kcal, 600 kcal/h, 10 kcal/min
  140,                   // 140 bpm
  0x08, 0x07,            // 1800 s
]));
assert.deepEqual(d, { spm: 24, strokes: 300, distance: 10000, pace: 115, power: 150,
  kcal: 250, kcalPerHour: 600, kcalPerMin: 10, heartRate: 140, elapsed: 1800 });

// Trame « More Data » (bit0 = 1) sans cadence
assert.deepEqual(parseRowerData(frame(0x0001 | 0x0004, [0xe8, 0x03, 0x00])), { distance: 1000 });

// Énergie non disponible
assert.deepEqual(parseRowerData(frame(0x0001 | 0x0100, [0xff, 0xff, 0xff, 0xff, 0xff])), {});

assert.equal(formatPace(115), '1:55');
assert.equal(formatTime(1800), '30:00');
assert.equal(formatTime(3725), '1:02:05');
console.log('OK — parseur FTMS');
