import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newGame, legalActions, applyAction, chooseAiAction, isNarrow, isConsistentState, CARD_TYPES,
  HUMAN, RIVAL, SUMMIT, MEADOW, HAND_SIZE,
} from '../public/game.js';

const TOTAL_CARDS = Object.values(CARD_TYPES).reduce((n, t) => n + t.count, 0);

function setup({ mine, theirs, hand, turn = HUMAN, deck }) {
  const s = newGame(1);
  s.turn = turn;
  s.players[HUMAN].goats = mine;
  s.players[RIVAL].goats = theirs;
  let id = 1000;
  s.players[turn].hand = hand.map((type) => ({ id: id++, type }));
  if (deck) s.deck = deck.map((type) => ({ id: id++, type }));
  return s;
}

const play = (s, cardIndex, owner, goat) =>
  applyAction(s, { type: 'play', cardId: s.players[s.turn].hand[cardIndex].id, owner, goat });

test('climb moves the goat up by the card value', () => {
  const s = play(setup({ mine: [0, 0, 0], theirs: [0, 0, 0], hand: ['climb3'] }), 0, HUMAN, 1);
  assert.deepEqual(s.players[HUMAN].goats, [0, 3, 0]);
  assert.equal(s.turn, RIVAL);
});

test('landing on a rival goat headbutts it down two ledges', () => {
  const s = play(setup({ mine: [1, 0, 0], theirs: [4, 0, 0], hand: ['climb3'] }), 0, HUMAN, 0);
  assert.equal(s.players[HUMAN].goats[0], 4);
  assert.equal(s.players[RIVAL].goats[0], 2);
  assert.ok(s.events.some((e) => e.type === 'headbutt' && e.from === 4 && e.to === 2));
});

test('a knocked goat slides past occupied narrow ledges and stops on an outcrop', () => {
  const s = play(setup({ mine: [5, 4, 2], theirs: [7, 0, 0], hand: ['climb5'] }), 0, HUMAN, 2);
  assert.deepEqual(s.players[HUMAN].goats, [5, 4, 7]);
  assert.equal(s.players[RIVAL].goats[0], 3);
});

test('a goat knocked below the first ledge lands in the meadow', () => {
  const s = play(setup({ mine: [0, 0, 0], theirs: [1, 0, 0], hand: ['climb1'] }), 0, HUMAN, 0);
  assert.equal(s.players[RIVAL].goats[0], MEADOW);
});

test('a goat cannot land on its own herd on a narrow ledge', () => {
  const s = setup({ mine: [2, 4, 9], theirs: [0, 0, 0], hand: ['climb2'] });
  const plays = legalActions(s).filter((a) => a.type === 'play').map((a) => a.goat);
  assert.deepEqual(plays, [1, 2]);
});

test('outcrops hold any number of goats and protect them from headbutts', () => {
  const s = play(setup({ mine: [1, 3, 0], theirs: [3, 0, 0], hand: ['climb2'] }), 0, HUMAN, 0);
  assert.deepEqual(s.players[HUMAN].goats, [3, 3, 0]);
  assert.equal(s.players[RIVAL].goats[0], 3);
  assert.ok(!s.events.some((e) => e.type === 'headbutt'));
});

test('leap lands one ledge above the highest goat on the mountain', () => {
  const s = play(setup({ mine: [0, 2, 0], theirs: [7, 0, 0], hand: ['leap'] }), 0, HUMAN, 0);
  assert.equal(s.players[HUMAN].goats[0], 8);
});

test('leap above a goat on ledge nine reaches the summit, ignoring goats already there', () => {
  const s = play(setup({ mine: [0, 10, 0], theirs: [9, 0, 0], hand: ['leap'] }), 0, HUMAN, 0);
  assert.equal(s.players[HUMAN].goats[0], SUMMIT);
});

test('rockslide knocks a rival goat on a narrow ledge down three', () => {
  const s = play(setup({ mine: [0, 0, 0], theirs: [5, 0, 0], hand: ['rockslide'] }), 0, RIVAL, 0);
  assert.equal(s.players[RIVAL].goats[0], 2);
});

test('rockslide cannot target goats on outcrops, the meadow, or the summit', () => {
  const s = setup({ mine: [0, 0, 0], theirs: [3, 0, 10], hand: ['rockslide'] });
  assert.deepEqual(legalActions(s).map((a) => a.type), ['discard']);
});

test('a climb past the summit stops at the summit', () => {
  const s = play(setup({ mine: [8, 0, 0], theirs: [0, 0, 0], hand: ['climb5'] }), 0, HUMAN, 0);
  assert.equal(s.players[HUMAN].goats[0], SUMMIT);
});

test('the first herd with every goat on the summit wins and the game stops', () => {
  const s = play(setup({ mine: [10, 10, 7], theirs: [0, 0, 0], hand: ['climb3'] }), 0, HUMAN, 2);
  assert.equal(s.winner, HUMAN);
  assert.deepEqual(legalActions(s), []);
  assert.throws(() => applyAction(s, { type: 'discard', cardId: s.players[HUMAN].hand[0]?.id }));
});

test('playing a card the current player does not hold is rejected', () => {
  const s = setup({ mine: [0, 0, 0], theirs: [0, 0, 0], hand: ['climb1'] });
  const rivalCard = s.players[RIVAL].hand[0].id;
  assert.throws(() => applyAction(s, { type: 'play', cardId: rivalCard, owner: HUMAN, goat: 0 }), /Illegal/);
});

