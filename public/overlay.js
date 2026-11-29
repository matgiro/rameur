// Surimpression des stats :
//  - StatsPip : fenêtre flottante Android (Picture-in-Picture) au-dessus de YouTube, Netflix…
//    Les stats sont dessinées dans un canvas, diffusé dans une <video> mise en PiP.
//  - drawStats : rendu commun du canvas
import { formatPace, formatTime } from './ftms.js';

const COL = { bg: '#0b1220', card: '#141d30', txt: '#e8edf7', mut: '#8a96ad', acc: '#3ea6ff',
  ok: '#4ade80', slow: '#fbbf24', fast: '#3ea6ff', warmup: '#4ade80', cooldown: '#4ade80', rest: '#fbbf24', work: '#ff7a59' };

export function drawStats(ctx, v, W, H) {
  ctx.fillStyle = COL.bg; ctx.fillRect(0, 0, W, H);
  const font = (px, w = 700) => `${w} ${px}px system-ui, sans-serif`;
  const guided = !!v.step;
  const top = guided ? 78 : 0;

  // Étape guidée
  if (guided) {
    ctx.fillStyle = COL[v.step.kind] || COL.acc; ctx.font = font(26);
    ctx.textAlign = 'left'; ctx.fillText(v.step.label.toUpperCase(), 20, 36);
    ctx.fillStyle = COL.txt; ctx.textAlign = 'right'; ctx.font = font(30);
    ctx.fillText(v.step.left, W - 20, 38);
    ctx.fillStyle = COL.mut; ctx.font = font(20, 500); ctx.textAlign = 'left';
    ctx.fillText([v.step.target || v.step.note || '', v.step.lever && `levier ${v.step.lever}`].filter(Boolean).join(' · '), 20, 64, W - 40);
    ctx.fillStyle = '#22304d'; ctx.fillRect(0, top - 6, W, 6);
    ctx.fillStyle = COL[v.step.kind] || COL.acc; ctx.fillRect(0, top - 6, W * v.step.ratio, 6);
  }

  // Allure
  const half = W * 0.5;
  ctx.textAlign = 'center';
  ctx.fillStyle = COL.mut; ctx.font = font(20, 600);
  ctx.fillText('/500 m', half / 2, top + 36);
  ctx.fillStyle = COL[v.paceState] || COL.txt; ctx.font = font(guided ? 96 : 112);
  ctx.fillText(formatPace(v.pace), half / 2, top + (guided ? 130 : 150));

  // Grille 2×2
  const cells = [['cps/min', v.spm], ['W', v.power], ['m', v.distance], ['', formatTime(v.time)]];
  const cw = (W - half) / 2, ch = (H - top) / 2;
  cells.forEach(([unit, val], i) => {
    const x = half + (i % 2) * cw, y = top + Math.floor(i / 2) * ch;
    ctx.fillStyle = COL.card; ctx.fillRect(x + 4, y + 6, cw - 8, ch - 12);
    ctx.fillStyle = COL.txt; ctx.font = font(48);
    ctx.fillText(val ?? '–', x + cw / 2, y + ch / 2 + 10);
    ctx.fillStyle = COL.mut; ctx.font = font(18, 500);
    ctx.fillText(unit, x + cw / 2, y + ch / 2 + 38);
  });

  if (v.heartRate) {
    ctx.fillStyle = '#ff5b5b'; ctx.font = font(26); ctx.textAlign = 'center';
    ctx.fillText(`♥ ${v.heartRate}`, half / 2, H - 20);
  }
}

export class StatsPip {
  static supported() { return 'pictureInPictureEnabled' in document && document.pictureInPictureEnabled; }

  constructor(getView) {
    this.getView = getView;
    this.canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 360 });
    this.ctx = this.canvas.getContext('2d');
    this.video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, autoplay: true });
    // La vidéo doit être dans la page et déjà en lecture avant le clic (exigence de Chrome)
    // Taille 16:9 (même invisible) : certaines tablettes prennent la forme de l'élément pour la fenêtre flottante
    Object.assign(this.video.style, { position: 'fixed', width: '64px', height: '36px', opacity: '0', pointerEvents: 'none', bottom: '0', left: '0' });
    document.body.append(this.video);
    this.draw();
    this.video.srcObject = this.canvas.captureStream();
    this.video.play().catch(() => {});
    this.video.addEventListener('leavepictureinpicture', () => this.onChange?.(false));
    this.video.addEventListener('enterpictureinpicture', () => this.onChange?.(true));
    this.timer = setInterval(() => this.draw(), 500);
  }

  draw() { drawStats(this.ctx, this.getView(), this.canvas.width, this.canvas.height); }

  get active() { return document.pictureInPictureElement === this.video; }

  // À appeler directement dans le gestionnaire de clic
  async toggle() {
    if (this.active) return document.exitPictureInPicture();
    this.draw();
    if (this.video.paused) this.video.play().catch(() => {});
    return this.video.requestPictureInPicture();
  }
}

// Lien YouTube / vidéo directe -> élément à insérer dans le lecteur
export function playerFor(url) {
  const yt = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/))([\w-]{11})/);
  if (yt) {
    const f = document.createElement('iframe');
    f.src = `https://www.youtube-nocookie.com/embed/${yt[1]}?autoplay=1&playsinline=1&rel=0`;
    f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    f.allowFullscreen = true;
    return f;
  }
  if (/\.(mp4|webm|m4v|mov|mkv)(\?|$)/i.test(url)) return videoEl(url);
  const f = document.createElement('iframe');
  f.src = url; f.allow = 'autoplay; fullscreen';
  return f;
}

export function videoEl(src) {
  return Object.assign(document.createElement('video'), { src, controls: true, autoplay: true, playsInline: true });
}

// Applis Android ouvertes depuis l'appli (Netflix et Deezer refusent l'affichage dans une page).
// On passe par un « intent » Android SANS adresse de secours : la page Rameur n'est jamais remplacée
// par le site de l'appli (sinon la connexion au rameur est perdue).
export const APPS = {
  netflix: { label: 'Netflix', intent: 'intent://www.netflix.com/browse#Intent;scheme=nflx;package=com.netflix.mediaclient;end', pip: true },
  youtube: { label: 'YouTube', intent: 'intent://www.youtube.com/#Intent;scheme=https;package=com.google.android.youtube;end', pip: true },
  deezer: { label: 'Deezer', intent: 'intent://www.deezer.com/#Intent;scheme=deezer;package=deezer.android.app;end', pip: false },
};

// Les tablettes Android affichent souvent Chrome en « version ordinateur » : l'user agent ne dit plus Android
export const isAndroid = () =>
  /android/i.test(navigator.userAgent) || navigator.userAgentData?.platform === 'Android' ||
  (/Linux/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

export function openApp(key) {
  if (!isAndroid()) return false;
  // Lien temporaire cliqué : Chrome ouvre l'appli sans quitter la page
  const a = Object.assign(document.createElement('a'), { href: APPS[key].intent });
  document.body.append(a); a.click(); a.remove();
  return true;
}
