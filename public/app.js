import {
  newGame, legalActions, applyAction, chooseAiAction, isConsistentState, CARD_TYPES,
  OUTCROPS, MEADOW, SUMMIT, HUMAN, RIVAL, GOATS_PER_PLAYER,
} from './game.js';

const SAVE_KEY = 'cliffhoof:v1';
const RIVAL_DELAY_MS = 850;
const LOG_LIMIT = 40;

const $ = (id) => document.getElementById(id);
const els = {
  mountain: $('mountain'), hand: $('hand'), hint: $('hint'), discard: $('discard-btn'), announce: $('announce'),
  status: $('status'), scores: $('scores'), log: $('log'), rules: $('rules'), end: $('end'),
};

const CARD_FACE = {
  climb: (info) => ({ big: String(info.n), desc: `Move a goat up ${info.n}.` }),
  leap: () => ({ big: '⇈', desc: 'Jump above the highest goat.' }),
  rockslide: () => ({ big: '🪨', desc: 'Knock a rival goat down 3.' }),
};

let state;
let log = [];
let selectedCardId = null;
let rivalTimer = null;
let hitKeys = new Set();

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const place = (pos) => (pos === MEADOW ? 'the meadow' : pos === SUMMIT ? 'the summit' : `ledge ${pos}`);
const herd = (owner) => (owner === HUMAN ? 'your' : "the rival's");
const capitalize = (s) => s[0].toUpperCase() + s.slice(1);
const actor = (p) => (p === HUMAN ? 'You' : 'Rival');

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

function load() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    return raw ? parseSave(raw) : null;
  } catch {
    return null;
  }
}

function goatRects() {
  const rects = new Map();
  for (const el of els.mountain.querySelectorAll('.goat')) rects.set(el.dataset.key, el.getBoundingClientRect());
  return rects;
}

function animateMoves(before) {
  if (reducedMotion()) return;
  for (const el of els.mountain.querySelectorAll('.goat')) {
    const prev = before.get(el.dataset.key);
    if (!prev) continue;
    const now = el.getBoundingClientRect();
    const dx = prev.left - now.left;
    const dy = prev.top - now.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], {
      duration: 480, easing: 'cubic-bezier(.2,.8,.2,1)',
    });
  }
}

function selectedActions() {
  if (selectedCardId === null || state.turn !== HUMAN || state.winner !== null) return [];
  return legalActions(state).filter((a) => a.type === 'play' && a.cardId === selectedCardId);
}

function renderMountain() {
  const targets = selectedActions();
  els.mountain.replaceChildren();
  for (let pos = SUMMIT; pos >= MEADOW; pos--) {
    const ledge = document.createElement('div');
    const kind = pos === SUMMIT ? 'summit' : pos === MEADOW ? 'meadow' : OUTCROPS.has(pos) ? 'outcrop' : 'narrow';
    ledge.className = `ledge ${kind}`;
    ledge.dataset.pos = pos;
    ledge.style.setProperty('--pos', pos);
    const label = document.createElement('span');
    label.className = 'ledge-label';
    label.textContent = pos === SUMMIT ? 'Summit' : pos === MEADOW ? 'Meadow' : pos;
    ledge.append(label);
    if (pos === SUMMIT || kind === 'outcrop') {
      const tag = document.createElement('span');
      tag.className = 'ledge-tag';
      tag.textContent = pos === SUMMIT ? '🚩' : '🌿';
      tag.setAttribute('aria-hidden', 'true');
      ledge.append(tag);
    }
    state.players.forEach((player, owner) => {
      player.goats.forEach((goatPos, goat) => {
        if (goatPos !== pos) return;
        const action = targets.find((a) => a.owner === owner && a.goat === goat);
        ledge.append(renderGoat(owner, goat, pos, action, hitKeys.has(`${owner}-${goat}`)));
      });
    });
    els.mountain.append(ledge);
  }
}

