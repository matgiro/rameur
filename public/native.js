// Pont avec l'appli Android « Rameur » (WebView).
// Quand la page tourne dans l'appli, le Bluetooth, la bulle de stats et le lancement des applis
// sont gérés en natif : la connexion au rameur survit à Netflix, Deezer et à l'écran éteint.
// Dans Chrome, window.RameurNative n'existe pas et tout passe par Web Bluetooth comme avant.

export const native = window.RameurNative || null;

const b64ToView = (b64) => {
  const bin = atob(b64), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new DataView(bytes.buffer);
};

/**
 * @param {{ onData:(v:DataView)=>void, onState:(state:string, name:string)=>void, onOverlay:(on:boolean)=>void }} h
 */
export function initNative(h) {
  if (!native) return;
  window.rameurNative = {
    onData: (b64) => { try { h.onData(b64ToView(b64)); } catch (e) { console.error(e); } },
    onState: (state, name) => h.onState(state, name || 'rameur'),
    onOverlay: (on) => h.onOverlay(!!on),
  };
  document.documentElement.classList.add('native');
}

// Bulle : au plus 2 mises à jour par seconde
let lastPush = 0;
export function pushOverlay(v, formatPace, formatTime) {
  if (!native || Date.now() - lastPush < 500) return;
  lastPush = Date.now();
  native.updateOverlay(JSON.stringify({
    pace: formatPace(v.pace), paceState: v.paceState || '',
    spm: v.spm ?? '–', power: v.power ?? '–', distance: v.distance ?? 0, time: formatTime(v.time),
    hr: v.heartRate ?? '', step: v.step ? { label: v.step.label, kind: v.step.kind, left: v.step.left,
      target: [v.step.target, v.step.lever && `levier ${v.step.lever}`].filter(Boolean).join(' · '), ratio: v.step.ratio } : null,
  }));
}

export const NATIVE_PKGS = { netflix: 'com.netflix.mediaclient', youtube: 'com.google.android.youtube', deezer: 'deezer.android.app' };
