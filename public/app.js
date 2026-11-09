import {
  newGame, legalActions, applyAction, chooseAiAction, isConsistentState, AI_LEVELS, CARD_TYPES,
  OUTCROPS, MEADOW, SUMMIT, HUMAN, RIVAL, GOATS_PER_PLAYER,
} from './game.js';
import { sfx, setSoundEnabled } from './sound.js';

const SAVE_KEY = 'cliffhoof:v1';
const PREFS_KEY = 'cliffhoof:prefs';
const LOG_LIMIT = 40;
const TIMING = { rivalThink: 650, rivalReveal: 1000, hop: 560, knockDelay: 380, rockDelay: 420, knock: 640, fly: 340, endDelay: 1100 };

const $ = (id) => document.getElementById(id);
const els = {
  mountain: $('mountain'), ledges: $('ledges'), fx: $('fx'), hand: $('hand'), hint: $('hint'),
  play: $('play-btn'), discard: $('discard-btn'), status: $('status'), chip: $('level-chip'), scores: $('scores'),
  log: $('log'), announce: $('announce'), rules: $('rules'), options: $('options'), confirm: $('confirm'), end: $('end'),
};

const CARD_FACE = {
  climb: (info) => ({ big: String(info.n), desc: `Move a goat up ${info.n}.`, how: `pick a glowing goat to move it up ${info.n}.` }),
  leap: () => ({ big: '⇈', desc: 'Jump above the highest goat.', how: 'pick a glowing goat to jump it above the highest goat.' }),
  rockslide: () => ({ big: '🪨', desc: 'Knock a rival goat down 3.', how: 'pick a glowing rival goat to knock it down 3.' }),
};

let state;
let log = [];
let renderedLog = null;
let selectedCardId = null;
let pending = null;
let busy = false;
let lastPointer = 'mouse';
let prefs = loadPrefs();
const timers = new Set();

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const place = (pos) => (pos === MEADOW ? 'the meadow' : pos === SUMMIT ? 'the summit' : `ledge ${pos}`);
const herd = (owner) => (owner === HUMAN ? 'your' : "the rival's");
const capitalize = (s) => s[0].toUpperCase() + s.slice(1);
const actor = (p) => (p === HUMAN ? 'You' : 'Rival');
const myTurn = () => state.turn === HUMAN && state.winner === null && !busy;
const cardIn = (player, cardId) => state.players[player].hand.find((c) => c.id === cardId);
const goatEl = (owner, goat) => els.ledges.querySelector(`.goat[data-key="${owner}-${goat}"]`);
const ledgeEl = (pos) => els.ledges.querySelector(`.ledge[data-pos="${pos}"]`);
const make = (tag, className, text) => Object.assign(document.createElement(tag), className ? { className } : {}, text != null ? { textContent: text } : {});

const DESCRIBE = {
  climb: (e) => `${actor(e.player)} played ${CARD_TYPES[e.card].name}. Goat ${e.goat + 1} climbed from ${place(e.from)} to ${place(e.to)}.`,
  leap: (e) => `${actor(e.player)} played Leap. Goat ${e.goat + 1} jumped from ${place(e.from)} to ${place(e.to)}.`,
  headbutt: (e) => `💥 Headbutt! ${capitalize(herd(e.owner))} goat ${e.goat + 1} was knocked down to ${place(e.to)}.`,
  rockslide: (e) => `🪨 ${actor(e.player)} played Rockslide. ${capitalize(herd(e.owner))} goat ${e.goat + 1} tumbled from ${place(e.from)} to ${place(e.to)}.`,
  summit: (e) => `🚩 ${capitalize(herd(e.player))} goat ${e.goat + 1} reached the summit!`,
  discard: (e) => `${actor(e.player)} discarded ${CARD_TYPES[e.card].name}.`,
  reshuffle: () => 'The discard pile was shuffled into a fresh deck.',
  win: () => null,
};

const OUTCOME = {
  climb: (e) => `Goat ${e.goat + 1} climbs to ${place(e.to)}.`,
  leap: (e) => `Goat ${e.goat + 1} leaps to ${place(e.to)}.`,
  headbutt: (e) => `💥 Headbutts rival goat ${e.goat + 1} down to ${place(e.to)}.`,
  rockslide: (e) => `🪨 Rival goat ${e.goat + 1} tumbles to ${place(e.to)}.`,
  summit: () => '🚩 Summit!',
  win: () => '🏆 That wins the game!',
};

