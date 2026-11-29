// Génération du programme d'entraînement avec Claude.
//
// Mode par défaut : Claude Code en ligne de commande (`claude -p`) avec ton abonnement
// Claude (Pro/Max), comme dans le terminal — aucune clé API, rien de facturé à l'usage.
// Mode optionnel : si ANTHROPIC_API_KEY est définie, appel direct de l'API (payant à l'usage).
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CLAUDE_BIN = process.env.CLAUDE_BIN || 'claude';
const API_URL = (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com') + '/v1/messages';
const API_MODELS = { sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5', haiku: 'claude-haiku-5-5' };
const TIMEOUT_MS = Number(process.env.CLAUDE_TIMEOUT_MS) || 600_000;
// Claude Code doit seulement répondre en texte : aucun outil (fichiers, commandes, web)
const NO_TOOLS = ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Task', 'TodoWrite'];

const fail = (status, message) => Object.assign(new Error(message), { status });

// ---------- Format attendu ----------
const SCHEMA = `{
  "title": "titre court du programme",
  "summary": "2-3 phrases : logique du programme et progression",
  "weeks": [
    {
      "week": 1,
      "focus": "thème de la semaine",
      "sessions": [
        {
          "title": "nom de la séance",
          "goal": "objectif en une phrase",
          "resistance": 4,
          "steps": [
            { "kind": "warmup|work|rest|cooldown", "durationS": 300, "spm": 20, "note": "consigne courte" },
            { "kind": "work", "distanceM": 500, "spm": 24, "paceS": 140, "rpe": 7, "note": "consigne courte" },
            { "kind": "work", "durationS": 30, "spm": 30, "resistance": 6, "rpe": 9, "note": "sprint" }
          ]
        }
      ]
    }
  ],
  "tips": ["conseil 1", "conseil 2"]
}`;

const RULES = `Tu es un coach d'aviron indoor expérimenté. Tu conçois des programmes au rameur
progressifs, sûrs et réalistes pour un usage à domicile (rameur à air Merach R50 Pro, résistance
réglée à la main de 1 à 10).
Règles :
- Chaque séance commence par un échauffement (warmup) et finit par un retour au calme (cooldown).
- Chaque étape a soit durationS (secondes) soit distanceM (mètres), jamais les deux, et une note courte.
- Donne une cadence cible spm (coups/min) pour chaque étape ; une allure cible paceS (secondes pour
  500 m) seulement si le niveau ou l'historique permet de l'estimer de façon réaliste, sinon rpe
  (effort ressenti de 1 à 10, à ne pas confondre avec la résistance).
- Pour chaque séance, indique resistance : la position du levier de résistance du rameur (1 à 10).
  Repères : débutant 3-4, endurance 3-5, puissance ou sprints 5-7 ; au-delà de 7 rarement utile.
  Mets resistance sur une étape seulement si elle doit différer de celle de la séance.
- Respecte le nombre de séances par semaine et la durée maximale par séance.
- Progression de 5 à 10 % par semaine maximum, semaine allégée toutes les 3-4 semaines.
- Si l'utilisateur signale une douleur ou une contrainte de santé, adapte et recommande l'avis
  d'un professionnel dans les conseils.
- Tout le texte est en français.`;

function describe(profile, history, request) {
  const p = profile;
  const lines = [
    `Prénom : ${p.name}`,
    p.sex && `Sexe : ${p.sex}`,
    p.age && `Âge : ${p.age} ans`,
    p.heightCm && `Taille : ${p.heightCm} cm`,
    p.weightKg && `Poids : ${p.weightKg} kg`,
    `Niveau au rameur : ${p.level || 'débutant'}`,
    `Objectifs : ${p.goals || 'forme générale'}`,
    `Séances par semaine : ${p.sessionsPerWeek || 3}`,
    `Durée maximale par séance : ${p.maxMinutes || 30} min`,
    `Durée du programme : ${p.weeks || 6} semaines`,
    p.constraints && `Contraintes / santé : ${p.constraints}`,
  ].filter(Boolean);

  const hist = history.slice(0, 15).map((s) =>
    `- ${s.date.slice(0, 10)} : ${s.distance} m en ${Math.round(s.duration / 60)} min` +
    (s.avgPace ? `, allure ${Math.floor(s.avgPace / 60)}:${String(s.avgPace % 60).padStart(2, '0')}/500` : '') +
    (s.avgSpm ? `, ${s.avgSpm} cps/min` : '') + (s.avgPower ? `, ${s.avgPower} W` : '') +
    (s.title ? ` (${s.title})` : ''));

  return [
    `Date du jour : ${new Date().toISOString().slice(0, 10)}`,
    'Profil :', ...lines,
    hist.length ? `\nDernières séances enregistrées :\n${hist.join('\n')}` : '\nAucune séance enregistrée pour le moment.',
    p.program ? `\nProgramme actuel : « ${p.program.title} » — ${p.program.summary}` : '',
    request ? `\nDemande de l'utilisateur : ${request}` : '',
  ].join('\n');
}

// ---------- Nettoyage de la sortie ----------
export function extractJson(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = fenced ? fenced[1] : text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  return JSON.parse(raw);
}

const clamp10 = (v) => (Number(v) > 0 ? Math.min(10, Math.max(1, Math.round(Number(v)))) : null);

export function normalize(prog) {
  if (!prog || !Array.isArray(prog.weeks) || !prog.weeks.length) throw new Error('programme sans semaines');
  prog.weeks = prog.weeks.map((w, wi) => ({
    week: w.week || wi + 1,
    focus: w.focus || '',
    sessions: (w.sessions || []).map((s, si) => ({
      id: `w${wi + 1}s${si + 1}`,
      title: s.title || `Séance ${si + 1}`, goal: s.goal || '',
      ...(clamp10(s.resistance) && { resistance: clamp10(s.resistance) }),
      steps: (s.steps || []).map((st) => {
        const step = { kind: ['warmup', 'work', 'rest', 'cooldown'].includes(st.kind) ? st.kind : 'work', note: st.note || '' };
        if (st.distanceM > 0) step.distanceM = Math.round(st.distanceM);
        else step.durationS = Math.round(st.durationS > 0 ? st.durationS : 60);
        for (const k of ['spm', 'paceS', 'rpe']) if (st[k] > 0) step[k] = Math.round(st[k]);
        if (clamp10(st.resistance) && clamp10(st.resistance) !== clamp10(s.resistance)) step.resistance = clamp10(st.resistance);
        return step;
      }),
    })).filter((s) => s.steps.length),
  }));
  return { title: prog.title || 'Programme', summary: prog.summary || '', weeks: prog.weeks, tips: prog.tips || [] };
}

// ---------- Mode abonnement : Claude Code CLI ----------
function runClaude(prompt, cfg) {
  return new Promise(async (resolve, reject) => {
    // Dossier vide : Claude Code n'a accès à aucun fichier du NUC
    const cwd = await mkdtemp(join(tmpdir(), 'rameur-claude-'));
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY; // sinon Claude Code facturerait l'API au lieu de l'abonnement
    if (cfg.token) env.CLAUDE_CODE_OAUTH_TOKEN = cfg.token; // jeton saisi dans les Réglages

    const args = ['-p', '--output-format', 'json', '--model', cfg.model, '--max-turns', '5',
      '--append-system-prompt', "Réponds directement dans ta réponse texte. N'utilise aucun outil et n'écris aucun fichier.",
      '--disallowedTools', ...NO_TOOLS];
    const t0 = Date.now();
    const child = spawn(CLAUDE_BIN, args, { cwd, env });
    let out = '', err = '';
    const timer = setTimeout(() => child.kill('SIGTERM'), TIMEOUT_MS);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer); rm(cwd, { recursive: true, force: true });
      reject(fail(503, e.code === 'ENOENT'
        ? `Claude Code introuvable sur le NUC (« ${CLAUDE_BIN} »). Voir README, section Claude.`
        : `Claude Code : ${e.message}`));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer); rm(cwd, { recursive: true, force: true });
      const sec = Math.round((Date.now() - t0) / 1000);
      if (signal) { console.error(`[claude] délai dépassé après ${sec} s`); return reject(fail(504, `Claude n'a pas répondu en ${Math.round(TIMEOUT_MS / 60000)} min`)); }
      console.log(`[claude] terminé en ${sec} s (code ${code}, ${out.length} caractères)`);
      let res;
      try { res = JSON.parse(out); } catch { return reject(fail(502, `Claude Code (code ${code}) : ${(err || out).trim().slice(0, 300) || 'réponse vide'}`)); }
      if (res.is_error || code !== 0) {
        const msg = String(res.result || res.subtype || err || '').trim();
        console.error('[claude] erreur :', msg.slice(0, 500), err.slice(0, 500));
        if (/max_turns/.test(res.subtype || '')) return reject(fail(502, 'Claude a tenté d’utiliser des outils au lieu de répondre (max turns). Réessaie.'));
        const auth = /auth|login|401|token|credit/i.test(msg);
        return reject(fail(502, auth ? `Claude n'est pas connecté à ton abonnement : vérifie le jeton dans ⚙ Réglages (${msg.slice(0, 150)})` : `Claude Code : ${msg.slice(0, 300)}`));
      }
      resolve(res.result || '');
    });
    child.stdin.end(prompt);
  });
}

