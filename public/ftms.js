// Décodage FTMS (Fitness Machine Service) — caractéristique Rower Data 0x2AD1
// Spécification Bluetooth SIG FTMS v1.0, §4.8

export const FTMS_SERVICE = 0x1826;
export const ROWER_DATA = 0x2ad1;
export const CONTROL_POINT = 0x2ad9;

/**
 * Décode une trame Rower Data.
 * @param {DataView} v
 * @returns {object} uniquement les champs présents dans la trame
 */
export function parseRowerData(v) {
  const f = v.getUint16(0, true);
  let o = 2;
  const d = {};
  const u8 = () => v.getUint8(o++);
  const u16 = () => { const x = v.getUint16(o, true); o += 2; return x; };
  const s16 = () => { const x = v.getInt16(o, true); o += 2; return x; };
  const u24 = () => { const x = v.getUint16(o, true) | (v.getUint8(o + 2) << 16); o += 3; return x; };

  // Bit 0 « More Data » : logique inversée, 0 => cadence + nombre de coups présents
  if (!(f & 0x0001)) { d.spm = u8() / 2; d.strokes = u16(); }
  if (f & 0x0002) d.avgSpm = u8() / 2;
  if (f & 0x0004) d.distance = u24();            // m
  if (f & 0x0008) d.pace = u16();                // s / 500 m
  if (f & 0x0010) d.avgPace = u16();             // s / 500 m
  if (f & 0x0020) d.power = s16();               // W
  if (f & 0x0040) d.avgPower = s16();            // W
  if (f & 0x0080) d.resistance = s16();
  if (f & 0x0100) { d.kcal = u16(); d.kcalPerHour = u16(); d.kcalPerMin = u8(); }
  if (f & 0x0200) d.heartRate = u8();            // bpm
  if (f & 0x0400) d.met = u8() / 10;
  if (f & 0x0800) d.elapsed = u16();             // s
  if (f & 0x1000) d.remaining = u16();           // s

  // Valeurs « non disponibles » selon la spec
  if (d.kcal === 0xffff) delete d.kcal;
  if (d.kcalPerHour === 0xffff) delete d.kcalPerHour;
  if (d.kcalPerMin === 0xff) delete d.kcalPerMin;
  return d;
}

export function formatPace(s) {
  if (!s || s >= 3600) return '–:––';
  const m = Math.floor(s / 60), r = Math.round(s % 60);
  return `${m}:${String(r).padStart(2, '0')}`;
}

export function formatTime(s) {
  s = Math.max(0, Math.round(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const mm = String(m).padStart(h ? 2 : 1, '0'), rr = String(r).padStart(2, '0');
  return h ? `${h}:${mm}:${rr}` : `${mm}:${rr}`;
}