function later(fn, ms) {
  const t = setTimeout(() => {
    timers.delete(t);
    fn();
  }, ms);
  timers.add(t);
}

function cancelTimers() {
  for (const t of timers) clearTimeout(t);
  timers.clear();
}

function loadPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY));
    return {
      level: Object.hasOwn(AI_LEVELS, raw?.level) ? raw.level : 'normal',
      sound: typeof raw?.sound === 'boolean' ? raw.sound : true,
    };
  } catch {
    return { level: 'normal', sound: true };
  }
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {}
}

function save() {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify({ state, log }));
  } catch {}
}

function isCard(c) {
  return c && Number.isInteger(c.id) && Object.hasOwn(CARD_TYPES, c.type);
}

function parseSave(raw) {
  const data = JSON.parse(raw);
  const s = data?.state;
  const valid =
    s && Array.isArray(s.players) && s.players.length === 2 &&
    s.players.every((p) => Array.isArray(p.goats) && p.goats.length === GOATS_PER_PLAYER &&
      p.goats.every((g) => Number.isInteger(g) && g >= MEADOW && g <= SUMMIT) &&
      Array.isArray(p.hand) && p.hand.every(isCard)) &&
    Array.isArray(s.deck) && s.deck.every(isCard) && Array.isArray(s.discard) && s.discard.every(isCard) &&
    (s.turn === HUMAN || s.turn === RIVAL) && (s.winner === null || s.winner === HUMAN || s.winner === RIVAL) &&
    Number.isInteger(s.rng) && Number.isInteger(s.turnCount) && Array.isArray(data.log);
  if (!valid || !isConsistentState(s)) return null;
  return { state: { ...s, events: [] }, log: data.log.filter((l) => typeof l?.text === 'string').slice(0, LOG_LIMIT) };
}

function loadGame() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    return raw ? parseSave(raw) : null;
  } catch {
    return null;
  }
}

function cardElement(type, tag = 'button') {
  const info = CARD_TYPES[type];
  const face = CARD_FACE[info.kind](info);
  const el = make(tag, `card ${info.kind}`);
  el.append(make('span', 'big', face.big), make('span', 'name', info.name), make('span', 'desc', face.desc));
  return el;
}

function selectedActions() {
  if (selectedCardId === null || !myTurn()) return [];
  return legalActions(state).filter((a) => a.type === 'play' && a.cardId === selectedCardId);
}

function renderMountain() {
  const targets = selectedActions();
  els.ledges.replaceChildren();
  for (let pos = SUMMIT; pos >= MEADOW; pos--) {
    const kind = pos === SUMMIT ? 'summit' : pos === MEADOW ? 'meadow' : OUTCROPS.has(pos) ? 'outcrop' : 'narrow';
    const ledge = make('div', `ledge ${kind}`);
    ledge.dataset.pos = pos;
    ledge.style.setProperty('--pos', pos);
    ledge.append(make('span', 'ledge-label', pos === SUMMIT ? 'Summit' : pos === MEADOW ? 'Meadow' : pos));
    if (pos === SUMMIT || kind === 'outcrop') {
      const tag = make('span', 'ledge-tag', pos === SUMMIT ? '🚩' : '🌿');
      tag.setAttribute('aria-hidden', 'true');
      ledge.append(tag);
    }
    state.players.forEach((player, owner) => {
      player.goats.forEach((goatPos, goat) => {
        if (goatPos !== pos) return;
        ledge.append(renderGoat(owner, goat, pos, targets.find((a) => a.owner === owner && a.goat === goat)));
      });
    });
    els.ledges.append(ledge);
  }
}

function goatFace(el, owner, label) {
  const face = make('span', 'face', '🐐');
  face.setAttribute('aria-hidden', 'true');
  el.append(face);
  if (label != null) {
    const tag = make('span', 'tag', label);
    tag.setAttribute('aria-hidden', 'true');
    el.append(tag);
  }
  el.classList.add(owner === HUMAN ? 'you' : 'rival');
  return el;
}

