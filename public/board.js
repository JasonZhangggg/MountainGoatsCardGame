import { MOUNTAINS } from '/rules.js';

export const W = 480;
export const H = 404;
const GROUND = 330;
const STEP = 62;
const CAMP_Y = 360;
const SVG_NS = 'http://www.w3.org/2000/svg';
// Each board needs its own clipPath ids: a duplicate id inside a hidden board would break clipping in the visible one.
let boardCount = 0;

export const TERRAIN = [
  { name: 'meadow', bands: ['#3f7d31', '#5e9e3f', '#8cc35c'], ink: '#24481c', speck: '#d8f0a8' },
  { name: 'autumn', bands: ['#93531a', '#c47a26', '#e3a94c'], ink: '#5a320d', speck: '#ffe0a0' },
  { name: 'red rock', bands: ['#7a3020', '#a54a31', '#cc7353'], ink: '#4a1a10', speck: '#f3c2ac' },
  { name: 'slate', bands: ['#3f4856', '#5d6879', '#8592a5'], ink: '#262c35', speck: '#dfe6ef', cap: '#e9eef4' },
  { name: 'glacier', bands: ['#285f86', '#4389b8', '#93c8e8'], ink: '#163a54', speck: '#ffffff', cap: '#f4fbff' },
  { name: 'snowfield', bands: ['#86b2cf', '#bcdcef', '#f2f8fc'], ink: '#3d6680', speck: '#7fb4d6', cap: '#ffffff' },
];

const cx = (m) => 40 + 80 * m;
const ledgeY = (k) => GROUND - STEP * k;
const isTop = (m, k) => k === MOUNTAINS[m].height;

/** Where goats stand on mountain m at space k (0 = camp at the foot). */
export function spot(m, k) {
  if (k === 0) return { x: cx(m), y: CAMP_Y };
  if (isTop(m, k)) return { x: cx(m), y: ledgeY(k) };
  return { x: cx(m) + (k % 2 ? -15 : 15), y: ledgeY(k) };
}

function segment(m, k) {
  const a = spot(m, k - 1);
  const b = spot(m, k);
  const side = Math.sign(a.x - b.x) || 1;
  return [a, { x: (a.x + b.x) / 2 + side * 30, y: (a.y + b.y) / 2 }, b];
}

const bez = ([a, c, b], t) => ({
  x: (1 - t) ** 2 * a.x + 2 * (1 - t) * t * c.x + t * t * b.x,
  y: (1 - t) ** 2 * a.y + 2 * (1 - t) * t * c.y + t * t * b.y,
});

export function trailD(m, from = 0, to = MOUNTAINS[m].height) {
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  let d = '';
  for (let k = lo + 1; k <= hi; k++) {
    const [a, c, b] = segment(m, k);
    d += `${d ? '' : `M${a.x} ${a.y}`} Q${c.x} ${c.y} ${b.x} ${b.y}`;
  }
  return d;
}

function seeded(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

function el(name, attrs = {}, parent = null) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  parent?.append(node);
  return node;
}

function peakPath(m, rand) {
  const x = cx(m);
  const apex = ledgeY(MOUNTAINS[m].height) + 3;
  const left = [];
  const right = [];
  const steps = 6;
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const y = GROUND + 12 - (GROUND + 12 - apex) * t;
    const half = 14 + (66 - 14) * (1 - t);
    left.push(`L${(x - half + (rand() - 0.5) * 9).toFixed(1)} ${(y + (rand() - 0.5) * 6).toFixed(1)}`);
    right.unshift(`L${(x + half + (rand() - 0.5) * 9).toFixed(1)} ${(y + (rand() - 0.5) * 6).toFixed(1)}`);
  }
  return `M${x - 70} ${GROUND + 14} ${left.join(' ')} L${x - 15} ${apex + 3} Q${x} ${apex - 9} ${x + 15} ${apex + 3} ${right.join(' ')} L${x + 70} ${GROUND + 14} Z`;
}

function wavyBand(m, top, rand, amp = 5) {
  const x0 = cx(m) - 80;
  let d = `M${x0} ${top}`;
  for (let i = 0; i < 5; i++) {
    const xa = x0 + i * 32 + 16;
    const xb = x0 + (i + 1) * 32;
    d += ` Q${xa} ${(top + (rand() - 0.5) * 2 * amp).toFixed(1)} ${xb} ${(top + (rand() - 0.5) * amp).toFixed(1)}`;
  }
  return `${d} L${x0 + 160} ${GROUND + 20} L${x0} ${GROUND + 20} Z`;
}

