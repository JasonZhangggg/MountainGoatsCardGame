export const MOUNTAINS = [
  { n: 5, height: 4, tokens: 12 },
  { n: 6, height: 4, tokens: 11 },
  { n: 7, height: 3, tokens: 10 },
  { n: 8, height: 3, tokens: 9 },
  { n: 9, height: 2, tokens: 8 },
  { n: 10, height: 2, tokens: 7 },
];
export const BONUSES = [15, 12, 9, 6];
export const DICE = 4;
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 4;
export const TOKENS_REMOVED = { 2: 2, 3: 1, 4: 0 };
export const MOUNTAINS_EMPTY_TO_END = 3;

const mountainIndex = (sum) => MOUNTAINS.findIndex((m) => m.n === sum);

export class IllegalAction extends Error {}

function nextRandom(seed) {
  const t = (seed + 0x6d2b79f5) >>> 0;
  let r = Math.imul(t ^ (t >>> 15), t | 1);
  r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
  return [((r ^ (r >>> 14)) >>> 0) / 4294967296, t];
}

function rollDice(rng) {
  const dice = [];
  for (let i = 0; i < DICE; i++) {
    let r;
    [r, rng] = nextRandom(rng);
    dice.push(1 + Math.floor(r * 6));
  }
  return [dice, rng];
}

export function createGame(players, seed = Math.floor(Math.random() * 2 ** 32)) {
  if (players.length < MIN_PLAYERS || players.length > MAX_PLAYERS) throw new IllegalAction('A game needs 2 to 4 players.');
  const removed = TOKENS_REMOVED[players.length];
  return {
    supply: MOUNTAINS.map((m) => m.tokens - removed),
    bonuses: [...BONUSES],
    players: players.map(({ name, color }) => ({
      name, color, pos: MOUNTAINS.map(() => 0), tokens: MOUNTAINS.map(() => 0), bonuses: [],
    })),
    turn: 0, phase: 'roll', dice: [], endTriggered: false, winners: null, turnCount: 0,
    rng: seed >>> 0, events: [],
  };
}

export const score = (p) => p.tokens.reduce((sum, count, i) => sum + count * MOUNTAINS[i].n, 0) + p.bonuses.reduce((a, b) => a + b, 0);
export const topsHeld = (p) => p.pos.filter((pos, i) => pos === MOUNTAINS[i].height).length;
export const kingOf = (state, m) => state.players.findIndex((p) => p.pos[m] === MOUNTAINS[m].height);

const isEndTriggered = (s) => s.bonuses.length === 0 || s.supply.filter((c) => c === 0).length >= MOUNTAINS_EMPTY_TO_END;

function takeToken(s, seat, m, events) {
  if (s.supply[m] === 0) {
    events.push({ type: 'empty', player: seat, mountain: m });
    return;
  }
  const p = s.players[seat];
  s.supply[m]--;
  p.tokens[m]++;
  events.push({ type: 'token', player: seat, mountain: m, points: MOUNTAINS[m].n });
  const sets = Math.min(...p.tokens);
  if (sets > p.bonuses.length && s.bonuses.length > 0) {
    const bonus = s.bonuses.shift();
    p.bonuses.push(bonus);
    events.push({ type: 'bonus', player: seat, points: bonus });
  }
}

function step(s, seat, m, events) {
  const p = s.players[seat];
  const { height } = MOUNTAINS[m];
  if (p.pos[m] === height) {
    events.push({ type: 'stay', player: seat, mountain: m });
    takeToken(s, seat, m, events);
    return;
  }
  const from = p.pos[m];
  p.pos[m]++;
  events.push({ type: 'climb', player: seat, mountain: m, from, to: p.pos[m] });
  if (p.pos[m] === height) {
    s.players.forEach((other, i) => {
      if (i !== seat && other.pos[m] === height) {
        other.pos[m] = 0;
        events.push({ type: 'knock', player: i, by: seat, mountain: m, from: height, to: 0 });
      }
    });
    takeToken(s, seat, m, events);
  }
}