function renderGoat(owner, goat, pos, action) {
  const el = make(action ? 'button' : 'span', `goat${action ? ' target' : ''}`);
  el.dataset.key = `${owner}-${goat}`;
  el.dataset.focus = `goat-${owner}-${goat}`;
  const label = `${capitalize(herd(owner))} goat ${goat + 1} on ${place(pos)}`;
  if (action) {
    el.type = 'button';
    el.setAttribute('aria-label', `${label}. Play ${CARD_TYPES[cardIn(HUMAN, action.cardId).type].name} on it.`);
    el.addEventListener('click', () => {
      if (!myTurn()) return;
      if (lastPointer === 'touch' && !isPending(action)) showPreview(action);
      else playAction(action);
    });
    el.addEventListener('mouseenter', () => lastPointer === 'mouse' && showPreview(action));
    el.addEventListener('mouseleave', () => lastPointer === 'mouse' && clearPreview());
    el.addEventListener('focus', () => lastPointer === 'keyboard' && showPreview(action));
    el.addEventListener('blur', () => lastPointer === 'keyboard' && clearPreview());
  } else {
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', label);
  }
  return goatFace(el, owner, goat + 1);
}

const isPending = (a) => pending && pending.cardId === a.cardId && pending.owner === a.owner && pending.goat === a.goat;

function clearPreviewMarks() {
  for (const el of els.ledges.querySelectorAll('.preview, .previewed, .will-hit')) el.classList.remove('preview', 'previewed', 'will-hit');
  for (const el of els.ledges.querySelectorAll('.ghost-goat')) el.remove();
}

function showPreview(action) {
  clearPreviewMarks();
  pending = action;
  const next = applyAction(state, action);
  const dest = next.players[action.owner].goats[action.goat];
  goatEl(action.owner, action.goat)?.classList.add('previewed');
  const ledge = ledgeEl(dest);
  ledge.classList.add('preview');
  const ghost = goatFace(make('span', 'ghost-goat'), action.owner, null);
  ghost.setAttribute('aria-hidden', 'true');
  ledge.append(ghost);
  for (const e of next.events) if (e.type === 'headbutt') goatEl(e.owner, e.goat)?.classList.add('will-hit');
  const outcome = next.events.map((e) => OUTCOME[e.type]?.(e)).filter(Boolean).join(' ');
  const confirm = { touch: 'Tap again or press Play.', keyboard: 'Press Enter to play.', mouse: 'Click to play.' }[lastPointer];
  els.hint.replaceChildren(make('b', '', outcome), ` ${confirm}`);
  els.play.hidden = lastPointer !== 'touch';
}

function clearPreview() {
  pending = null;
  clearPreviewMarks();
  renderHint();
  els.play.hidden = true;
}

function renderHint() {
  if (state.winner !== null) return els.hint.replaceChildren('Game over. Start a new climb when you are ready.');
  if (state.turn === RIVAL) return els.hint.replaceChildren('The rival is choosing a move…');
  if (busy) return els.hint.replaceChildren('');
  if (selectedCardId === null) return els.hint.replaceChildren('Pick a card from your hand.');
  const info = CARD_TYPES[cardIn(HUMAN, selectedCardId).type];
  if (selectedActions().length === 0) {
    return els.hint.replaceChildren(make('b', '', info.name), ` can't be used right now. Discard it, or pick another card.`);
  }
  els.hint.replaceChildren(make('b', '', info.name), `: ${CARD_FACE[info.kind](info).how}`);
}

function renderHand(prevHand) {
  els.hand.replaceChildren(
    ...state.players[HUMAN].hand.map((card) => {
      const el = cardElement(card.type);
      const info = CARD_TYPES[card.type];
      el.type = 'button';
      el.dataset.focus = `card-${card.id}`;
      el.classList.toggle('selected', card.id === selectedCardId);
      el.classList.toggle('dealt', Boolean(prevHand && !prevHand.has(card.id)) && !reducedMotion());
      el.disabled = !myTurn();
      el.setAttribute('aria-pressed', String(card.id === selectedCardId));
      el.setAttribute('aria-label', `${info.name}. ${CARD_FACE[info.kind](info).desc}`);
      el.addEventListener('click', () => {
        if (!myTurn()) return;
        sfx.select();
        selectedCardId = selectedCardId === card.id ? null : card.id;
        pending = null;
        render();
      });
      return el;
    }),
  );
  els.discard.disabled = !myTurn() || selectedCardId === null;
  els.play.hidden = true;
  renderHint();
}

