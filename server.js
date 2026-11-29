// Serveur Rameur — Node.js >= 18, aucune dépendance
// Sert la PWA (./public), stocke profils et séances en JSON (./data), appelle Claude pour les programmes
import http from 'node:http';
import { readFile, writeFile, readdir, mkdir, rm } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { generateProgram, testClaude } from './coach.js';
import { initSettings, publicSettings, updateSettings, claudeConfig } from './settings.js';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const DATA = process.env.DATA_DIR || join(ROOT, 'data');
const SESSIONS = join(DATA, 'sessions');
const PROFILES = join(DATA, 'profiles');
const PORT = Number(process.env.PORT) || 3000;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const PROFILE_FIELDS = ['name', 'sex', 'age', 'heightCm', 'weightKg', 'level', 'goals', 'sessionsPerWeek', 'maxMinutes', 'weeks', 'constraints'];

await mkdir(SESSIONS, { recursive: true });
await mkdir(PROFILES, { recursive: true });
initSettings(DATA);

const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'Content-Type': type });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const fail = (status, message) => Object.assign(new Error(message), { status });
const safeId = (id) => { if (!/^[\w-]+$/.test(id)) throw fail(400, 'identifiant invalide'); return id; };

async function readBody(req, max = 5e6) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > max) throw fail(413, 'trop volumineux'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { throw fail(400, 'JSON invalide'); }
}

const readJson = async (dir, id) => JSON.parse(await readFile(join(dir, `${safeId(id)}.json`), 'utf8'));
const writeJson = (dir, id, obj) => writeFile(join(dir, `${safeId(id)}.json`), JSON.stringify(obj, null, 1));

async function listSessions(profileId) {
  const files = (await readdir(SESSIONS)).filter((f) => f.endsWith('.json')).sort().reverse();
  const all = await Promise.all(files.map(async (f) => {
    const { samples, ...summary } = JSON.parse(await readFile(join(SESSIONS, f), 'utf8'));
    return { id: f.slice(0, -5), ...summary };
  }));
  return profileId ? all.filter((s) => s.profileId === profileId) : all;
}

function cleanProfile(input, previous = {}) {
  const p = { ...previous };
  for (const k of PROFILE_FIELDS) if (k in input) p[k] = input[k];
  for (const k of ['age', 'heightCm', 'weightKg', 'sessionsPerWeek', 'maxMinutes', 'weeks']) {
    if (p[k] === '' || p[k] == null) delete p[k]; else p[k] = Number(p[k]);
  }
  if (!p.name?.trim()) throw fail(400, 'le prénom est obligatoire');
  p.name = p.name.trim();
  return p;
}

const jobs = new Map();
const jobView = (id) => {
  const j = jobs.get(id);
  return j ? { status: j.status, error: j.error, seconds: Math.round(((j.endedAt || Date.now()) - j.startedAt) / 1000) } : { status: 'idle' };
};
function startJob(profile, request) {
  const job = { status: 'running', startedAt: Date.now() };
  jobs.set(profile.id, job);
  console.log(`[programme] génération pour ${profile.name}…`);
  (async () => {
    const prog = await generateProgram(profile, await listSessions(profile.id), request, await claudeConfig());
    const fresh = await readJson(PROFILES, profile.id);
    fresh.program = prog;
    await writeJson(PROFILES, profile.id, fresh);
    Object.assign(job, { status: 'done', endedAt: Date.now() });
    console.log(`[programme] ${profile.name} : ${prog.weeks.length} semaines en ${jobView(profile.id).seconds} s`);
  })().catch((err) => {
    Object.assign(job, { status: 'error', error: err.message, endedAt: Date.now() });
    console.error(`[programme] ${profile.name} : échec — ${err.message}`);
  });
}

async function route(req, res, path, url) {
  const m = (re) => path.match(re);
  let r;

  // ---- Séances ----
  if (path === '/api/sessions' && req.method === 'GET') return send(res, 200, await listSessions(url.searchParams.get('profile')));
  if (path === '/api/sessions' && req.method === 'POST') {
    const s = await readBody(req);
    if (!s.date || !Array.isArray(s.samples)) throw fail(400, 'séance invalide');
    const id = new Date(s.date).toISOString().replace(/[:.]/g, '-');
    await writeJson(SESSIONS, id, s);
    return send(res, 201, { id });
  }
  if ((r = m(/^\/api\/sessions\/([\w-]+)$/)) && req.method === 'GET') return send(res, 200, await readJson(SESSIONS, r[1]));

  // ---- Profils ----
  if (path === '/api/profiles' && req.method === 'GET') {
    const files = (await readdir(PROFILES)).filter((f) => f.endsWith('.json'));
    const list = await Promise.all(files.map((f) => readJson(PROFILES, f.slice(0, -5))));
    return send(res, 200, list.map(({ program, ...p }) => ({ ...p, hasProgram: !!program })).sort((a, b) => a.name.localeCompare(b.name)));
  }
  if (path === '/api/profiles' && req.method === 'POST') {
    const p = { id: randomUUID(), ...cleanProfile(await readBody(req)), createdAt: new Date().toISOString() };
    await writeJson(PROFILES, p.id, p);
    return send(res, 201, p);
  }
  if ((r = m(/^\/api\/profiles\/([\w-]+)$/))) {
    if (req.method === 'GET') return send(res, 200, await readJson(PROFILES, r[1]));
    if (req.method === 'PUT') {
      const p = cleanProfile(await readBody(req), await readJson(PROFILES, r[1]));
      await writeJson(PROFILES, r[1], p);
      return send(res, 200, p);
    }
    if (req.method === 'DELETE') { await rm(join(PROFILES, `${safeId(r[1])}.json`)); return send(res, 204, ''); }
  }

  // ---- Réglages ----
  if (path === '/api/settings' && req.method === 'GET') return send(res, 200, await publicSettings());
  if (path === '/api/settings' && req.method === 'PUT') return send(res, 200, await updateSettings(await readBody(req)));
  if (path === '/api/settings/test' && req.method === 'POST') return send(res, 200, await testClaude(await claudeConfig()));

  // ---- Programme généré par Claude ----
  // Génération en tâche de fond : le téléphone peut se mettre en veille, il relit l'état ensuite
  if ((r = m(/^\/api\/profiles\/([\w-]+)\/program$/)) && req.method === 'POST') {
    const { request } = await readBody(req);
    const profile = await readJson(PROFILES, r[1]);
    if (jobs.get(profile.id)?.status !== 'running') startJob(profile, request?.slice(0, 1000));
    return send(res, 202, jobView(profile.id));
  }
  if ((r = m(/^\/api\/profiles\/([\w-]+)\/program\/status$/)) && req.method === 'GET') return send(res, 200, jobView(safeId(r[1])));

  // ---- Fichiers statiques ----
  if (path.startsWith('/api/')) throw fail(404, 'introuvable');
  if (req.method !== 'GET') throw fail(405, 'méthode non autorisée');
  const file = normalize(join(PUBLIC, path === '/' ? 'index.html' : path));
  if (!file.startsWith(PUBLIC)) throw fail(403, 'interdit');
  return send(res, 200, await readFile(file), TYPES[extname(file)] || 'application/octet-stream');
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try { await route(req, res, url.pathname, url); }
  catch (err) {
    const status = err.code === 'ENOENT' ? 404 : err.status || 500;
    if (status >= 500) console.error(err);
    send(res, status, { error: status === 404 ? 'introuvable' : err.message });
  }
}).listen(PORT, () => console.log(`Rameur : http://0.0.0.0:${PORT}`));