function validFaces(dice, faces) {
  if (!Array.isArray(faces) || faces.length !== DICE) return false;
  if (!faces.every((f) => Number.isInteger(f) && f >= 1 && f <= 6)) return false;
  const ones = dice.filter((d) => d === 1).length;
  const changed = faces.filter((f, i) => f !== dice[i]);
  if (changed.length === 0) return true;
  if (faces.some((f, i) => f !== dice[i] && dice[i] !== 1)) return false;
  return ones >= 2 && changed.length <= ones - 1;
}

function validGroups(groups) {
  if (!Array.isArray(groups) || groups.length > DICE) return false;
  const seen = new Set();
  for (const g of groups) {
    if (!Array.isArray(g) || g.length === 0) return false;
    for (const i of g) {
      if (!Number.isInteger(i) || i < 0 || i >= DICE || seen.has(i)) return false;
      seen.add(i);
    }
  }
  return true;
}

export function groupTarget(faces, group) {
  return mountainIndex(group.reduce((sum, i) => sum + faces[i], 0));
}

function finishTurn(s, events) {
  if (!s.endTriggered && isEndTriggered(s)) {
    s.endTriggered = true;
    events.push({ type: 'final-round' });
  }
  s.turnCount++;
  s.dice = [];
  const next = (s.turn + 1) % s.players.length;
  if (s.endTriggered && next === 0) {
    s.phase = 'over';
    s.winners = rankWinners(s);
    events.push({ type: 'over', winners: s.winners });
    return;
  }
  s.turn = next;
  s.phase = 'roll';
}

export function rankWinners(s) {
  const key = (p) => [score(p), topsHeld(p), Math.max(-1, ...p.pos.map((pos, i) => (pos === MOUNTAINS[i].height ? MOUNTAINS[i].n : -1)))];
  const keys = s.players.map(key);
  const better = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  const best = keys.reduce((a, b) => (better(b, a) > 0 ? b : a));
  return keys.flatMap((k, i) => (better(k, best) === 0 ? [i] : []));
}

export function applyAction(state, seat, action) {
  if (state.phase === 'over') throw new IllegalAction('The game is over.');
  if (seat !== state.turn) throw new IllegalAction("It isn't your turn.");
  const s = structuredClone(state);
  const events = [];
  if (action?.type === 'roll') {
    if (s.phase !== 'roll') throw new IllegalAction('You already rolled.');
    [s.dice, s.rng] = rollDice(s.rng);
    s.phase = 'move';
    events.push({ type: 'roll', player: seat, dice: [...s.dice] });
  } else if (action?.type === 'move') {
    if (s.phase !== 'move') throw new IllegalAction('Roll first.');
    if (!validFaces(s.dice, action.faces)) throw new IllegalAction('Only extra 1s can be changed, and one 1 must stay.');
    if (!validGroups(action.groups)) throw new IllegalAction('Each die can be in one group only.');
    const changed = action.faces.flatMap((f, i) => (f !== s.dice[i] ? [{ die: i, to: f }] : []));
    if (changed.length) events.push({ type: 'ones', player: seat, changed });
    events.push({ type: 'move', player: seat, faces: [...action.faces], groups: action.groups.map((g) => [...g]) });
    for (const group of action.groups) {
      const m = groupTarget(action.faces, group);
      if (m !== -1) step(s, seat, m, events);
    }
    finishTurn(s, events);
  } else if (action?.type === 'skip') {
    events.push({ type: 'skip', player: seat });
    finishTurn(s, events);
  } else {
    throw new IllegalAction('Unknown action.');
  }
  s.events = events;
  return s;
}

export function publicView(state) {
  const { rng, ...rest } = state;
  return {
    ...rest,
    mountains: MOUNTAINS,
    scores: state.players.map(score),
  };
}