function renderStatus() {
  const onSummit = (p) => state.players[p].goats.filter((g) => g === SUMMIT).length;
  const [dotClass, text] =
    state.winner === HUMAN ? ['done', 'You won!'] :
    state.winner === RIVAL ? ['rival', 'The rival won'] :
    state.turn === HUMAN ? ['', 'Your turn'] : ['rival', "Rival's turn"];
  els.status.replaceChildren(make('span', `turn-dot ${dotClass}`), text);
  const level = AI_LEVELS[prefs.level].label;
  els.chip.textContent = `${level} rival`;
  els.chip.setAttribute('aria-label', `Rival difficulty: ${level}. Open options to change it.`);
  const stat = (label, value) => {
    const s = make('span');
    s.append(`${label} `, make('b', '', value));
    return s;
  };
  const backs = make('span', 'rival-hand');
  backs.setAttribute('aria-label', `Rival holds ${state.players[RIVAL].hand.length} cards`);
  backs.append('Rival hand ', ...state.players[RIVAL].hand.map(() => make('span', 'card-back')));
  const top = state.discard.at(-1);
  els.scores.replaceChildren(
    stat('🚩 You', `${onSummit(HUMAN)}/${GOATS_PER_PLAYER}`),
    stat('Rival', `${onSummit(RIVAL)}/${GOATS_PER_PLAYER}`),
    stat('Deck', state.deck.length),
    stat('Discard', top ? CARD_TYPES[top.type].name : 'none'),
    backs,
  );
}

function renderLog() {
  if (renderedLog === log) return;
  renderedLog = log;
  els.log.replaceChildren(...log.map((entry) => make('li', entry.who, entry.text)));
}

function goatRects() {
  const rects = new Map();
  for (const el of els.ledges.querySelectorAll('.goat')) rects.set(el.dataset.key, el.getBoundingClientRect());
  return rects;
}

function render({ before = goatRects(), events = [], prevHand = null } = {}) {
  const focusKey = document.activeElement?.dataset?.focus;
  renderMountain();
  renderHand(prevHand);
  renderStatus();
  renderLog();
  animateMoves(before, events);
  restoreFocus(focusKey);
}

function restoreFocus(focusKey) {
  if (document.querySelector('dialog[open]')) return;
  const active = document.activeElement;
  const lost = !active || active === document.body || active === els.status;
  if (!focusKey && !lost) return;
  const same = focusKey && document.querySelector(`[data-focus="${focusKey}"]:not(:disabled)`);
  const next = same || document.querySelector('#hand .card:not(:disabled)') || els.status;
  if (next !== active) next.focus({ preventScroll: true });
}

function keyedEvents(events, types) {
  return new Map(events.filter((e) => types.includes(e.type)).map((e) => [`${e.owner}-${e.goat}`, e]));
}

function animateMoves(before, events) {
  if (reducedMotion()) return;
  const movers = keyedEvents(events, ['climb', 'leap']);
  const knocked = keyedEvents(events, ['headbutt', 'rockslide']);
  for (const el of els.ledges.querySelectorAll('.goat')) {
    const prev = before.get(el.dataset.key);
    if (!prev) continue;
    const now = el.getBoundingClientRect();
    const dx = prev.left - now.left;
    const dy = prev.top - now.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    const from = `translate(${dx}px, ${dy}px)`;
    let anim;
    if (movers.has(el.dataset.key)) {
      const lift = 26 + Math.abs(dy) * 0.12;
      anim = el.animate(
        [{ transform: from }, { transform: `translate(${dx / 2}px, ${dy / 2 - lift}px) scale(1.18)`, offset: 0.5 }, { transform: 'none' }],
        { duration: TIMING.hop, easing: 'cubic-bezier(.3,.7,.4,1)' },
      );
    } else if (knocked.has(el.dataset.key)) {
      const delay = knocked.get(el.dataset.key).type === 'headbutt' ? TIMING.knockDelay : TIMING.rockDelay;
      anim = el.animate(
        [
          { transform: from },
          { transform: `translate(${dx}px, ${dy - 8}px) rotate(-18deg)`, offset: 0.15 },
          { transform: `translate(${dx * 0.4}px, ${dy * 0.4}px) rotate(220deg) scale(.9)`, offset: 0.65 },
          { transform: 'rotate(360deg)' },
        ],
        { duration: TIMING.knock, delay, easing: 'ease-in', fill: 'backwards' },
      );
    } else {
      anim = el.animate([{ transform: from }, { transform: 'none' }], { duration: 420, easing: 'ease-out' });
    }
    el.style.zIndex = '30';
    anim.onfinish = anim.oncancel = () => el.style.removeProperty('z-index');
  }
}

