import { FTMS_SERVICE, ROWER_DATA, CONTROL_POINT, parseRowerData, formatPace, formatTime } from './ftms.js';
import { Workout, KIND_LABEL, stepSize, sessionMinutes } from './workout.js';
import { StatsPip, openApp, APPS, isAndroid } from './overlay.js';
import { native, initNative, pushOverlay, NATIVE_PKGS } from './native.js';
import { lineChart, smooth, stepBands } from './charts.js';
import { speak, isMuted, setMuted, stepPhrase, startPhrase, endPhrase } from './voice.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const state = {
  device: null, live: {}, session: null, timer: null, wakeLock: null,
  profiles: [], profile: null, history: [], workout: null,
};

async function api(path, opts = {}) {
  const r = await fetch(`api/${path}`, {
    ...opts,
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (r.status === 204) return null;
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || r.statusText);
  return data;
}

// ---------- Bluetooth ----------
// Rameur simulé pour tester l'interface sans Bluetooth : ouvrir la page avec ?demo
function connectDemo() {
  let d = 0, strokes = 0, t = 0, kcal = 0;
  const timer = setInterval(() => {
    t += 0.5; const spm = 22 + Math.round(Math.sin(t / 20) * 4); const pace = 125 + Math.round(Math.sin(t / 15) * 12);
    d += 250 / pace; strokes += spm / 120; kcal += 0.05;
    onData({ spm, strokes: Math.round(strokes), distance: Math.round(d), pace, power: Math.round(2.8 / (pace / 500) ** 3), kcal: Math.round(kcal), heartRate: 130 + Math.round(Math.sin(t / 30) * 10), elapsed: Math.round(t) });
  }, 500);
  state.device = { name: 'Rameur de démo', gatt: { disconnect: () => { clearInterval(timer); onDisconnect(); } } };
  status('Connecté au rameur de démo');
  $('btnConnect').textContent = 'Déconnecter';
  refreshButtons();
}

// ---------- Connexion au rameur ----------
const LAST_DEVICE = 'rameurDevice';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let manualDisconnect = false, reconnecting = false;

async function setupDevice(device) {
  if (!device.__rameur) { device.addEventListener('gattserverdisconnected', onDisconnect); device.__rameur = true; }
  const server = await device.gatt.connect();
  const svc = await server.getPrimaryService(FTMS_SERVICE);

  const data = await svc.getCharacteristic(ROWER_DATA);
  data.addEventListener('characteristicvaluechanged', (e) => onData(parseRowerData(e.target.value)));
  await data.startNotifications();

  // Certains rameurs n'émettent qu'après « Request Control » + « Start »
  try {
    const cp = await svc.getCharacteristic(CONTROL_POINT);
    await cp.startNotifications();
    await cp.writeValueWithResponse(new Uint8Array([0x00]));
    await cp.writeValueWithResponse(new Uint8Array([0x07]));
  } catch (err) { console.info('Control Point non utilisé :', err.message); }

  state.device = device;
  localStorage.setItem(LAST_DEVICE, JSON.stringify({ id: device.id, name: device.name || 'rameur' }));
  status(`Connecté à ${device.name || 'rameur'}`);
  $('btnConnect').textContent = 'Déconnecter';
  $('reconnectHint').hidden = true;
  refreshButtons();
}

const lastDevice = () => { try { return JSON.parse(localStorage.getItem(LAST_DEVICE)); } catch { return null; } };

// Rameur déjà autorisé dans Chrome (pas de fenêtre de choix)
async function knownDevice() {
  const last = lastDevice();
  if (!last || !navigator.bluetooth?.getDevices) return null;
  const devices = await navigator.bluetooth.getDevices().catch(() => []);
  return devices.find((d) => d.id === last.id) || devices.find((d) => d.name && d.name === last.name) || null;
}

// Attend que le rameur émette (réveillé, à portée) quand Chrome sait l'écouter
function waitAdvertisement(device, ms = 8000) {
  if (!device.watchAdvertisements) return Promise.resolve();
  return new Promise((resolve) => {
    const ac = new AbortController();
    const done = () => { ac.abort(); resolve(); };
    device.addEventListener('advertisementreceived', done, { once: true });
    device.watchAdvertisements({ signal: ac.signal }).catch(done);
    setTimeout(done, ms);
  });
}

async function reconnectLoop(device, tries = 40) {
  if (reconnecting) return;
  reconnecting = true;
  try {
    for (let i = 0; i < tries && !state.device && !manualDisconnect; i++) {
      status(`Connexion à ${device.name || 'ton rameur'}… (donne quelques coups pour le réveiller)`);
      try { await waitAdvertisement(device); await setupDevice(device); return true; }
      catch { await sleep(3000); }
    }
    if (!state.device && !manualDisconnect) status('Rameur introuvable : réveille-le puis appuie sur « Connecter le rameur »', true);
    return false;
  } finally { reconnecting = false; }
}

async function chooseDevice() {
  try {
    status('Recherche du rameur…');
    const device = await navigator.bluetooth.requestDevice({ filters: [{ services: [FTMS_SERVICE] }] });
    await setupDevice(device);
  } catch (err) {
    status(err.name === 'NotFoundError' ? 'Aucun rameur choisi' : `Échec : ${err.message}`, err.name !== 'NotFoundError');
  }
}

async function connect() {
  if (new URLSearchParams(location.search).has('demo')) return connectDemo();
  if (native) { manualDisconnect = false; return native.connect(); }
  if (!navigator.bluetooth) {
    return status('Web Bluetooth indisponible : ouvre la page dans Chrome, en HTTPS (voir README).', true);
  }
  manualDisconnect = false;
  const known = await knownDevice();
  if (known) return reconnectLoop(known, 5);
  return chooseDevice();
}

// Au lancement et au retour dans l'appli : reconnexion au dernier rameur
async function autoConnect() {
  if (state.device || manualDisconnect || reconnecting || new URLSearchParams(location.search).has('demo')) return;
  if (native) return native.autoConnect();
  const last = lastDevice();
  if (!last || !navigator.bluetooth) return;
  $('btnChooseOther').hidden = false;
  const known = await knownDevice();
  if (!known) { $('reconnectHint').hidden = false; return; }
  reconnectLoop(known, 20);
}

function disconnect() {
  manualDisconnect = true;
  if (native) return native.disconnect();
  state.device?.gatt.disconnect();
}

// États envoyés par l'appli Android (Bluetooth natif, qui gère seul ses reconnexions)
function onNativeState(st, name) {
  if (st === 'connected') {
    state.device = { name, native: true };
    localStorage.setItem(LAST_DEVICE, JSON.stringify({ id: 'native', name }));
    status(`Connecté à ${name}`);
    $('btnConnect').textContent = 'Déconnecter';
    $('btnChooseOther').hidden = false;
  } else {
    const was = !!state.device;
    state.device = null;
    $('btnConnect').textContent = 'Connecter le rameur';
    if (st === 'searching') status(`Recherche de ${name}… (donne quelques coups pour le réveiller)`);
    else if (st === 'reconnecting') status('Connexion perdue, reconnexion…', true);
    else if (st === 'permission') status('Autorise le Bluetooth pour Rameur (paramètres Android)', true);
    else if (st === 'bluetooth_off') status('Active le Bluetooth de la tablette', true);
    else if (st === 'notfound') status('Rameur introuvable : réveille-le puis appuie sur « Connecter le rameur »', true);
    else if (was || st === 'disconnected') status('Rameur déconnecté');
  }
  refreshButtons();
}

function onDisconnect() {
  const device = state.device;
  state.device = null;
  $('btnConnect').textContent = 'Connecter le rameur';
  refreshButtons();
  if (manualDisconnect || !device) return status('Rameur déconnecté');
  // Coupure inattendue (veille, distance) : on réessaie, la séance continue
  status('Connexion perdue, reconnexion…', true);
  reconnectLoop(device, 40);
}

function onData(d) { Object.assign(state.live, d); render(); }

// ---------- Séance (libre ou guidée) ----------
async function startSession(programSession = null) {
  if (!state.device) return status('Connecte d’abord le rameur.', true);
  if (state.session) return;
  state.session = { start: Date.now(), base: { ...state.live }, samples: [], program: programSession };
  state.workout = programSession ? new Workout(programSession) : null;
  state.timer = setInterval(tick, 1000);
  $('btnSession').textContent = 'Terminer la séance';
  $('btnSession').classList.add('stop');
  $('guide').hidden = !state.workout;
  if (state.workout) {
    cue(); window.scrollTo({ top: 0, behavior: 'smooth' });
    const lv = state.workout.step.resistance || programSession.resistance;
    if (lv) status(`Règle le levier de résistance sur ${lv}`);
    speak(startPhrase(programSession));
  } else speak('Séance libre. Bonne séance !');
  state.warned = -1;
  $('liveChart').hidden = !liveChartOn();
  $('liveChart').innerHTML = '';
  native?.keepScreenOn(true);
  try { state.wakeLock = await navigator.wakeLock?.request('screen'); } catch {}
  render();
}

const rel = (key) => (state.live[key] ?? 0) - (state.session?.base[key] ?? 0);

function tick() {
  const s = state.session; if (!s) return;
  const L = state.live, t = Math.round((Date.now() - s.start) / 1000), distance = rel('distance');
  const w = state.workout;
  s.samples.push({ t, distance, spm: L.spm ?? null, pace: L.pace ?? null, power: L.power ?? null, heartRate: L.heartRate ?? null,
    ...(w && !w.finished && { step: w.index, kind: w.step.kind }) });
  if (w) {
    const ev = w.update(t, distance);
    if (ev === 'step') {
      cue();
      const lv = leverChange();
      speak(stepPhrase(w.step, lv));
    } else if (!ev) {
      // « 10 secondes » avant la fin d'une étape chronométrée
      const left = w.remaining(t, distance);
      if (left.unit === 's' && w.step.durationS >= 30 && left.value === 10 && state.warned !== w.index) {
        state.warned = w.index;
        speak(w.next ? '10 secondes' : '10 secondes, dernier effort');
      }
    }
    if (ev === 'finished') {
      cue(true); status('Séance du programme terminée, bravo !');
      speak(endPhrase(distance, t));
      return stopSession();
    }
  }
  render();
  renderLiveChart();
}

async function stopSession() {
  clearInterval(state.timer);
  const s = state.session; state.session = null;
  const workout = state.workout; state.workout = null;
  $('liveChart').hidden = true;
  const lastSample = s?.samples.at(-1);
  if (!workout?.finished && lastSample && lastSample.t >= 10) speak(endPhrase(lastSample.distance, lastSample.t));
  $('guide').hidden = true;
  $('btnSession').classList.remove('stop');
  state.wakeLock?.release(); state.wakeLock = null;
  native?.keepScreenOn(false);
  refreshButtons();
  if (!s || s.samples.length < 10) return status('Séance trop courte, non enregistrée.');

  const pts = s.samples, n = pts.length;
  const avg = (k) => { const v = pts.map((p) => p[k]).filter((x) => x > 0); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null; };
  const distance = pts[n - 1].distance, duration = pts[n - 1].t;
  const record = {
    date: new Date(s.start).toISOString(), duration, distance,
    avgPace: distance > 0 ? Math.round(duration / (distance / 500)) : null,
    avgSpm: avg('spm'), avgPower: avg('power'), avgHeartRate: avg('heartRate'),
    strokes: rel('strokes'), kcal: rel('kcal'),
    profileId: state.profile?.id ?? null,
    programSessionId: s.program?.id ?? null,
    title: s.program?.title ?? null,
    completed: workout ? workout.finished : null,
    samples: pts,
  };
  try {
    await api('sessions', { method: 'POST', body: record });
    if (!workout?.finished) status('Séance enregistrée sur le NUC ✔');
  } catch (err) {
    localStorage.setItem(`pending-${s.start}`, JSON.stringify(record));
    status(`NUC injoignable, séance gardée sur le téléphone (${err.message})`, true);
  }
  await loadHistory();
}

async function flushPending() {
  for (const k of Object.keys(localStorage).filter((k) => k.startsWith('pending-'))) {
    try { await api('sessions', { method: 'POST', body: JSON.parse(localStorage.getItem(k)) }); localStorage.removeItem(k); }
    catch { return; }
  }
}

// Prévient quand l'étape demande une autre position du levier
function leverChange() {
  const w = state.workout; if (!w) return null;
  const lv = w.step.resistance || w.session.resistance;
  const prev = w.steps[w.index - 1]?.resistance || w.session.resistance;
  if (lv && lv !== prev) { status(`Règle le levier de résistance sur ${lv}`); return lv; }
  return null;
}

// Bip + vibration au changement d'étape
let audio;
function cue(end = false) {
  navigator.vibrate?.(end ? [300, 100, 300, 100, 300] : [200, 80, 200]);
  try {
    audio ??= new AudioContext();
    [0, 0.25, ...(end ? [0.5] : [])].forEach((d) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = end ? 660 : 880; g.gain.value = 0.15;
      o.connect(g).connect(audio.destination);
      o.start(audio.currentTime + d); o.stop(audio.currentTime + d + 0.15);
    });
  } catch {}
}