function drawScenery(svg, uid) {
  const defs = el('defs', {}, svg);
  const back = el('g', { class: 'scenery' }, svg);
  el('path', { class: 'hill-far', d: 'M0 250 Q60 205 120 232 T240 220 T360 200 T480 226 V404 H0 Z' }, back);
  el('path', { class: 'hill-near', d: 'M0 300 Q50 270 110 292 T230 282 T350 276 T480 290 V404 H0 Z' }, back);
  const peaks = el('g', { class: 'peaks' }, svg);
  MOUNTAINS.forEach((mtn, m) => {
    const rand = seeded(97 + m * 131);
    const t = TERRAIN[m];
    const apex = ledgeY(mtn.height);
    const d = peakPath(m, rand);
    const clip = el('clipPath', { id: `${uid}-peak-${m}` }, defs);
    el('path', { d }, clip);
    const g = el('g', { class: 'peak', 'data-m': m }, peaks);
    el('path', { d, fill: t.bands[2] }, g);
    const body = el('g', { 'clip-path': `url(#${uid}-peak-${m})` }, g);
    const span = GROUND + 12 - apex;
    el('path', { d: wavyBand(m, apex + span * 0.34, rand), fill: t.bands[1] }, body);
    el('path', { d: wavyBand(m, apex + span * 0.68, rand, 4), fill: t.bands[0] }, body);
    if (t.cap) {
      let cap = `M${cx(m) - 40} ${apex - 10}`;
      for (let i = 0; i <= 8; i++) cap += ` L${cx(m) - 40 + i * 10} ${(apex + 12 + (i % 2 ? 8 : 0) + rand() * 6).toFixed(1)}`;
      el('path', { d: `${cap} L${cx(m) + 40} ${apex - 10} Z`, fill: t.cap }, body);
    }
    el('path', { d: `M${cx(m)} ${apex - 4} L${cx(m) + 4} ${GROUND} L${cx(m) + 80} ${GROUND + 20} L${cx(m) + 80} ${apex - 4} Z`, fill: '#000', opacity: 0.13 }, body);
    for (let i = 0; i < 16; i++) {
      el('circle', { cx: (cx(m) - 50 + rand() * 100).toFixed(1), cy: (apex + 10 + rand() * span).toFixed(1), r: (0.8 + rand() * 1.3).toFixed(1), fill: t.speck, opacity: 0.35 }, body);
    }
    if (m <= 1) {
      for (let i = 0; i < 7; i++) {
        const px = cx(m) - 46 + rand() * 92;
        const py = GROUND - rand() * span * 0.45;
        if (Math.abs(px - cx(m)) < 30 && py < GROUND - 20) continue;
        const s = 4 + rand() * 3;
        el('path', { d: `M${px.toFixed(1)} ${(py - s * 2.2).toFixed(1)} L${(px + s).toFixed(1)} ${py.toFixed(1)} L${(px - s).toFixed(1)} ${py.toFixed(1)} Z`, fill: m === 0 ? '#21461b' : '#b5481a', opacity: 0.85 }, body);
      }
    }
  });
  el('rect', { class: 'night-tint', x: 0, y: 0, width: W, height: H }, svg);
  el('path', { class: 'ground', d: `M0 ${GROUND + 8} Q120 ${GROUND - 2} 240 ${GROUND + 6} T480 ${GROUND + 4} V${H} H0 Z` }, svg);
  return defs;
}