function renderGoat(owner, goat, pos, action, hit) {
  const el = document.createElement(action ? 'button' : 'span');
  el.className = `goat ${owner === HUMAN ? 'you' : 'rival'}${action ? ' target' : ''}${hit ? ' hit' : ''}`;
  el.dataset.key = `${owner}-${goat}`;
  el.dataset.focus = `goat-${owner}-${goat}`;
  const label = `${capitalize(herd(owner))} goat ${goat + 1} on ${place(pos)}`;
  if (action) {
    el.type = 'button';
    el.setAttribute('aria-label', `${label}. Play ${CARD_TYPES[cardType(action.cardId)].name} on it.`);
    el.addEventListener('click', () => humanPlay(action));
    const show = () => previewLedge(action);
    el.addEventListener('mouseenter', show);
    el.addEventListener('focus', show);
    el.addEventListener('mouseleave', clearPreview);
    el.addEventListener('blur', clearPreview);
  } else {
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', label);
  }
  const face = document.createElement('span');
  face.className = 'face';
  face.textContent = '🐐';
  face.setAttribute('aria-hidden', 'true');
  const tag = document.createElement('span');
  tag.className = 'tag';
  tag.textContent = goat + 1;
  tag.setAttribute('aria-hidden', 'true');
  el.append(face, tag);
  return el;
}

function cardType(cardId) {
  return state.players[HUMAN].hand.find((c) => c.id === cardId).type;
}

function previewLedge(action) {
  clearPreview();
  const next = applyAction(state, action);
  const dest = next.players[action.owner].goats[action.goat];
  els.mountain.querySelector(`.ledge[data-pos="${dest}"]`)?.classList.add('preview');
}

function clearPreview() {
  for (const el of els.mountain.querySelectorAll('.ledge.preview')) el.classList.remove('preview');
}

function renderHand() {
  const myTurn = state.turn === HUMAN && state.winner === null;
  els.hand.replaceChildren(
    ...state.players[HUMAN].hand.map((card) => {
      const info = CARD_TYPES[card.type];
      const face = CARD_FACE[info.kind](info);
      const el = document.createElement('button');
      el.type = 'button';
      el.className = `card ${info.kind}${card.id === selectedCardId ? ' selected' : ''}`;
      el.dataset.focus = `card-${card.id}`;
      el.disabled = !myTurn;
      el.setAttribute('aria-pressed', String(card.id === selectedCardId));
      el.setAttribute('aria-label', `${info.name}. ${face.desc}`);
      const big = document.createElement('span');
      big.className = 'big';
      big.textContent = face.big;
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = info.name;
      const desc = document.createElement('span');
      desc.className = 'desc';
      desc.textContent = face.desc;
      el.append(big, name, desc);
      el.addEventListener('click', () => {
        selectedCardId = selectedCardId === card.id ? null : card.id;
        render();
      });
      return el;
    }),
  );
  els.discard.disabled = !myTurn || selectedCardId === null;
  if (!myTurn) els.hint.textContent = '';
  else if (selectedCardId === null) els.hint.textContent = 'Pick a card to play.';
  else if (selectedActions().length === 0) els.hint.textContent = 'No goat can use this card. Discard it or pick another.';
  else if (CARD_TYPES[cardType(selectedCardId)].kind === 'rockslide') els.hint.textContent = 'Tap a glowing rival goat.';
  else els.hint.textContent = 'Tap a glowing goat to move it.';
}

function renderStatus() {
  const onSummit = (p) => state.players[p].goats.filter((g) => g === SUMMIT).length;
  let main;
  let sub = '';
  if (state.winner === HUMAN) main = 'Your herd took the summit. You win!';
  else if (state.winner === RIVAL) main = 'The rival herd took the summit.';
  else if (state.turn === HUMAN) {
    main = 'Your turn';
    sub = 'Play a card, or select one and discard it.';
  } else {
    main = 'Rival is picking a route…';
  }
  els.status.replaceChildren(main, Object.assign(document.createElement('small'), { textContent: sub }));
  const backs = document.createElement('span');
  backs.className = 'rival-hand';
  backs.setAttribute('aria-label', `Rival holds ${state.players[RIVAL].hand.length} cards`);
  backs.append('Rival hand ', ...state.players[RIVAL].hand.map(() => Object.assign(document.createElement('span'), { className: 'card-back' })));
  const stat = (label, value) => {
    const s = document.createElement('span');
    s.append(`${label} `, Object.assign(document.createElement('b'), { textContent: value }));
    return s;
  };
  els.scores.replaceChildren(
    stat('🚩 You', `${onSummit(HUMAN)}/${GOATS_PER_PLAYER}`),
    stat('Rival', `${onSummit(RIVAL)}/${GOATS_PER_PLAYER}`),
    stat('Deck', state.deck.length),
    backs,
  );
}

