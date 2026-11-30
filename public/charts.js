// Petites courbes SVG sans dépendance : cadence en direct et détail d'une séance.

/** Moyenne glissante (lisse la cadence coup par coup) */
export function smooth(points, n = 5) {
  return points.map((p, i) => {
    const win = points.slice(Math.max(0, i - n + 1), i + 1).filter((q) => q.y != null);
    return { x: p.x, y: win.length ? win.reduce((a, q) => a + q.y, 0) / win.length : null };
  });
}

/** Réduit le nombre de points pour garder un SVG léger */
function downsample(points, max = 400) {
  if (points.length <= max) return points;
  const step = points.length / max;
  return Array.from({ length: max }, (_, i) => points[Math.floor(i * step)]);
}

const fmtMin = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

/**
 * Trace une courbe dans `el`.
 * @param {HTMLElement} el
 * @param {{x:number,y:number|null}[]} points  x en secondes
 * @param {{color?:string, height?:number, invert?:boolean, target?:number|null, xMin?:number, xMax?:number,
 *          yMin?:number, yMax?:number, format?:(v:number)=>string, bands?:{from:number,to:number,kind:string}[]}} o
 */
export function lineChart(el, points, o = {}) {
  const cs = getComputedStyle(el);
  const inner = el.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
  const W = Math.max(200, inner || 300), H = o.height || 120;
  const pad = { l: 38, r: 8, t: 8, b: 18 };
  const pts = downsample(points.filter((p) => p.y != null && Number.isFinite(p.y)));
  const fmt = o.format || ((v) => String(Math.round(v)));
  if (pts.length < 2) {
    el.innerHTML = `<svg width="${W}" height="${H}" class="chart"><text x="${W / 2}" y="${H / 2}" text-anchor="middle" class="axis">En attente de données…</text></svg>`;
    return;
  }
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  if (o.target) ys.push(o.target);
  const xMin = o.xMin ?? Math.min(...xs), xMax = Math.max(o.xMax ?? Math.max(...xs), xMin + 1);
  let yMin = o.yMin ?? Math.min(...ys), yMax = o.yMax ?? Math.max(...ys);
  const span = Math.max(yMax - yMin, 1);
  yMin -= span * 0.1; yMax += span * 0.1;

  const X = (x) => pad.l + ((x - xMin) / (xMax - xMin)) * (W - pad.l - pad.r);
  const Y = (y) => {
    const r = (y - yMin) / (yMax - yMin);
    return pad.t + (o.invert ? r : 1 - r) * (H - pad.t - pad.b);
  };
  const color = o.color || 'var(--acc)';
  const line = pts.map((p) => `${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(' ');
  const area = `${X(pts[0].x).toFixed(1)},${H - pad.b} ${line} ${X(pts.at(-1).x).toFixed(1)},${H - pad.b}`;

  // Repères : 3 valeurs en Y, début / milieu / fin en X
  const yTicks = [yMin + (yMax - yMin) * 0.15, (yMin + yMax) / 2, yMax - (yMax - yMin) * 0.15];
  const grid = yTicks.map((v) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${Y(v)}" y2="${Y(v)}" class="gridline"/>` +
    `<text x="${pad.l - 6}" y="${Y(v) + 4}" text-anchor="end" class="axis">${fmt(v)}</text>`).join('');
  const xTicks = [xMin, (xMin + xMax) / 2, xMax].map((v, i) =>
    `<text x="${X(v)}" y="${H - 4}" text-anchor="${['start', 'middle', 'end'][i]}" class="axis">${fmtMin(v)}</text>`).join('');

  // Zones des étapes (séance guidée)
  const bands = (o.bands || []).map((b) => `<rect x="${X(b.from)}" y="${pad.t}" width="${Math.max(0, X(b.to) - X(b.from))}" height="${H - pad.t - pad.b}" class="band band-${b.kind}"/>`).join('');
  const target = o.target ? `<line x1="${pad.l}" x2="${W - pad.r}" y1="${Y(o.target)}" y2="${Y(o.target)}" class="target-line"/>` +
    `<text x="${W - pad.r - 2}" y="${Y(o.target) - 4}" text-anchor="end" class="axis target-label">cible ${fmt(o.target)}</text>` : '';

  el.innerHTML = `<svg width="${W}" height="${H}" class="chart" style="--c:${color}">
    ${bands}${grid}
    <polygon points="${area}" class="area"/>
    <polyline points="${line}" class="line"/>
    ${target}${xTicks}
    <circle cx="${X(pts.at(-1).x)}" cy="${Y(pts.at(-1).y)}" r="3.5" class="dot"/>
  </svg>`;
}

/** Zones d'étapes à partir des échantillons (champ `step`) */
export function stepBands(samples, steps) {
  const bands = [];
  let cur = null;
  for (const s of samples) {
    if (s.step == null) continue;
    if (!cur || cur.idx !== s.step) {
      if (cur) cur.to = s.t;
      cur = { idx: s.step, from: s.t, to: s.t, kind: steps?.[s.step]?.kind || s.kind || 'work' };
      bands.push(cur);
    } else cur.to = s.t;
  }
  return bands;
}