function drawTrails(svg, decorative) {
  const trails = el('g', { class: 'trails' }, svg);
  const marks = { flags: [], piles: [], counts: [], rings: [] };
  MOUNTAINS.forEach((mtn, m) => {
    const t = TERRAIN[m];
    el('path', { class: 'trail', d: trailD(m) }, trails);
    for (let k = 1; k < mtn.height; k++) {
      const { x, y } = spot(m, k);
      el('path', { class: 'ledge', d: `M${x - 21} ${y} Q${x} ${y + 5} ${x + 21} ${y} L${x + 17} ${y + 6} Q${x} ${y + 10} ${x - 17} ${y + 6} Z`, fill: t.ink }, trails);
      el('path', { class: 'ledge-lip', d: `M${x - 20} ${y} Q${x} ${y + 5} ${x + 20} ${y}` }, trails);
      const pip = el('text', { class: 'ledge-num', x: Math.max(7, x + (k % 2 ? -27 : 27)), y: y + 4, 'text-anchor': 'middle', 'aria-hidden': 'true' }, trails);
      pip.textContent = k;
    }
    const top = spot(m, mtn.height);
    el('ellipse', { class: 'summit', cx: top.x, cy: top.y + 3, rx: 22, ry: 5.5 }, trails);
    el('path', { class: 'pole', d: `M${top.x + 21} ${top.y + 2} V${top.y - 34}` }, trails);
    const flag = el('path', { class: 'flag', d: `M${top.x + 22} ${top.y - 34} Q${top.x + 32} ${top.y - 38} ${top.x + 42} ${top.y - 32} L${top.x + 22} ${top.y - 22} Z` }, trails);
    marks.flags.push(flag);
    const camp = spot(m, 0);
    el('ellipse', { class: 'camp', cx: camp.x, cy: camp.y + 3, rx: 34, ry: 7 }, trails);
    el('rect', { class: 'label', x: cx(m) - 18, y: 377, width: 36, height: 24, rx: 12, fill: t.bands[1], stroke: t.ink }, trails);
    const label = el('text', { class: 'label-num', x: cx(m), y: 395, 'text-anchor': 'middle' }, trails);
    label.textContent = mtn.n;
    if (decorative) return;
    const ring = el('ellipse', { class: 'target-ring', cx: 0, cy: 0, rx: 24, ry: 8, hidden: '' }, trails);
    marks.rings.push(ring);
    const pile = el('g', { class: 'pile' }, trails);
    el('rect', { class: 'pile-bg', x: cx(m) - 34, y: 3, width: 68, height: 26, rx: 13 }, pile);
    el('circle', { cx: cx(m) - 20, cy: 16, r: 11, fill: t.bands[1], stroke: t.ink, 'stroke-width': 2 }, pile);
    const value = el('text', { class: 'pile-value', x: cx(m) - 20, y: 20.5, 'text-anchor': 'middle' }, pile);
    value.textContent = mtn.n;
    const count = el('text', { class: 'pile-count', x: cx(m) + 13, y: 21, 'text-anchor': 'middle' }, pile);
    marks.piles.push(pile);
    marks.counts.push(count);
  });
  return marks;
}

const SLOTS = {
  1: [[0, 0]],
  2: [[-11, 0], [11, 0]],
  3: [[-12, 0], [12, 0], [0, -13]],
  4: [[-12, 1], [12, 1], [-12, -12], [12, -12]],
};

function slotFor(m, k, i, n) {
  const base = spot(m, k);
  if (k === 0) return { x: base.x + (i - (n - 1) / 2) * 18, y: base.y };
  const [dx, dy] = SLOTS[Math.min(n, 4)][i];
  return { x: base.x + dx, y: base.y + dy };
}

function facesLeft(m, k) {
  if (k === 0) return true;
  if (isTop(m, k)) return false;
  return spot(m, k).x > cx(m);
}

const initialOf = (name) => [...(name || '?').trim()][0]?.toUpperCase() ?? '?';

export function goatSvg(color, name, extraClass = '') {
  const span = document.createElement('span');
  span.className = `goat-icon ${extraClass}`;
  span.style.setProperty('--goat', color);
  span.innerHTML = '<svg viewBox="0 0 34 30" aria-hidden="true"><use class="halo" href="#goat-shape"/><use class="body" href="#goat-shape"/></svg><b></b>';
  span.querySelector('b').textContent = initialOf(name);
  return span;
}

