// Annonces vocales en français. Dans l'appli Android : synthèse vocale native (qui baisse
// le son de Netflix ou Deezer le temps de la phrase). Dans Chrome : Web Speech API.
import { native } from './native.js';
import { KIND_LABEL } from './workout.js';

const KEY = 'voiceMuted';
let muted = localStorage.getItem(KEY) === '1';

export const isMuted = () => muted;
export function setMuted(m) {
  muted = m;
  localStorage.setItem(KEY, m ? '1' : '0');
  if (m) stop();
}

function stop() {
  try { native?.stopSpeaking?.(); } catch {}
  try { window.speechSynthesis?.cancel(); } catch {}
}

let frVoice = null;
function pickVoice() {
  const voices = window.speechSynthesis?.getVoices() || [];
  frVoice = voices.find((v) => v.lang === 'fr-FR') || voices.find((v) => v.lang?.startsWith('fr')) || null;
}
if (window.speechSynthesis) { pickVoice(); window.speechSynthesis.onvoiceschanged = pickVoice; }

export function speak(text, { force = false } = {}) {
  if ((muted && !force) || !text) return;
  if (native?.speak) { native.speak(text); return; }
  if (!window.speechSynthesis) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'fr-FR';
  if (frVoice) u.voice = frVoice;
  u.rate = 1.02;
  window.speechSynthesis.speak(u);
}

// ---------- Phrases ----------
const plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;

export function sayDuration(s) {
  const m = Math.floor(s / 60), r = s % 60;
  if (!m) return plural(r, 'seconde');
  return r ? `${plural(m, 'minute')} ${r}` : plural(m, 'minute');
}

export function sayPace(s) {
  const m = Math.floor(s / 60), r = s % 60;
  return `${m} minute${m > 1 ? 's' : ''}${r ? ` ${r}` : ''} au 500`;
}

/** « Effort, 4 minutes. Cadence 24, allure 2 minutes 20 au 500. Levier sur 5. Pousse avec les jambes. » */
export function stepPhrase(st, lever) {
  const size = st.distanceM ? `${st.distanceM} mètres` : sayDuration(st.durationS);
  const targets = [
    st.spm && `cadence ${st.spm}`,
    st.paceS && `allure ${sayPace(st.paceS)}`,
    st.rpe && `ressenti ${st.rpe} sur 10`,
  ].filter(Boolean).join(', ');
  return [`${KIND_LABEL[st.kind] || 'Étape'}, ${size}.`, targets && `${targets[0].toUpperCase()}${targets.slice(1)}.`,
    lever && `Levier sur ${lever}.`, st.note].filter(Boolean).join(' ');
}

export function startPhrase(session) {
  const st = session.steps[0];
  return `C'est parti pour ${session.title}. ${stepPhrase(st, st.resistance || session.resistance)}`;
}

export function endPhrase(distance, duration) {
  return `Séance terminée, bravo ! ${distance} mètres en ${sayDuration(duration)}.`;
}