// ---------- Affichage ----------
// Instantané commun à l'écran principal, au mode vidéo et à la fenêtre flottante
function view() {
  const L = state.live, s = state.session;
  const t = s ? (Date.now() - s.start) / 1000 : (L.elapsed ?? 0);
  const v = {
    pace: L.pace, spm: L.spm != null ? Math.round(L.spm) : null, power: L.power ?? null,
    distance: s ? rel('distance') : (L.distance ?? 0), time: t, heartRate: L.heartRate || null,
    kcal: s ? rel('kcal') : (L.kcal ?? null), paceState: '', step: null,
  };
  const w = state.workout;
  if (w && !w.finished) {
    const st = w.step, left = w.remaining(Math.round(t), v.distance);
    v.step = {
      kind: st.kind, label: KIND_LABEL[st.kind] || st.kind, note: st.note, ratio: Math.min(1, left.ratio),
      left: left.unit === 'm' ? `${left.value} m` : formatTime(left.value),
      target: [st.spm && `${st.spm} cps/min`, st.paceS && `${formatPace(st.paceS)}/500`, st.rpe && `ressenti ${st.rpe}/10`].filter(Boolean).join(' · '),
      lever: st.resistance || w.session.resistance || null,
      count: `Étape ${w.index + 1}/${w.steps.length}`,
      next: w.next ? `Ensuite : ${KIND_LABEL[w.next.kind]} ${stepSize(w.next)}` : 'Dernière étape',
    };
    // Allure par rapport à la cible (±3 s)
    if (st.paceS && L.pace) v.paceState = L.pace > st.paceS + 3 ? 'slow' : L.pace < st.paceS - 3 ? 'fast' : 'ok';
  }
  return v;
}