function fxPoint(rect) {
  const m = els.mountain.getBoundingClientRect();
  return { x: rect.left + rect.width / 2 - m.left, y: rect.top + rect.height / 2 - m.top };
}

function spawn(char, { x, y }, keyframes, options, size = 28) {
  const el = make('span', '', char);
  Object.assign(el.style, { left: `${x}px`, top: `${y}px`, fontSize: `${size}px`, opacity: '0' });
  els.fx.append(el);
  const anim = el.animate(keyframes, { fill: 'both', ...options });
  anim.onfinish = anim.oncancel = () => el.remove();
}

const centered = (t) => `translate(-50%, -50%) ${t}`;

function burst(char, at, delay = 0, size = 30) {
  spawn(char, at, [
    { transform: centered('scale(.3)'), opacity: 1 },
    { transform: centered('scale(1.25)'), opacity: 1, offset: 0.35 },
    { transform: centered('scale(1.7)'), opacity: 0 },
  ], { duration: 700, delay, easing: 'ease-out' }, size);
}

function confetti(at, count, delay = 0) {
  const pieces = ['🎉', '✨', '🎊', '⭐'];
  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 * i) / count + Math.random() * 0.4;
    const dist = 50 + Math.random() * 70;
    spawn(pieces[i % pieces.length], at, [
      { transform: centered('scale(.4)'), opacity: 1 },
      { transform: centered(`translate(${Math.cos(angle) * dist}px, ${Math.sin(angle) * dist - 30}px) rotate(${Math.random() * 360}deg) scale(1)`), opacity: 0 },
    ], { duration: 900 + Math.random() * 300, delay, easing: 'cubic-bezier(.2,.8,.3,1)' }, 18);
  }
}

function playEffects(before, events) {
  const motion = !reducedMotion();
  for (const e of events) {
    const key = `${e.owner}-${e.goat}`;
    if (e.type === 'climb' || e.type === 'leap') {
      sfx.hop();
      const from = before.get(key);
      if (motion && from) {
        spawn('💨', fxPoint(from), [
          { transform: centered('scale(.6)'), opacity: 0.9 },
          { transform: centered('translateX(-14px) scale(1.3)'), opacity: 0 },
        ], { duration: 500, easing: 'ease-out' }, 20);
      }
    } else if (e.type === 'headbutt') {
      later(() => sfx.thud(), TIMING.knockDelay);
      const impact = goatEl(e.player, events.find((m) => m.type === 'climb' || m.type === 'leap').goat);
      if (motion && impact) burst('💥', fxPoint(impact.getBoundingClientRect()), TIMING.knockDelay - 60, 34);
    } else if (e.type === 'rockslide') {
      sfx.rumble();
      const target = before.get(key);
      if (motion && target) {
        const at = fxPoint(target);
        [0, 90, 180].forEach((delay, i) => spawn('🪨', { x: at.x + (i - 1) * 14, y: at.y }, [
          { transform: centered(`translateY(-70px) rotate(0deg)`), opacity: 1 },
          { transform: centered(`translateY(0) rotate(${120 + i * 40}deg)`), opacity: 1, offset: 0.8 },
          { transform: centered(`translateY(6px) rotate(${150 + i * 40}deg)`), opacity: 0 },
        ], { duration: 460, delay, easing: 'ease-in' }, 20));
        burst('💥', at, TIMING.rockDelay - 40, 26);
      }
    } else if (e.type === 'summit') {
      later(() => sfx.summit(), TIMING.hop - 120);
      const el = goatEl(e.player, e.goat);
      if (motion && el) confetti(fxPoint(el.getBoundingClientRect()), 8, TIMING.hop - 120);
    } else if (e.type === 'discard') {
      sfx.discard();
    }
  }
}

