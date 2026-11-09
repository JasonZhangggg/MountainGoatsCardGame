export const MEADOW = 0;
export const SUMMIT = 10;
export const OUTCROPS = new Set([3, 6]);
export const GOATS_PER_PLAYER = 3;
export const HAND_SIZE = 4;
export const HEADBUTT_DROP = 2;
export const ROCKSLIDE_DROP = 3;
export const HUMAN = 0;
export const RIVAL = 1;

export const CARD_TYPES = {
  climb1: { kind: 'climb', n: 1, count: 6, name: 'Climb 1' },
  climb2: { kind: 'climb', n: 2, count: 6, name: 'Climb 2' },
  climb3: { kind: 'climb', n: 3, count: 6, name: 'Climb 3' },
  climb4: { kind: 'climb', n: 4, count: 5, name: 'Climb 4' },
  climb5: { kind: 'climb', n: 5, count: 3, name: 'Climb 5' },
  leap: { kind: 'leap', count: 4, name: 'Leap' },
  rockslide: { kind: 'rockslide', count: 4, name: 'Rockslide' },
};

export const isNarrow = (pos) => pos > MEADOW && pos < SUMMIT && !OUTCROPS.has(pos);

function nextRandom(seed) {
  const t = (seed + 0x6d2b79f5) >>> 0;
  let r = Math.imul(t ^ (t >>> 15), t | 1);
  r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
  return [((r ^ (r >>> 14)) >>> 0) / 4294967296, t];
}