function renderLog() {
  els.log.replaceChildren(
    ...log.map((entry) => Object.assign(document.createElement('li'), { className: entry.who, textContent: entry.text })),
  );
}

function render() {
  const before = goatRects();
  const focusKey = document.activeElement?.dataset?.focus;
  renderMountain();
  renderHand();
  renderStatus();
  renderLog();
  animateMoves(before);
  restoreFocus(focusKey);
}

function restoreFocus(focusKey) {
  const active = document.activeElement;
  const lost = !active || active === document.body || active === els.status;
  if (!focusKey && !lost) return;
  const same = focusKey && document.querySelector(`[data-focus="${focusKey}"]:not(:disabled)`);
  const next = same || document.querySelector('.card:not(:disabled)') || els.status;
  if (next !== active) next.focus({ preventScroll: true });
}

function record(events) {
  const lines = events
    .map((e) => ({ who: e.player === HUMAN ? 'you' : e.player === RIVAL ? 'rival' : '', text: DESCRIBE[e.type](e) }))
    .filter((l) => l.text);
  log = [...lines.reverse(), ...log].slice(0, LOG_LIMIT);
  els.announce.textContent = lines.map((l) => l.text).reverse().join(' ');
}

function advance(action) {
  state = applyAction(state, action);
  record(state.events);
  selectedCardId = null;
  save();
  hitKeys = new Set(state.events.filter((e) => e.type === 'headbutt' || e.type === 'rockslide').map((e) => `${e.owner}-${e.goat}`));
  render();
  hitKeys = new Set();
  if (state.winner !== null) showEnd();
  else if (state.turn === RIVAL) scheduleRival();
}

function humanPlay(action) {
  if (state.turn !== HUMAN || state.winner !== null) return;
  advance(action);
}

function scheduleRival() {
  clearTimeout(rivalTimer);
  rivalTimer = setTimeout(() => {
    rivalTimer = null;
    if (state.turn === RIVAL && state.winner === null) advance(chooseAiAction(state));
  }, RIVAL_DELAY_MS);
}

function showEnd() {
  const won = state.winner === HUMAN;
  $('end-emoji').textContent = won ? '🐐🚩' : '🏔️';
  $('end-title').textContent = won ? 'King of the crag!' : 'Outclimbed this time.';
  $('end-text').textContent = won
    ? `All three of your goats stand on the summit after ${Math.ceil(state.turnCount / 2)} turns.`
    : 'The rival herd reached the summit first. The mountain will still be here for a rematch.';
  els.end.returnValue = '';
  if (!els.end.open) els.end.showModal();
}

function startNewGame() {
  clearTimeout(rivalTimer);
  rivalTimer = null;
  state = newGame();
  log = [{ who: '', text: 'A new climb begins. Your herd moves first.' }];
  selectedCardId = null;
  save();
  render();
}

els.discard.addEventListener('click', () => {
  if (selectedCardId !== null && state.turn === HUMAN && state.winner === null) {
    advance({ type: 'discard', cardId: selectedCardId });
  }
});
$('new-btn').addEventListener('click', startNewGame);
$('rules-btn').addEventListener('click', () => els.rules.showModal());
els.end.addEventListener('close', () => {
  if (els.end.returnValue === 'again') startNewGame();
});

const saved = load();
if (saved) {
  ({ state, log } = saved);
  render();
  if (state.winner !== null) showEnd();
  else if (state.turn === RIVAL) scheduleRival();
} else {
  startNewGame();
  els.rules.showModal();
}