function record(events) {
  const lines = events
    .map((e) => ({ who: e.player === HUMAN ? 'you' : e.player === RIVAL ? 'rival' : '', text: DESCRIBE[e.type](e) }))
    .filter((l) => l.text);
  log = [...lines.reverse(), ...log].slice(0, LOG_LIMIT);
  els.announce.textContent = lines.map((l) => l.text).reverse().join(' ');
}

function advance(action) {
  const before = goatRects();
  const prevHand = new Set(state.players[HUMAN].hand.map((c) => c.id));
  state = applyAction(state, action);
  record(state.events);
  selectedCardId = null;
  pending = null;
  save();
  if (state.winner !== null || state.turn === RIVAL) busy = true;
  render({ before, events: state.events, prevHand: state.turn === RIVAL || state.winner !== null ? prevHand : null });
  playEffects(before, state.events);
  if (state.winner !== null) {
    later(() => {
      busy = false;
      render();
      showEnd();
    }, TIMING.endDelay);
  } else if (state.turn === RIVAL) {
    rivalTurn();
  }
}

function flyCard(cardEl, toRect) {
  if (!cardEl || reducedMotion()) return Promise.resolve();
  const from = cardEl.getBoundingClientRect();
  const clone = cardEl.cloneNode(true);
  clone.classList.remove('selected', 'dealt');
  clone.classList.add('fly');
  Object.assign(clone.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` });
  document.body.append(clone);
  cardEl.style.visibility = 'hidden';
  const dx = toRect.left + toRect.width / 2 - (from.left + from.width / 2);
  const dy = toRect.top + toRect.height / 2 - (from.top + from.height / 2);
  const anim = clone.animate(
    [{ transform: 'none', opacity: 1 }, { transform: `translate(${dx}px, ${dy}px) scale(.3) rotate(10deg)`, opacity: 0.2 }],
    { duration: TIMING.fly, easing: 'cubic-bezier(.4,0,.6,1)' },
  );
  return anim.finished.catch(() => {}).then(() => clone.remove());
}

function playAction(action) {
  if (!myTurn()) return;
  const cardEl = els.hand.querySelector(`[data-focus="card-${action.cardId}"]`);
  const target = action.type === 'play' ? goatEl(action.owner, action.goat) : els.discard;
  busy = true;
  clearPreviewMarks();
  for (const el of els.hand.querySelectorAll('.card')) el.disabled = true;
  els.discard.disabled = true;
  els.play.hidden = true;
  sfx.card();
  flyCard(cardEl, target.getBoundingClientRect()).then(() => {
    busy = false;
    advance(action);
  });
}

function rivalTurn() {
  busy = true;
  later(() => {
    const action = chooseAiAction(state, prefs.level);
    showReveal(action);
    later(() => {
      hideReveal();
      busy = false;
      advance(action);
    }, TIMING.rivalReveal);
  }, TIMING.rivalThink);
}

function showReveal(action) {
  hideReveal(true);
  const type = cardIn(RIVAL, action.cardId).type;
  const box = make('div', 'reveal');
  box.setAttribute('aria-hidden', 'true');
  const text = make('div', 'reveal-text', action.type === 'discard' ? 'Rival discards' : 'Rival plays');
  text.append(make('b', '', CARD_TYPES[type].name));
  box.append(cardElement(type, 'div'), text);
  els.mountain.append(box);
  if (!reducedMotion()) {
    box.animate(
      [{ opacity: 0, transform: 'translateX(-50%) translateY(-14px) rotateX(70deg) scale(.9)' }, { opacity: 1, transform: 'translateX(-50%)' }],
      { duration: 300, easing: 'cubic-bezier(.2,.8,.2,1)' },
    );
  }
  if (action.type === 'play') goatEl(action.owner, action.goat)?.classList.add('rival-target');
  sfx.card();
}

function hideReveal(instant = false) {
  for (const box of els.mountain.querySelectorAll('.reveal')) {
    if (instant || reducedMotion()) {
      box.remove();
      continue;
    }
    const anim = box.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateX(-50%) translateY(-8px)' }], { duration: 220, fill: 'forwards' });
    anim.onfinish = () => box.remove();
  }
}

function showEnd() {
  const won = state.winner === HUMAN;
  (won ? sfx.win : sfx.lose)();
  const harder = { easy: 'Normal', normal: 'Hard' }[prefs.level];
  const easier = { hard: 'Normal', normal: 'Easy' }[prefs.level];
  $('end-emoji').textContent = won ? '🐐🚩' : '🏔️';
  $('end-title').textContent = won ? 'King of the crag!' : 'Outclimbed this time.';
  $('end-text').textContent = won
    ? `All three of your goats stand on the summit after ${Math.ceil(state.turnCount / 2)} turns.${harder ? ` Ready for a ${harder} rival? Change it in Options.` : ''}`
    : `The ${AI_LEVELS[prefs.level].label} rival reached the summit first.${easier ? ` An ${easier} rival is a gentler climb, in Options.` : ' Rematch?'}`;
  if (won && !reducedMotion()) confetti(fxPoint(ledgeEl(SUMMIT).getBoundingClientRect()), 16);
  els.end.returnValue = '';
  if (!els.end.open) els.end.showModal();
}

function startNewGame() {
  cancelTimers();
  hideReveal(true);
  els.fx.replaceChildren();
  busy = false;
  state = newGame();
  log = [{ who: '', text: 'A new climb begins. Your herd moves first.' }];
  selectedCardId = null;
  pending = null;
  save();
  render();
}

function requestNewGame() {
  if (state.winner === null && state.turnCount > 0) {
    els.confirm.returnValue = '';
    els.confirm.showModal();
  } else {
    startNewGame();
  }
}

function buildOptions() {
  const set = $('level-options');
  for (const [key, level] of Object.entries(AI_LEVELS)) {
    const label = make('label', 'choice');
    const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'level', value: key });
    input.addEventListener('change', () => {
      prefs.level = key;
      savePrefs();
      renderStatus();
    });
    label.append(input, make('span', '', level.label), make('small', '', level.blurb));
    set.append(label);
  }
  $('sound-toggle').addEventListener('change', (e) => {
    prefs.sound = e.target.checked;
    setSoundEnabled(prefs.sound);
    savePrefs();
    sfx.select();
  });
}

function openOptions() {
  for (const input of els.options.querySelectorAll('input[name="level"]')) input.checked = input.value === prefs.level;
  $('sound-toggle').checked = prefs.sound;
  els.options.showModal();
}

document.addEventListener('pointerdown', (e) => {
  lastPointer = e.pointerType === 'touch' ? 'touch' : 'mouse';
}, true);
document.addEventListener('keydown', (e) => {
  if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
  lastPointer = 'keyboard';
  if (e.key === 'Escape' && !document.querySelector('dialog[open]') && selectedCardId !== null && myTurn()) {
    selectedCardId = null;
    pending = null;
    render();
  }
}, true);

els.discard.addEventListener('click', () => {
  if (selectedCardId !== null && myTurn()) playAction({ type: 'discard', cardId: selectedCardId });
});
els.play.addEventListener('click', () => {
  if (pending && myTurn()) playAction(pending);
});
$('new-btn').addEventListener('click', requestNewGame);
$('rules-btn').addEventListener('click', () => els.rules.showModal());
$('options-btn').addEventListener('click', openOptions);
els.chip.addEventListener('click', openOptions);
els.confirm.addEventListener('close', () => {
  if (els.confirm.returnValue === 'new') startNewGame();
});
els.end.addEventListener('close', () => {
  if (els.end.returnValue === 'again') startNewGame();
});

buildOptions();
setSoundEnabled(prefs.sound);
const saved = loadGame();
if (saved) {
  ({ state, log } = saved);
  render();
  if (state.winner !== null) showEnd();
  else if (state.turn === RIVAL) {
    busy = true;
    render();
    rivalTurn();
  }
} else {
  startNewGame();
  els.rules.showModal();
}