function render() {
  const v = view();
  $('pace').textContent = formatPace(v.pace);
  $('pace').className = `big ${v.paceState}`;
  $('spm').textContent = v.spm ?? '–';
  $('power').textContent = v.power ?? '–';
  $('distance').textContent = v.distance;
  $('time').textContent = formatTime(v.time);
  $('hr').textContent = v.heartRate ?? '–';
  $('kcal').textContent = v.kcal ?? '–';
  if (v.step) {
    $('guideKind').textContent = v.step.label;
    $('guideKind').dataset.kind = v.step.kind;
    $('guideCount').textContent = v.step.count;
    $('guideNote').textContent = v.step.note;
    $('guideTarget').textContent = [v.step.target && `Cible : ${v.step.target}`, v.step.lever && `Levier ${v.step.lever}`].filter(Boolean).join(' · ');
    $('guideLeft').textContent = `${v.step.left} restant${v.step.left.endsWith('m') ? 's' : 'es'}`;
    $('guideNext').textContent = v.step.next;
    $('guideBar').style.width = `${v.step.ratio * 100}%`;
  }
  if (native) pushOverlay(v, formatPace, formatTime);
}

// ---------- Fenêtre flottante (Picture-in-Picture) ----------
let pip = null;
async function togglePip() {
  try {
    await pip.toggle();
  } catch (err) { status(`Fenêtre flottante impossible : ${err.message}`, true); }
}