export class Board {
  constructor(root, { decorative = false } = {}) {
    this.root = root;
    this.reduced = false;
    root.classList.add('board');
    root.innerHTML = '<div class="sky" aria-hidden="true"><i class="sun"></i><i class="cloud c1"></i><i class="cloud c2"></i><i class="cloud c3"></i></div>';
    this.svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'range', 'aria-hidden': 'true', focusable: 'false' }, root);
    drawScenery(this.svg, `board${++boardCount}`);
    this.marks = drawTrails(this.svg, decorative);
    if (decorative) return;
    this.previewLayer = el('g', { class: 'preview-paths' }, this.svg);
    this.layer = document.createElement('div');
    this.layer.className = 'goat-layer';
    root.append(this.layer);
    this.fx = document.createElement('div');
    this.fx.className = 'fx-layer';
    root.append(this.fx);
    this.goats = [];
    this.pos = [];
    this.ghosts = [];
  }

  setup(players) {
    this.layer.replaceChildren();
    this.goats = players.map((p, i) => MOUNTAINS.map((_, m) => {
      const g = document.createElement('div');
      g.className = 'goat';
      g.dataset.player = i;
      g.dataset.m = m;
      g.append(goatSvg(p.color, p.name));
      this.layer.append(g);
      return g;
    }));
    this.pos = players.map(() => MOUNTAINS.map(() => 0));
    this.key = players.map((p) => `${p.name}/${p.color}`).join('|');
  }

  /** Lays out every goat for the given game state; goats whose spot changed slide unless told otherwise. */
  sync(game, { slide = true } = {}) {
    const key = game.players.map((p) => `${p.name}/${p.color}`).join('|');
    if (key !== this.key || this.goats.length !== game.players.length) this.setup(game.players);
    this.pos = game.players.map((p) => [...p.pos]);
    this.place(slide);
    game.supply.forEach((count, m) => this.setPile(m, count));
    MOUNTAINS.forEach((mtn, m) => {
      const king = game.players.findIndex((p) => p.pos[m] === mtn.height);
      this.setFlag(m, king === -1 ? null : game.players[king].color);
    });
  }

  targets() {
    const out = new Map();
    MOUNTAINS.forEach((_, m) => {
      const bySpot = new Map();
      this.pos.forEach((pp, p) => {
        const k = pp[m];
        if (!bySpot.has(k)) bySpot.set(k, []);
        bySpot.get(k).push(p);
      });
      for (const [k, list] of bySpot) {
        list.forEach((p, i) => out.set(this.goats[p][m], { ...slotFor(m, k, i, list.length), k, m, left: facesLeft(m, k) }));
      }
    });
    return out;
  }

  place(slide, skip = new Set()) {
    const scale = this.root.clientWidth / W;
    for (const [goat, t] of this.targets()) {
      const oldX = Number(goat.dataset.x);
      const oldY = Number(goat.dataset.y);
      goat.style.left = `${(t.x / W) * 100}%`;
      goat.style.top = `${(t.y / H) * 100}%`;
      goat.style.zIndex = Math.round(t.y);
      goat.dataset.x = t.x;
      goat.dataset.y = t.y;
      goat.dataset.space = t.k;
      goat.classList.toggle('left', t.left);
      if (slide && !skip.has(goat) && !this.reduced && Number.isFinite(oldX) && (oldX !== t.x || oldY !== t.y)) {
        goat.animate([{ transform: `translate(${(oldX - t.x) * scale}px, ${(oldY - t.y) * scale}px)` }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
    }
  }

  async travel(p, m, from, to, { duration, lift, spin = 0, easing = 'ease-in-out' }) {
    const goat = this.goats[p]?.[m];
    if (!goat) return;
    const start = { x: Number(goat.dataset.x), y: Number(goat.dataset.y) };
    this.pos[p][m] = to;
    this.place(true, new Set([goat]));
    if (this.reduced) return;
    const end = { x: Number(goat.dataset.x), y: Number(goat.dataset.y) };
    const scale = this.root.clientWidth / W;
    const segs = [];
    if (to > from) for (let k = from + 1; k <= to; k++) segs.push(segment(m, k));
    else for (let k = from; k > to; k--) segs.push([...segment(m, k)].reverse());
    const frames = [];
    const N = 10 * segs.length;
    for (let i = 0; i <= N; i++) {
      const u = i / N;
      const s = Math.min(segs.length - 1, Math.floor(u * segs.length));
      const t = u * segs.length - s;
      const pt = bez(segs[s], t);
      const base0 = segs[s][0];
      const base1 = segs[s][2];
      // Slot offsets ease from the start cluster to the end cluster so the goat lands exactly where layout put it.
      const ox = (start.x - spot(m, from).x) * (1 - u) + (end.x - spot(m, to).x) * u;
      const oy = (start.y - spot(m, from).y) * (1 - u) + (end.y - spot(m, to).y) * u;
      const hop = Math.sin(Math.PI * t) * lift * (base1.y < base0.y ? 1 : 0.6);
      const x = pt.x + ox - end.x;
      const y = pt.y + oy - hop - end.y;
      frames.push({ transform: `translate(${(x * scale).toFixed(1)}px, ${(y * scale).toFixed(1)}px) rotate(${(spin * u).toFixed(0)}deg)` });
    }
    frames.forEach((f, i) => {
      f.offset = (i / N) * 0.92;
    });
    frames.push({ transform: 'translate(0, 0) scale(1.15, .8)', offset: 0.97 }, { transform: 'none', offset: 1 });
    goat.classList.add('moving');
    await goat.animate(frames, { duration, easing }).finished.catch(() => {});
    goat.classList.remove('moving');
  }

  hop(p, m, from, to) {
    return this.travel(p, m, from, to, { duration: 560, lift: 22 });
  }

  tumble(p, m, from) {
    return this.travel(p, m, from, 0, { duration: 650 + from * 160, lift: 10, spin: -720, easing: 'cubic-bezier(.5,0,.7,1)' });
  }

  bounce(p, m) {
    const goat = this.goats[p]?.[m];
    if (!goat || this.reduced) return Promise.resolve();
    return goat.animate([{ transform: 'none' }, { transform: 'translateY(-14px) scale(1.08)' }, { transform: 'none' }], { duration: 420, easing: 'ease-out' }).finished.catch(() => {});
  }

  setActive(p) {
    this.goats.forEach((row, i) => row.forEach((g) => g.classList.toggle('idle', i === p)));
  }

  setPile(m, count, pulse = false) {
    const text = this.marks.counts[m];
    if (!text) return;
    text.textContent = `×${count}`;
    this.marks.piles[m].classList.toggle('empty', count === 0);
    if (pulse && !this.reduced) this.marks.piles[m].animate([{ opacity: 1 }, { opacity: 0.4 }, { opacity: 1 }], { duration: 400 });
  }

  setFlag(m, color, flip = false) {
    const flag = this.marks.flags[m];
    if (!flag) return;
    const was = flag.dataset.color ?? '';
    flag.dataset.color = color ?? '';
    flag.classList.toggle('unclaimed', !color);
    flag.style.fill = color ?? '';
    if (flip && was !== (color ?? '') && !this.reduced) {
      flag.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(-.2)' }, { transform: 'scaleX(1)' }], { duration: 520, easing: 'ease-in-out' });
    }
  }

  pileRect(m) {
    return this.marks.piles[m].getBoundingClientRect();
  }

  spotRect(m, k) {
    const r = this.root.getBoundingClientRect();
    const s = spot(m, k);
    return { x: r.left + (s.x / W) * r.width, y: r.top + (s.y / H) * r.height };
  }

  /** preview: { player, color, name, ghosts: [{m, k, label}], paths: [{m, from, to}], knocks: [{p, m}], rings: [{m, k}], tokens: [{m, n}] } */
  showPreview(preview) {
    this.clearPreview();
    if (!preview) return;
    for (const { m, from, to } of preview.paths) {
      if (to === from) continue;
      el('path', { class: 'preview-path', d: trailD(m, from, to), style: `stroke:${preview.color}` }, this.previewLayer);
    }
    preview.rings.forEach(({ m, k }, i) => {
      const ring = this.marks.rings[m];
      const s = spot(m, k);
      ring.setAttribute('cx', s.x);
      ring.setAttribute('cy', s.y + 2);
      ring.removeAttribute('hidden');
      ring.dataset.i = i;
    });
    for (const { m, k, label } of preview.ghosts) {
      const occupants = this.pos.filter((pp, p) => pp[m] === k && p !== preview.player && !preview.knocks.some((x) => x.p === p && x.m === m)).length;
      const t = slotFor(m, k, Math.min(occupants, 3), Math.min(occupants + 1, 4));
      const g = document.createElement('div');
      g.className = 'goat ghost';
      g.classList.toggle('left', facesLeft(m, k));
      g.dataset.ghost = '';
      g.dataset.m = m;
      g.dataset.space = k;
      g.style.left = `${(t.x / W) * 100}%`;
      g.style.top = `${(t.y / H) * 100}%`;
      g.style.zIndex = 500;
      g.append(goatSvg(preview.color, preview.name));
      if (label) {
        const tag = document.createElement('i');
        tag.className = 'ghost-tag';
        tag.textContent = label;
        g.append(tag);
      }
      this.layer.append(g);
      this.ghosts.push(g);
    }
    for (const { p, m } of preview.knocks) this.goats[p]?.[m]?.classList.add('will-fall');
    for (const { m, n } of preview.tokens) {
      const top = spot(m, MOUNTAINS[m].height);
      const badge = document.createElement('span');
      badge.className = 'token-badge';
      badge.textContent = `+${n}`;
      badge.dataset.m = m;
      badge.style.left = `${((top.x - 16) / W) * 100}%`;
      badge.style.top = `${((top.y - 30) / H) * 100}%`;
      this.fx.append(badge);
      this.ghosts.push(badge);
    }
  }

  clearPreview() {
    this.previewLayer?.replaceChildren();
    this.marks.rings.forEach((r) => r.setAttribute('hidden', ''));
    this.ghosts.forEach((g) => g.remove());
    this.ghosts = [];
    this.goats.flat().forEach((g) => g.classList.remove('will-fall'));
  }
}