async function viaCli(profile, history, request, cfg) {
  const base = `${RULES}

Réponds UNIQUEMENT avec un objet JSON valide, sans texte autour, au format suivant :
${SCHEMA}

${describe(profile, history, request)}`;

  let prompt = base, lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    const text = await runClaude(prompt, cfg);
    try { return normalize(extractJson(text)); }
    catch (e) {
      lastErr = e;
      console.error(`[claude] réponse non exploitable (${e.message}) : ${text.slice(0, 300)}`);
      prompt = `${base}\n\nTa réponse précédente n'était pas un JSON exploitable (${e.message}). Renvoie uniquement l'objet JSON.`;
    }
  }
  throw fail(502, `Programme illisible renvoyé par Claude : ${lastErr.message}`);
}

// ---------- Mode API (optionnel, payant à l'usage) ----------
async function viaApi(profile, history, request, cfg) {
  const res = await fetch(API_URL, {
    method: 'POST',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'content-type': 'application/json', 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: API_MODELS[cfg.model] || cfg.model,
      max_tokens: 16000,
      system: `${RULES}\nRéponds uniquement avec un objet JSON au format :\n${SCHEMA}`,
      messages: [{ role: 'user', content: describe(profile, history, request) }],
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw fail(502, `Claude : ${body.error?.message || res.statusText}`);
  const text = body.content?.filter((c) => c.type === 'text').map((c) => c.text).join('') || '';
  try { return normalize(extractJson(text)); } catch (e) { throw fail(502, `Programme illisible : ${e.message}`); }
}

export async function generateProgram(profile, history, request, cfg) {
  const prog = cfg.apiKey
    ? await viaApi(profile, history, request, cfg)
    : await viaCli(profile, history, request, cfg);
  return { ...prog, generatedAt: new Date().toISOString(), via: cfg.apiKey ? 'api' : 'abonnement', model: cfg.model };
}

// Bouton « Tester » des Réglages
export async function testClaude(cfg) {
  if (cfg.apiKey) {
    const res = await fetch(API_URL, {
      method: 'POST', signal: AbortSignal.timeout(60_000),
      headers: { 'content-type': 'application/json', 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: API_MODELS[cfg.model] || cfg.model, max_tokens: 10, messages: [{ role: 'user', content: 'Réponds juste OK' }] }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw fail(502, `Clé API refusée : ${body.error?.message || res.statusText}`);
    return { ok: true, via: 'api' };
  }
  await runClaude('Réponds juste OK', cfg);
  return { ok: true, via: 'abonnement' };
}