// Netflix / YouTube : fenêtre flottante d'abord (il faut le geste de l'utilisateur), puis ouverture de l'appli.
// Deezer : la musique tourne en arrière-plan, on revient simplement dans Rameur.
function launchApp(key) {
  const a = APPS[key];
  if (native) {
    if (a.pip && native.overlayAllowed()) native.showOverlay(true);
    if (!native.openApp(NATIVE_PKGS[key])) status(`${a.label} n'est pas installé sur cet appareil`, true);
    return;
  }
  if (!isAndroid()) return status(`${a.label} : ce bouton ouvre l'appli Android, il ne fonctionne que sur téléphone ou tablette`, true);
  const go = () => {
    openApp(key);
    status(state.device
      ? `${a.label} ouvert. Si la connexion au rameur se coupe, elle reprend dès ton retour dans Rameur (ou utilise l'écran partagé).`
      : `${a.label} ouvert`);
  };
  if (a.pip && pip && !pip.active) {
    // Fenêtre flottante d'abord, puis l'appli (au plus tard 1,5 s après, pour rester dans le geste du clic)
    let done = false; const once = () => { if (!done) { done = true; go(); } };
    pip.toggle().then(once, once);
    setTimeout(once, 1500);
  } else go();
}

function status(msg, err = false) { const el = $('status'); el.textContent = msg; el.classList.toggle('err', err); }