test('discarding passes the turn and refills the hand', () => {
  const s0 = newGame(7);
  const s = applyAction(s0, { type: 'discard', cardId: s0.players[HUMAN].hand[0].id });
  assert.equal(s.players[HUMAN].hand.length, HAND_SIZE);
  assert.equal(s.discard.length, 1);
  assert.equal(s.turn, RIVAL);
  assert.deepEqual(s.players[HUMAN].goats, s0.players[HUMAN].goats);
});

test('an empty deck is rebuilt from the discard pile before drawing', () => {
  const s0 = setup({ mine: [0, 0, 0], theirs: [0, 0, 0], hand: ['climb1', 'climb2'], deck: [] });
  s0.discard = [{ id: 5000, type: 'leap' }];
  const s = applyAction(s0, { type: 'discard', cardId: s0.players[HUMAN].hand[0].id });
  assert.ok(s.events.some((e) => e.type === 'reshuffle'));
  assert.equal(s.discard.length, 0);
  assert.equal(s.deck.length + s.players[HUMAN].hand.length, 3);
});

test('consistency check accepts real games and rejects impossible boards', () => {
  let s = newGame(3);
  assert.ok(isConsistentState(s));
  while (s.winner === null) s = applyAction(s, chooseAiAction(s));
  assert.ok(isConsistentState(s), 'finished game');
  const crowded = newGame(3);
  crowded.players[HUMAN].goats = [5, 0, 0];
  crowded.players[RIVAL].goats = [5, 0, 0];
  assert.ok(!isConsistentState(crowded), 'two goats on a narrow ledge');
  const unclaimed = newGame(3);
  unclaimed.players[HUMAN].goats = [10, 10, 10];
  assert.ok(!isConsistentState(unclaimed), 'full herd on the summit without a winner');
  const cloned = newGame(3);
  cloned.players[HUMAN].hand[1] = { ...cloned.players[HUMAN].hand[0] };
  assert.ok(!isConsistentState(cloned), 'duplicated card');
});

function checkInvariants(s) {
  const ids = [...s.deck, ...s.discard, ...s.players.flatMap((p) => p.hand)].map((c) => c.id);
  assert.equal(ids.length, TOTAL_CARDS, 'every card is somewhere');
  assert.equal(new Set(ids).size, TOTAL_CARDS, 'no card is duplicated');
  const all = s.players.flatMap((p) => p.goats);
  for (const pos of all) assert.ok(Number.isInteger(pos) && pos >= MEADOW && pos <= SUMMIT, 'goat on the board');
  for (const pos of all.filter(isNarrow)) assert.equal(all.filter((q) => q === pos).length, 1, 'narrow ledge holds one goat');
  if (s.winner === null) s.players.forEach((p) => assert.equal(p.hand.length, HAND_SIZE, 'hands stay full'));
}

const randomAction = (s, rand) => {
  const acts = legalActions(s);
  return acts[Math.floor(rand() * acts.length)];
};

test('thousands of AI-vs-AI games always end with a winner and never break an invariant', () => {
  let longest = 0;
  for (let seed = 0; seed < 2000; seed++) {
    let s = newGame(seed);
    while (s.winner === null) {
      s = applyAction(s, chooseAiAction(s));
      checkInvariants(s);
      assert.ok(s.turnCount < 500, `seed ${seed} runs too long`);
    }
    longest = Math.max(longest, s.turnCount);
  }
  assert.ok(longest > 0);
});

test('the AI beats a random player almost every game', () => {
  let x = 42;
  const rand = () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  let aiWins = 0;
  const games = 300;
  for (let seed = 0; seed < games; seed++) {
    let s = newGame(seed);
    const aiSide = seed % 2;
    while (s.winner === null) s = applyAction(s, s.turn === aiSide ? chooseAiAction(s) : randomAction(s, rand));
    if (s.winner === aiSide) aiWins++;
  }
  assert.ok(aiWins / games > 0.9, `AI won ${aiWins}/${games}`);
});

const seeded = (x) => () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);

test('every difficulty plays only legal moves through whole games', () => {
  for (const level of ['easy', 'normal', 'hard']) {
    const rand = seeded(9);
    for (let seed = 0; seed < 60; seed++) {
      let s = newGame(seed);
      while (s.winner === null) {
        s = applyAction(s, chooseAiAction(s, level, rand));
        checkInvariants(s);
      }
    }
  }
});

function headToHead(a, b, games) {
  const rand = seeded(7);
  let aWins = 0;
  for (let seed = 0; seed < games; seed++) {
    let s = newGame(seed);
    const aSeat = seed % 2;
    while (s.winner === null) s = applyAction(s, chooseAiAction(s, s.turn === aSeat ? a : b, rand));
    if (s.winner === aSeat) aWins++;
  }
  return aWins / games;
}

test('difficulty levels are ordered: normal beats easy, hard beats normal', () => {
  assert.ok(headToHead('normal', 'easy', 300) > 0.6, 'normal beats easy');
  assert.ok(headToHead('hard', 'normal', 300) > 0.5, 'hard beats normal');
});

test('the AI takes a winning move when one is in hand', () => {
  for (const level of ['easy', 'normal', 'hard']) {
    const s = setup({ mine: [0, 0, 0], theirs: [10, 10, 8], hand: ['climb1', 'climb2', 'climb1', 'climb1'], turn: RIVAL });
    const next = applyAction(s, chooseAiAction(s, level, () => 0.99));
    assert.equal(next.winner, RIVAL, `${level} finishes the game`);
  }
});