function shuffle(cards, seed) {
  const out = cards.slice();
  let rng = seed;
  for (let i = out.length - 1; i > 0; i--) {
    let r;
    [r, rng] = nextRandom(rng);
    const j = Math.floor(r * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return [out, rng];
}

export function newGame(seed = Math.floor(Math.random() * 2 ** 32)) {
  const cards = [];
  for (const [type, { count }] of Object.entries(CARD_TYPES)) {
    for (let i = 0; i < count; i++) cards.push({ id: cards.length, type });
  }
  const [deck, rng] = shuffle(cards, seed >>> 0);
  const players = [HUMAN, RIVAL].map(() => ({
    hand: deck.splice(0, HAND_SIZE),
    goats: Array(GOATS_PER_PLAYER).fill(MEADOW),
  }));
  return { players, deck, discard: [], turn: HUMAN, winner: null, rng, turnCount: 0, events: [] };
}

export function occupantAt(players, pos) {
  for (let owner = 0; owner < players.length; owner++) {
    const goat = players[owner].goats.indexOf(pos);
    if (goat !== -1) return { owner, goat };
  }
  return null;
}

function highestOnMountain(players) {
  let highest = MEADOW;
  for (const { goats } of players) {
    for (const pos of goats) if (pos < SUMMIT && pos > highest) highest = pos;
  }
  return highest;
}

function destination(state, mover, info, from) {
  if (from === SUMMIT) return null;
  const to = info.kind === 'leap' ? highestOnMountain(state.players) + 1 : Math.min(from + info.n, SUMMIT);
  if (isNarrow(to) && occupantAt(state.players, to)?.owner === mover) return null;
  return to;
}

export function isConsistentState(s) {
  const cards = [...s.deck, ...s.discard, ...s.players.flatMap((p) => p.hand)];
  if (new Set(cards.map((c) => c.id)).size !== cards.length) return false;
  for (const [type, { count }] of Object.entries(CARD_TYPES)) {
    if (cards.filter((c) => c.type === type).length !== count) return false;
  }
  const goats = s.players.flatMap((p) => p.goats);
  if (goats.some((pos) => isNarrow(pos) && goats.filter((q) => q === pos).length > 1)) return false;
  const fullHerd = s.players.findIndex((p) => p.goats.every((pos) => pos === SUMMIT));
  if (fullHerd !== -1 && fullHerd !== s.winner) return false;
  return s.winner !== null || s.players.every((p) => p.hand.length === HAND_SIZE);
}

export function legalActions(state) {
  if (state.winner !== null) return [];
  const me = state.turn;
  const opp = 1 - me;
  const actions = [];
  for (const card of state.players[me].hand) {
    const info = CARD_TYPES[card.type];
    if (info.kind === 'rockslide') {
      state.players[opp].goats.forEach((pos, goat) => {
        if (isNarrow(pos)) actions.push({ type: 'play', cardId: card.id, owner: opp, goat });
      });
    } else {
      state.players[me].goats.forEach((pos, goat) => {
        if (destination(state, me, info, pos) !== null) actions.push({ type: 'play', cardId: card.id, owner: me, goat });
      });
    }
    actions.push({ type: 'discard', cardId: card.id });
  }
  return actions;
}

const sameAction = (a, b) =>
  a.type === b.type && a.cardId === b.cardId && (a.type === 'discard' || (a.owner === b.owner && a.goat === b.goat));

function knockDown(players, owner, goat, drop) {
  let to = players[owner].goats[goat] - drop;
  while (to > MEADOW && isNarrow(to) && occupantAt(players, to)) to--;
  players[owner].goats[goat] = Math.max(to, MEADOW);
  return players[owner].goats[goat];
}

export function applyAction(state, action) {
  if (!legalActions(state).some((a) => sameAction(a, action))) {
    throw new Error(`Illegal action: ${JSON.stringify(action)}`);
  }
  const s = structuredClone(state);
  const me = s.turn;
  const player = s.players[me];
  const [card] = player.hand.splice(player.hand.findIndex((c) => c.id === action.cardId), 1);
  s.discard.push(card);
  const events = [];

  if (action.type === 'discard') {
    events.push({ type: 'discard', player: me, card: card.type });
  } else {
    const info = CARD_TYPES[card.type];
    if (info.kind === 'rockslide') {
      const from = s.players[action.owner].goats[action.goat];
      const to = knockDown(s.players, action.owner, action.goat, ROCKSLIDE_DROP);
      events.push({ type: 'rockslide', player: me, owner: action.owner, goat: action.goat, from, to });
    } else {
      const from = player.goats[action.goat];
      const to = destination(s, me, info, from);
      const victim = isNarrow(to) ? occupantAt(s.players, to) : null;
      player.goats[action.goat] = to;
      events.push({ type: info.kind, player: me, card: card.type, owner: me, goat: action.goat, from, to });
      if (victim) {
        const knockedTo = knockDown(s.players, victim.owner, victim.goat, HEADBUTT_DROP);
        events.push({ type: 'headbutt', player: me, owner: victim.owner, goat: victim.goat, from: to, to: knockedTo });
      }
      if (to === SUMMIT) events.push({ type: 'summit', player: me, goat: action.goat });
      if (player.goats.every((pos) => pos === SUMMIT)) {
        s.winner = me;
        events.push({ type: 'win', player: me });
      }
    }
  }

  if (s.winner === null) {
    if (s.deck.length === 0) {
      [s.deck, s.rng] = shuffle(s.discard, s.rng);
      s.discard = [];
      events.push({ type: 'reshuffle' });
    }
    player.hand.push(s.deck.pop());
    s.turn = 1 - me;
  }
  s.turnCount++;
  s.events = events;
  return s;
}

const goatValue = (pos) => (pos === SUMMIT ? SUMMIT + 3 : pos);

function sideScore(state, p) {
  const foes = state.players[1 - p].goats;
  let score = 0;
  for (const pos of state.players[p].goats) {
    score += goatValue(pos);
    if (isNarrow(pos) && foes.some((q) => q < pos && pos - q <= 5)) score -= 1;
  }
  return score;
}

function evaluate(state, p) {
  if (state.winner !== null) return state.winner === p ? 1e6 : -1e6;
  return sideScore(state, p) - sideScore(state, 1 - p);
}

const keepValue = (type) => {
  const info = CARD_TYPES[type];
  return info.kind === 'climb' ? info.n * 0.1 : 0.8;
};

function scoredActions(state) {
  const me = state.turn;
  const hand = state.players[me].hand;
  return legalActions(state).map((action) => {
    const next = applyAction(state, action);
    let score = evaluate(next, me);
    if (action.type === 'discard') score -= 1 + keepValue(hand.find((c) => c.id === action.cardId).type);
    return { action, next, score };
  });
}

const best = (scored) => scored.reduce((a, b) => (b.score > a.score ? b : a)).action;

function expectedReply(next, me) {
  if (next.winner !== null) return evaluate(next, me);
  const opp = 1 - me;
  const unseen = [...next.deck, ...next.players[opp].hand];
  const outcomes = [...new Set(unseen.map((c) => c.type))].map((type) => {
    const probe = structuredClone(next);
    probe.players[opp].hand = [{ id: -1, type }];
    let worst = evaluate(next, me);
    for (const reply of legalActions(probe)) {
      if (reply.type === 'play') worst = Math.min(worst, evaluate(applyAction(probe, reply), me));
    }
    return { worst, p: unseen.filter((c) => c.type === type).length / unseen.length };
  });
  outcomes.sort((a, b) => a.worst - b.worst);
  let covered = 0;
  let expected = 0;
  for (const { worst, p } of outcomes) {
    const before = 1 - (1 - covered) ** HAND_SIZE;
    covered += p;
    expected += (1 - (1 - covered) ** HAND_SIZE - before) * worst;
  }
  return expected;
}

export const AI_LEVELS = {
  easy: {
    label: 'Easy',
    blurb: 'Wanders up the trail and often misses a good move.',
    choose: (state, rand) => {
      const scored = scoredActions(state);
      const plays = scored.filter((s) => s.action.type === 'play');
      if (plays.length && rand() < 0.45) return plays[Math.floor(rand() * plays.length)].action;
      return best(scored);
    },
  },
  normal: {
    label: 'Normal',
    blurb: 'Takes the best-looking move every turn.',
    choose: (state) => best(scoredActions(state)),
  },
  hard: {
    label: 'Hard',
    blurb: 'Thinks one move ahead and guards against your best reply.',
    choose: (state) => {
      const me = state.turn;
      const scored = scoredActions(state).map((s) => ({
        ...s,
        score: s.score - evaluate(s.next, me) + expectedReply(s.next, me),
      }));
      return best(scored);
    },
  },
};

export function chooseAiAction(state, level = 'normal', rand = Math.random) {
  return AI_LEVELS[level].choose(state, rand);
}
