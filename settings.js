// Réglages de l'appli (jeton Claude, modèle…) stockés sur le NUC dans data/settings.json.
// Les secrets ne sont jamais renvoyés au téléphone : seulement « enregistré ✓ …abcd ».
import { readFile, writeFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';

const MODELS = ['sonnet', 'opus', 'haiku'];
let file;

export function initSettings(dataDir) { file = join(dataDir, 'settings.json'); }

export async function loadSettings() {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return {}; }
}

const mask = (v) => (v ? `…${v.slice(-4)}` : null);

// Vue publique pour le téléphone
export async function publicSettings() {
  const s = await loadSettings();
  const envToken = !s.claudeToken && !!process.env.CLAUDE_CODE_OAUTH_TOKEN;
  const envKey = !s.apiKey && !!process.env.ANTHROPIC_API_KEY;
  return {
    claudeToken: mask(s.claudeToken) || (envToken ? 'défini dans CasaOS' : null),
    apiKey: mask(s.apiKey) || (envKey ? 'défini dans CasaOS' : null),
    model: s.model || process.env.CLAUDE_MODEL || 'sonnet',
    mode: (s.apiKey || process.env.ANTHROPIC_API_KEY) ? 'api' : 'abonnement',
    models: MODELS,
  };
}

// Champs absents = inchangés ; chaîne vide = effacer
export async function updateSettings(input) {
  const s = await loadSettings();
  for (const k of ['claudeToken', 'apiKey']) {
    if (typeof input[k] !== 'string') continue;
    const v = input[k].trim();
    if (!v) delete s[k];
    else if (k === 'claudeToken' && !/^sk-ant-oat/.test(v)) throw Object.assign(new Error('Ce jeton ne ressemble pas à un jeton « claude setup-token » (sk-ant-oat…)'), { status: 400 });
    else if (k === 'apiKey' && !/^sk-ant-api/.test(v)) throw Object.assign(new Error('Cette clé ne ressemble pas à une clé API Anthropic (sk-ant-api…)'), { status: 400 });
    else s[k] = v;
  }
  if (input.model && MODELS.includes(input.model)) s.model = input.model;
  await writeFile(file, JSON.stringify(s, null, 1));
  await chmod(file, 0o600).catch(() => {});
  return publicSettings();
}

// Réglages effectifs pour Claude : appli d'abord, puis variables d'environnement
export async function claudeConfig() {
  const s = await loadSettings();
  return {
    token: s.claudeToken || process.env.CLAUDE_CODE_OAUTH_TOKEN || '',
    apiKey: s.apiKey || process.env.ANTHROPIC_API_KEY || '',
    model: s.model || process.env.CLAUDE_MODEL || 'sonnet',
  };
}