function refreshButtons() {
  $('btnSession').disabled = !state.device && !state.session;
  if (!state.session) $('btnSession').textContent = 'Séance libre';
  document.querySelectorAll('[data-start]').forEach((b) => { b.disabled = !state.device || !!state.session; });
}

// ---------- Profils ----------
async function loadProfiles(selectId = localStorage.getItem('profileId')) {
  state.profiles = await api('profiles').catch(() => []);
  const sel = $('profileSelect');
  sel.innerHTML = state.profiles.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('') + '<option value="__new">+ Nouveau profil</option>';
  const id = state.profiles.find((p) => p.id === selectId)?.id || state.profiles[0]?.id;
  if (id) { sel.value = id; await selectProfile(id); }
  else { sel.value = '__new'; state.profile = null; await loadHistory(); openProfile(null); }
}

async function selectProfile(id) {
  if (id === '__new') return openProfile(null);
  state.profile = await api(`profiles/${id}`);
  localStorage.setItem('profileId', id);
  await loadHistory();
  watchJob(id);
}

function openProfile(profile) {
  const f = $('profileForm');
  f.reset();
  $('profileTitle').textContent = profile ? `Profil de ${profile.name}` : 'Nouveau profil';
  $('btnDeleteProfile').hidden = !profile;
  if (profile) for (const el of f.elements) if (el.name && profile[el.name] != null) el.value = profile[el.name];
  $('profileDialog').dataset.id = profile?.id || '';
  $('profileDialog').showModal();
}

async function saveProfile(e) {
  e.preventDefault();
  const data = Object.fromEntries(new FormData($('profileForm')));
  const id = $('profileDialog').dataset.id;
  try {
    const p = await api(id ? `profiles/${id}` : 'profiles', { method: id ? 'PUT' : 'POST', body: data });
    $('profileDialog').close();
    await loadProfiles(p.id);
    if (!p.program) $('programGen').open = true;
  } catch (err) { alert(err.message); }
}

async function deleteProfile() {
  const id = $('profileDialog').dataset.id;
  if (!id || !confirm('Supprimer ce profil ? Les séances enregistrées sont conservées.')) return;
  await api(`profiles/${id}`, { method: 'DELETE' });
  $('profileDialog').close();
  localStorage.removeItem('profileId');
  await loadProfiles();
}

function cancelProfile() {
  $('profileDialog').close();
  $('profileSelect').value = state.profile?.id || '__new';
}

// ---------- Réglages (jeton Claude) ----------
let settings = null;
function settingsMsg(msg, err = false) { const el = $('settingsMsg'); el.textContent = msg; el.style.color = err ? 'var(--red)' : '#4ade80'; }

function showSettings(s) {
  settings = s;
  const f = $('settingsForm');
  f.claudeToken.value = ''; f.apiKey.value = '';
  f.model.innerHTML = s.models.map((m) => `<option ${m === s.model ? 'selected' : ''}>${m}</option>`).join('');
  $('tokenState').innerHTML = s.claudeToken
    ? `Jeton enregistré ✓ (${esc(s.claudeToken)}) <a href="#" id="clearToken">effacer</a>`
    : 'Aucun jeton enregistré.';
  $('apiState').innerHTML = s.apiKey ? `Clé enregistrée ✓ (${esc(s.apiKey)}) <a href="#" id="clearKey">effacer</a>` : '';
}

async function openSettings() {
  settingsMsg('');
  try { showSettings(await api('settings')); } catch (err) { settingsMsg(err.message, true); }
  $('settingsDialog').showModal();
}

