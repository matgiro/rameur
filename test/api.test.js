// Test de bout en bout du serveur avec un faux Claude Code (mode abonnement)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FAKE = fileURLToPath(new URL('./fake/claude', import.meta.url));
const dir = await mkdtemp(join(tmpdir(), 'rameur-'));
const log = join(dir, 'claude.log');

async function startServer(port, extra = {}) {
  const env = { ...process.env, PORT: String(port), DATA_DIR: join(dir, `data${port}`), CLAUDE_BIN: FAKE, FAKE_LOG: log, ...extra };
  delete env.ANTHROPIC_API_KEY;
  const srv = spawn(process.execPath, ['server.js'], { env, stdio: ['ignore', 'ignore', 'inherit'] });
  await new Promise((r) => setTimeout(r, 600));
  const call = async (path, method = 'GET', body) => {
    const r = await fetch(`http://127.0.0.1:${port}/api/${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, data: r.status === 204 ? null : await r.json() };
  };
  // Lance la génération et attend la fin de la tâche de fond
  const generate = async (id, body = {}) => {
    const start = await call(`profiles/${id}/program`, 'POST', body);
    assert.equal(start.status, 202);
    for (let i = 0; i < 50; i++) {
      const st = (await call(`profiles/${id}/program/status`)).data;
      if (st.status !== 'running') return st;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('génération bloquée');
  };
  return { srv, call, generate };
}

const servers = [];
try {
  // --- Cas nominal ---
  const { srv, call, generate } = await startServer(3998); servers.push(srv);
  assert.equal((await call('profiles', 'POST', { name: ' ' })).status, 400);
  const { data: p } = await call('profiles', 'POST', { name: 'Matthieu', age: '40', heightCm: '180', weightKg: '82', level: 'débutant', goals: 'endurance', sessionsPerWeek: '3', maxMinutes: '30', weeks: '4' });
  assert.equal(p.age, 40);
  await call('sessions', 'POST', { date: '2026-11-27T18:00:00Z', duration: 1200, distance: 4000, avgPace: 150, profileId: p.id, samples: [] });
  await call('sessions', 'POST', { date: '2026-11-26T18:00:00Z', duration: 600, distance: 2000, profileId: 'autre', samples: [] });

  // Réglages : jeton Claude saisi dans l'appli
  assert.equal((await call('settings')).data.claudeToken, null);
  assert.equal((await call('settings', 'PUT', { claudeToken: 'nimporte' })).status, 400);
  const TOKEN = 'sk-ant-oat01-secret-1234ABCD';
  const st = (await call('settings', 'PUT', { claudeToken: TOKEN, model: 'opus' })).data;
  assert.equal(st.claudeToken, '…ABCD'); assert.equal(st.model, 'opus'); assert.equal(st.mode, 'abonnement');
  assert.doesNotMatch(JSON.stringify((await call('settings')).data), /secret/);   // jamais renvoyé
  assert.equal((await call('settings', 'PUT', { model: 'sonnet' })).data.claudeToken, '…ABCD'); // inchangé si absent
  const t = await call('settings/test', 'POST');
  assert.equal(t.status, 200); assert.equal(t.data.via, 'abonnement');
  assert.equal(JSON.parse(await readFile(log, 'utf8')).token, TOKEN);

  const job = await generate(p.id, { request: 'plus d’intervalles' });
  assert.equal(job.status, 'done', JSON.stringify(job));
  const { data } = await call(`profiles/${p.id}`);
  const sent = JSON.parse(await readFile(log, 'utf8'));
  assert.deepEqual(sent.args.slice(0, 3), ['-p', '--output-format', 'json']);
  assert.equal(sent.hasKey, false);                       // jamais de clé API transmise
  assert.equal(sent.token, TOKEN);                        // jeton des Réglages transmis à Claude Code
  assert.deepEqual(sent.args.slice(3, 5), ['--model', 'sonnet']);
  assert.ok(sent.args.includes('--disallowedTools') && sent.args.includes('Write'));   // pas d'outils
  assert.match(sent.cwd, /rameur-claude-/);               // dossier vide isolé
  assert.match(sent.input, /Âge : 40 ans/);
  assert.match(sent.input, /4000 m en 20 min, allure 2:30\/500/);
  assert.match(sent.input, /plus d’intervalles/);
  assert.doesNotMatch(sent.input, /2000 m en/);           // séance d'un autre profil exclue

  assert.equal(data.program.via, 'abonnement');
  const steps = data.program.weeks[0].sessions[0].steps;
  assert.deepEqual(steps[1], { kind: 'work', note: 'Régulier', distanceM: 500, spm: 24, paceS: 140 });
  assert.equal(data.program.weeks[0].sessions[0].resistance, 4);
  assert.equal(steps[2].resistance, 10);                 // borné à 10, différent de la séance
  assert.equal(steps[3].durationS, 60);
  assert.equal((await call('profiles')).data[0].hasProgram, true);
  assert.equal((await call('settings', 'PUT', { claudeToken: '' })).data.claudeToken, null); // effacer

  // --- Claude Code pas connecté ---
  const a = await startServer(3997, { FAKE_MODE: 'auth' }); servers.push(a.srv);
  const { data: p2 } = await a.call('profiles', 'POST', { name: 'Test' });
  const r2 = await a.generate(p2.id);
  assert.equal(r2.status, 'error'); assert.match(r2.error, /pas connecté à ton abonnement/);

  // --- Réponse sans JSON (2 essais puis erreur claire) ---
  const b = await startServer(3996, { FAKE_MODE: 'bad' }); servers.push(b.srv);
  const { data: p3 } = await b.call('profiles', 'POST', { name: 'Test' });
  const r3 = await b.generate(p3.id);
  assert.equal(r3.status, 'error'); assert.match(r3.error, /illisible/);

  // --- Claude Code non installé ---
  const c = await startServer(3995, { CLAUDE_BIN: '/nexiste/pas/claude' }); servers.push(c.srv);
  const { data: p4 } = await c.call('profiles', 'POST', { name: 'Test' });
  const r4 = await c.generate(p4.id);
  assert.equal(r4.status, 'error'); assert.match(r4.error, /introuvable/);

  console.log('OK — API profils + programme Claude (abonnement)');
} finally { servers.forEach((s) => s.kill()); }