async function saveSettings(e, extra = {}) {
  e?.preventDefault();
  const f = $('settingsForm'), body = { model: f.model.value, ...extra };
  if (f.claudeToken.value.trim()) body.claudeToken = f.claudeToken.value;
  if (f.apiKey.value.trim()) body.apiKey = f.apiKey.value;
  try { showSettings(await api('settings', { method: 'PUT', body })); settingsMsg('Réglages enregistrés ✓'); return true; }
  catch (err) { settingsMsg(err.message, true); return false; }
}

async function testSettings() {
  const f = $('settingsForm');
  if ((f.claudeToken.value.trim() || f.apiKey.value.trim()) && !(await saveSettings())) return;
  const btn = $('btnTestClaude');
  btn.disabled = true; settingsMsg('Test en cours… (jusqu’à 30 s)', false); $('settingsMsg').style.color = 'var(--mut)';
  try {
    const r = await api('settings/test', { method: 'POST' });
    settingsMsg(`Claude répond ✓ (${r.via === 'api' ? 'clé API' : 'abonnement'})`);
  } catch (err) { settingsMsg(err.message, true); }
  finally { btn.disabled = false; }
}

// ---------- Programme ----------
async function generate() {
  if (!state.profile) return openProfile(null);
  try {
    await api(`profiles/${state.profile.id}/program`, { method: 'POST', body: { request: $('programRequest').value } });
    $('programRequest').value = '';
    watchJob(state.profile.id);
  } catch (err) { status(err.message, true); }
}

// Suit la génération côté NUC (survit à la mise en veille et au rechargement de la page)
let jobTimer = null;
async function watchJob(profileId) {
  clearTimeout(jobTimer);
  const btn = $('btnGenerate');
  let job;
  try { job = await api(`profiles/${profileId}/program/status`); } catch { job = { status: 'running', seconds: 0 }; }
  if (state.profile?.id !== profileId) return;
  if (job.status === 'running') {
    $('programGen').open = true;
    btn.disabled = true;
    btn.textContent = `Claude rédige ton programme… ${formatTime(job.seconds)} (1 à 4 min)`;
    jobTimer = setTimeout(() => watchJob(profileId), 3000);
    return;
  }
  btn.disabled = false;
  if (job.status === 'done') {
    state.profile = await api(`profiles/${profileId}`);
    $('programGen').open = false;
    renderProgram();
    status(`Nouveau programme prêt ✔ (${formatTime(job.seconds)})`);
  } else if (job.status === 'error') {
    status(job.error, true);
    $('program').insertAdjacentHTML('afterbegin', `<p class="card" style="color:var(--red)">Échec de la génération : ${esc(job.error)}</p>`);
    if (/abonnement|introuvable|jeton/i.test(job.error)) openSettings();
  }
  btn.textContent = state.profile?.program ? 'Régénérer le programme' : 'Générer le programme';
}

function findProgramSession(id) {
  for (const w of state.profile?.program?.weeks || []) for (const s of w.sessions) if (s.id === id) return s;
}

function renderProgram() {
  const el = $('program'), prog = state.profile?.program;
  $('btnGenerate').textContent = prog ? 'Régénérer le programme' : 'Générer le programme';
  if (!state.profile) { el.innerHTML = '<p class="muted">Crée un profil pour générer un programme.</p>'; return; }
  if (!prog) { el.innerHTML = `<p class="muted">Pas encore de programme pour ${esc(state.profile.name)}.</p>`; return; }

  const done = new Set(state.history.filter((h) => h.completed).map((h) => h.programSessionId));
  const nextId = prog.weeks.flatMap((w) => w.sessions).find((s) => !done.has(s.id))?.id;
  el.innerHTML = `
    <div class="card"><b>${esc(prog.title)}</b><p class="muted small">${esc(prog.summary)}</p></div>
    ${prog.weeks.map((w) => `
      <details class="week" ${w.sessions.some((s) => s.id === nextId) ? 'open' : ''}>
        <summary>Semaine ${w.week} — ${esc(w.focus)} <span class="muted">${w.sessions.filter((s) => done.has(s.id)).length}/${w.sessions.length}</span></summary>
        ${w.sessions.map((s) => `
          <div class="psession ${done.has(s.id) ? 'done' : ''} ${s.id === nextId ? 'next' : ''}">
            <div class="row between">
              <b>${done.has(s.id) ? '✔ ' : ''}${esc(s.title)}</b>
              <span class="muted small">≈ ${sessionMinutes(s)} min</span>
            </div>
            <p class="muted small">${esc(s.goal)}</p>
            ${s.resistance ? `<p class="lever">Résistance du rameur : levier sur <b>${s.resistance}</b>/10</p>` : ''}
            <ol class="steps">${s.steps.map((st) => `<li><span class="kind" data-kind="${st.kind}">${KIND_LABEL[st.kind] || st.kind}</span> ${stepSize(st)}${st.spm ? ` · ${st.spm} cps/min` : ''}${st.paceS ? ` · ${formatPace(st.paceS)}/500` : ''}${st.rpe ? ` · ressenti ${st.rpe}/10` : ''}${st.resistance ? ` · <b>levier ${st.resistance}</b>` : ''}</li>`).join('')}</ol>
            <button data-start="${s.id}" class="${s.id === nextId ? 'primary' : ''}">Lancer cette séance</button>
          </div>`).join('')}
      </details>`).join('')}
    ${prog.tips.length ? `<details class="week"><summary>Conseils de Claude</summary><ul class="tips">${prog.tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></details>` : ''}`;
  refreshButtons();
}

async function loadHistory() {
  const q = state.profile ? `?profile=${state.profile.id}` : '';
  try {
    state.history = await api(`sessions${q}`);
    $('history').innerHTML = state.history.length ? state.history.map((x) => `
      <li data-session="${esc(x.id)}" tabindex="0"><b>${new Date(x.date).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })}${x.title ? ` · ${esc(x.title)}` : ''}</b>
        <span>${(x.distance / 1000).toFixed(2)} km</span>
        <span>${formatTime(x.duration)}</span>
        <span>${formatPace(x.avgPace)}/500</span>
        <span>${x.avgPower ?? '–'} W</span><span class="more">Courbes ›</span></li>`).join('') : '<li class="empty">Aucune séance</li>';
  } catch { state.history = []; $('history').innerHTML = '<li class="empty">Historique indisponible</li>'; }
  renderProgram();
}

// ---------- Courbes ----------
const liveChartOn = () => localStorage.getItem('liveChart') !== '0';
let lastChart = 0;

// Cadence des 5 dernières minutes, avec la cible de l'étape en pointillés
function renderLiveChart() {
  const s = state.session;
  if (!s || !liveChartOn() || Date.now() - lastChart < 2000) return;
  lastChart = Date.now();
  const el = $('liveChart');
  el.hidden = false;
  const t = s.samples.at(-1)?.t || 0, from = Math.max(0, t - 300);
  const pts = smooth(s.samples.filter((p) => p.t >= from).map((p) => ({ x: p.t, y: p.spm || null })), 5);
  lineChart(el, pts, {
    height: el.clientHeight > 60 ? el.clientHeight - 4 : 110, xMin: from, xMax: Math.max(t, from + 60),
    target: state.workout?.step.spm || null, yMin: 10, yMax: 36,
  });
}

const paceFmt = (v) => formatPace(Math.round(v));

async function openSessionDetail(id) {
  let s;
  try { s = await api(`sessions/${id}`); } catch (err) { return status(err.message, true); }
  const dlg = $('sessionDialog');
  $('sdTitle').textContent = `${new Date(s.date).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })}${s.title ? ` · ${s.title}` : ''}`;
  $('sdSummary').innerHTML = [
    [(s.distance / 1000).toFixed(2), 'km'], [formatTime(s.duration), 'temps'], [formatPace(s.avgPace), '/500 m'],
    [s.avgSpm ?? '–', 'cps/min'], [s.avgPower ?? '–', 'W moy.'], [s.avgHeartRate ?? '–', 'bpm moy.'],
  ].map(([v, u]) => `<div><b>${esc(v)}</b><span>${u}</span></div>`).join('');
  dlg.showModal();
  const samples = s.samples || [];
  const bands = stepBands(samples);
  const series = (k) => samples.map((p) => ({ x: p.t, y: p[k] || null }));
  const charts = [
    ['sdSpm', smooth(series('spm'), 5), { color: '#1766e8', bands }],
    ['sdPace', smooth(series('pace'), 5).map((p) => ({ ...p, y: p.y && p.y < 600 ? p.y : null })), { color: '#0ea5a4', invert: true, format: paceFmt, bands }],
    ['sdPower', smooth(series('power'), 5), { color: '#7c3aed', bands }],
    ['sdHr', series('heartRate'), { color: '#dc2626', bands }],
  ];
  for (const [id2, pts, opts] of charts) {
    const box = $(id2).closest('.chart-box');
    const has = pts.filter((p) => p.y).length > 1;
    box.hidden = !has;
    if (has) lineChart($(id2), pts, { height: 130, ...opts });
  }
  if (!samples.length) $('sdSummary').insertAdjacentHTML('afterend', '<p class="muted small">Pas de courbe pour cette séance.</p>');
}

function refreshMute() {
  $('btnMute').textContent = isMuted() ? '🔇' : '🔊';
  $('btnMute').title = isMuted() ? 'Activer la voix' : 'Couper la voix';
}

// ---------- Événements ----------
$('btnMute').onclick = () => {
  setMuted(!isMuted()); refreshMute();
  if (!isMuted()) speak('Voix activée');
};
refreshMute();
$('history').addEventListener('click', (e) => {
  const li = e.target.closest('[data-session]');
  if (li) openSessionDetail(li.dataset.session);
});
$('btnCloseSession').onclick = () => $('sessionDialog').close();
$('optLiveChart').checked = liveChartOn();
$('optLiveChart').onchange = (e) => {
  localStorage.setItem('liveChart', e.target.checked ? '1' : '0');
  if (!e.target.checked) $('liveChart').hidden = true;
  else if (state.session) { lastChart = 0; renderLiveChart(); }
};
$('btnConnect').onclick = () => (state.device ? disconnect() : connect());
$('btnChooseOther').onclick = () => {
  manualDisconnect = false;
  if (native) { native.forget(); return native.connect(); }
  state.device ? (disconnect(), setTimeout(chooseDevice, 300)) : chooseDevice();
};
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') autoConnect(); });
$('btnSession').onclick = () => (state.session ? stopSession() : startSession());
$('profileSelect').onchange = (e) => selectProfile(e.target.value);
$('btnEditProfile').onclick = () => openProfile(state.profile);
$('profileForm').onsubmit = saveProfile;
$('btnCancelProfile').onclick = cancelProfile;
$('btnDeleteProfile').onclick = deleteProfile;
$('profileDialog').addEventListener('cancel', cancelProfile);
$('btnGenerate').onclick = generate;
$('btnSettings').onclick = openSettings;
$('settingsForm').onsubmit = saveSettings;
$('btnCloseSettings').onclick = () => $('settingsDialog').close();
$('btnTestClaude').onclick = testSettings;
$('settingsDialog').addEventListener('click', (e) => {
  if (e.target.id === 'clearToken') { e.preventDefault(); saveSettings(null, { claudeToken: '' }); }
  if (e.target.id === 'clearKey') { e.preventDefault(); saveSettings(null, { apiKey: '' }); }
});
$('program').addEventListener('click', (e) => {
  const id = e.target.closest('[data-start]')?.dataset.start;
  if (id) startSession(findProgramSession(id));
});

document.querySelectorAll('[data-app]').forEach((b) => { b.onclick = () => launchApp(b.dataset.app); });
if (native) {
  initNative({
    onData: (v) => onData(parseRowerData(v)),
    onState: onNativeState,
    onOverlay: (on) => { $('btnPip').textContent = on ? 'Masquer la bulle de stats' : 'Bulle de stats (par-dessus les applis)'; },
  });
  $('btnPip').hidden = false;
  $('btnPip').textContent = native.overlayVisible() ? 'Masquer la bulle de stats' : 'Bulle de stats (par-dessus les applis)';
  $('btnPip').onclick = () => native.showOverlay(!native.overlayVisible());
  $('btnServer').hidden = false;
  $('btnServer').onclick = () => native.changeServer();
} else if (StatsPip.supported()) {
  pip = new StatsPip(view);
  pip.onChange = (on) => { $('btnPip').textContent = on ? 'Fermer la fenêtre flottante' : 'Stats en fenêtre flottante'; };
  $('btnPip').hidden = false;
  $('btnPip').onclick = togglePip;
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
flushPending().then(() => loadProfiles()).then(autoConnect);
render();
refreshButtons();
