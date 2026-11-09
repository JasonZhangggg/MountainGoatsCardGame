import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame, applyAction, publicView, score, MOUNTAINS, IllegalAction } from '../src/rules.js';
import { botMove } from './bot.js';

const M = Object.fromEntries(MOUNTAINS.map((m, i) => [m.n, i]));
const players = (n) => Array.from({ length: n }, (_, i) => ({ name: `P${i}`, color: `c${i}` }));

function rolled(dice, { n = 2, turn = 0, pos, tokens, supply, bonuses } = {}) {
  const s = createGame(players(n), 1);
  s.turn = turn;
  s.phase = 'move';
  s.dice = dice;
  if (pos) pos.forEach((p, i) => p && (s.players[i].pos = p));
  if (tokens) tokens.forEach((t, i) => t && (s.players[i].tokens = t));
  if (supply) s.supply = supply;
  if (bonuses) s.bonuses = bonuses;
  return s;
}

const move = (s, faces, groups, seat = s.turn) => applyAction(s, seat, { type: 'move', faces, groups });

test('setup follows the player count: 4p full piles, 3p minus one, 2p minus two', () => {
  assert.deepEqual(createGame(players(4)).supply, [12, 11, 10, 9, 8, 7]);
  assert.deepEqual(createGame(players(3)).supply, [11, 10, 9, 8, 7, 6]);
  assert.deepEqual(createGame(players(2)).supply, [10, 9, 8, 7, 6, 5]);
  assert.deepEqual(createGame(players(2)).bonuses, [15, 12, 9, 6]);
  assert.throws(() => createGame(players(1)), IllegalAction);
  assert.throws(() => createGame(players(5)), IllegalAction);
});

test('every goat starts at the foot of every mountain', () => {
  for (const p of createGame(players(3)).players) assert.deepEqual(p.pos, [0, 0, 0, 0, 0, 0]);
});

test('a turn is roll then move, and only the current player may act', () => {
  const s = createGame(players(2), 7);
  assert.throws(() => applyAction(s, 1, { type: 'roll' }), /isn't your turn/);
  assert.throws(() => applyAction(s, 0, { type: 'move', faces: [1, 1, 1, 1], groups: [] }), /Roll first/);
  const r = applyAction(s, 0, { type: 'roll' });
  assert.equal(r.dice.length, 4);
  assert.ok(r.dice.every((d) => d >= 1 && d <= 6));
  assert.throws(() => applyAction(r, 0, { type: 'roll' }), /already rolled/);
  const done = move(r, r.dice, []);
  assert.equal(done.turn, 1);
  assert.equal(done.phase, 'roll');
});

test('each group summing to 5-10 moves that goat up one space; other sums do nothing', () => {
  const s = move(rolled([2, 4, 5, 3]), [2, 4, 5, 3], [[0, 1], [2, 3]]);
  assert.equal(s.players[0].pos[M[6]], 1, '2+4 climbs mountain 6');
  assert.equal(s.players[0].pos[M[8]], 1, '5+3 climbs mountain 8');
  const t = move(rolled([1, 1, 1, 2]), [1, 1, 1, 2], [[0], [1, 2, 3]]);
  assert.deepEqual(t.players[0].pos, [0, 0, 0, 0, 0, 0], 'sums 1 and 4 move nothing');
  const big = move(rolled([6, 6, 1, 2]), [6, 6, 1, 2], [[0, 1], [2, 3]]);
  assert.deepEqual(big.players[0].pos, [0, 0, 0, 0, 0, 0], 'sums 12 and 3 move nothing');
});

test('groups of any size count, including a single die and all four dice', () => {
  const s = move(rolled([5, 1, 2, 3]), [5, 1, 2, 3], [[0], [1, 2, 3]]);
  assert.equal(s.players[0].pos[M[5]], 1, 'single 5');
  assert.equal(s.players[0].pos[M[6]], 1, '1+2+3 = 6');
  const t = move(rolled([2, 2, 3, 3]), [2, 2, 3, 3], [[0, 1, 2, 3]]);
  assert.equal(t.players[0].pos[M[10]], 1, 'all four dice make 10');
});

test('two groups on one mountain move that goat two spaces', () => {
  const s = move(rolled([3, 4, 2, 5]), [3, 4, 2, 5], [[0, 1], [2, 3]]);
  assert.equal(s.players[0].pos[M[7]], 2);
});

test('reaching the top takes a token from that mountain', () => {
  const s = move(rolled([4, 5, 1, 1], { pos: [[0, 0, 0, 0, 1, 0]] }), [4, 5, 1, 1], [[0, 1]]);
  assert.equal(s.players[0].pos[M[9]], 2);
  assert.equal(s.players[0].tokens[M[9]], 1);
  assert.equal(s.supply[M[9]], 5, '2-player pile of 6 drops to 5');
  assert.equal(score(s.players[0]), 9);
});

test('reaching an occupied top sends the goat already there back to the foot', () => {
  const s = move(rolled([4, 5, 1, 1], { pos: [[0, 0, 0, 0, 1, 0], [0, 0, 0, 0, 2, 0]] }), [4, 5, 1, 1], [[0, 1]]);
  assert.equal(s.players[0].pos[M[9]], 2);
  assert.equal(s.players[1].pos[M[9]], 0);
  assert.ok(s.events.some((e) => e.type === 'knock' && e.player === 1 && e.to === 0));
});

test('goats share spaces below the top', () => {
  const s = move(rolled([5, 1, 1, 1], { pos: [null, [1, 0, 0, 0, 0, 0]] }), [5, 1, 1, 1], [[0]]);
  assert.equal(s.players[0].pos[M[5]], 1);
  assert.equal(s.players[1].pos[M[5]], 1, 'the other goat is not moved');
});

test('a move on a mountain you already top claims another token instead', () => {
  const s = move(rolled([5, 5, 1, 1], { pos: [[0, 0, 0, 0, 0, 2]] }), [5, 5, 1, 1], [[0, 1]]);
  assert.equal(s.players[0].pos[M[10]], 2);
  assert.equal(s.players[0].tokens[M[10]], 1);
  const twice = move(rolled([4, 5, 4, 5], { pos: [[0, 0, 0, 0, 1, 0]] }), [4, 5, 4, 5], [[0, 1], [2, 3]]);
  assert.equal(twice.players[0].tokens[M[9]], 2, 'first group reaches the top, second claims again');
});

test('an empty token pile gives nothing but the goat still moves', () => {
  const supply = [10, 9, 8, 7, 0, 5];
  const s = move(rolled([4, 5, 1, 1], { pos: [[0, 0, 0, 0, 1, 0]], supply }), [4, 5, 1, 1], [[0, 1]]);
  assert.equal(s.players[0].pos[M[9]], 2);
  assert.equal(s.players[0].tokens[M[9]], 0);
});

test('extra 1s can become any face, but one 1 must stay', () => {
  const s = rolled([1, 1, 1, 2]);
  const ok = move(s, [1, 6, 4, 2], [[1], [2, 3]]);
  assert.equal(ok.players[0].pos[M[6]], 2, 'two 1s became 6 and 4; 6 and 4+2 both climb mountain 6');
  assert.deepEqual(ok.events.find((e) => e.type === 'ones').changed, [{ die: 1, to: 6 }, { die: 2, to: 4 }]);
  assert.throws(() => move(s, [6, 6, 6, 2], []), /one 1 must stay/);
  assert.throws(() => move(rolled([1, 3, 3, 2]), [6, 3, 3, 2], []), /one 1 must stay/, 'a single 1 cannot change');
  assert.throws(() => move(rolled([1, 1, 3, 2]), [1, 1, 6, 2], []), /one 1 must stay/, 'only 1s can change');
  const converted = move(rolled([1, 1, 3, 2]), [1, 4, 3, 2], [[1, 3], [0, 2]]);
  assert.equal(converted.players[0].pos[M[6]], 1, 'converted 4 + 2 makes 6');
});

test('a die can only be used in one group', () => {
  const s = rolled([5, 5, 1, 1]);
  assert.throws(() => move(s, [5, 5, 1, 1], [[0], [0]]), /one group/);
  assert.throws(() => move(s, [5, 5, 1, 1], [[]]), /one group/);
  assert.throws(() => move(s, [5, 5, 1, 1], [[4]]), /one group/);
});

test('a full set of tokens claims the highest bonus left, and each further set another', () => {
  const s = move(rolled([5, 5, 1, 1], { pos: [[0, 0, 0, 0, 0, 2]], tokens: [[1, 1, 1, 1, 1, 0]] }), [5, 5, 1, 1], [[0, 1]]);
  assert.deepEqual(s.players[0].bonuses, [15]);
  assert.deepEqual(s.bonuses, [12, 9, 6]);
  assert.equal(score(s.players[0]), 5 + 6 + 7 + 8 + 9 + 10 + 15);
  const second = rolled([5, 5, 1, 1], { pos: [[0, 0, 0, 0, 0, 2]], tokens: [[2, 2, 2, 2, 2, 1]], bonuses: [12, 9, 6] });
  second.players[0].bonuses = [15];
  assert.deepEqual(move(second, [5, 5, 1, 1], [[0, 1]]).players[0].bonuses, [15, 12]);
});

test('three empty mountains trigger the final round, which completes so turns are equal', () => {
  const s = rolled([4, 5, 1, 1], { n: 3, turn: 1, pos: [null, [0, 0, 0, 0, 1, 0]], supply: [5, 5, 5, 0, 1, 0] });
  const after = move(s, [4, 5, 1, 1], [[0, 1]]);
  assert.ok(after.endTriggered);
  assert.equal(after.phase, 'roll', 'player 2 still gets a turn');
  assert.equal(after.turn, 2);
  const p2 = applyAction(after, 2, { type: 'roll' });
  const end = move(p2, p2.dice, []);
  assert.equal(end.phase, 'over', 'game ends once play returns to the first player');
  assert.deepEqual(end.winners, [1]);
});

test('claiming the last bonus triggers the final round', () => {
  const s = move(rolled([5, 5, 1, 1], { pos: [[0, 0, 0, 0, 0, 2]], tokens: [[1, 1, 1, 1, 1, 0]], bonuses: [6] }), [5, 5, 1, 1], [[0, 1]]);
  assert.ok(s.endTriggered);
  assert.equal(s.phase, 'roll');
});

test('ties go to most goats on tops, then to the higher-numbered top', () => {
  const s = createGame(players(3), 1);
  s.players[0].tokens = [1, 0, 0, 0, 0, 0];
  s.players[1].tokens = [1, 0, 0, 0, 0, 0];
  s.players[2].tokens = [1, 0, 0, 0, 0, 0];
  s.players[0].pos = [0, 0, 3, 3, 0, 0];
  s.players[1].pos = [0, 0, 0, 0, 2, 0];
  s.players[2].pos = [0, 0, 0, 0, 0, 2];
  s.phase = 'move';
  s.dice = [1, 1, 1, 1];
  s.turn = 2;
  s.endTriggered = true;
  const done = move(s, [1, 1, 1, 1], []);
  assert.equal(done.phase, 'over');
  assert.deepEqual(done.winners, [0], 'equal points: two tops beat one');
  const oneTopEach = structuredClone(s);
  oneTopEach.players[0].pos = [0, 0, 3, 0, 0, 0];
  assert.deepEqual(move(oneTopEach, [1, 1, 1, 1], []).winners, [2], 'equal points and tops: the 10 top beats 9 and 7');
  const t = structuredClone(s);
  t.players[1].pos = [0, 0, 0, 0, 0, 0];
  t.players[0].pos = [0, 0, 0, 0, 0, 0];
  t.players[2].pos = [0, 0, 0, 0, 0, 0];
  assert.deepEqual(move(t, [1, 1, 1, 1], []).winners, [0, 1, 2], 'a full tie is shared');
});

test('skip ends the current turn from either phase', () => {
  const s = createGame(players(2), 3);
  assert.equal(applyAction(s, 0, { type: 'skip' }).turn, 1);
  const r = applyAction(s, 0, { type: 'roll' });
  assert.equal(applyAction(r, 0, { type: 'skip' }).turn, 1);
});

test('the public view hides the dice seed', () => {
  const v = publicView(createGame(players(2), 3));
  assert.ok(!('rng' in v));
  assert.deepEqual(v.scores, [0, 0]);
  assert.equal(v.mountains.length, 6);
});

test('thousands of simulated games end with consistent tokens, tops, and scores', () => {
  const lengths = [];
  for (let seed = 0; seed < 1500; seed++) {
    const n = 2 + (seed % 3);
    let s = createGame(players(n), seed);
    const start = s.supply.reduce((a, b) => a + b);
    while (s.phase !== 'over') {
      s = applyAction(s, s.turn, { type: 'roll' });
      s = applyAction(s, s.turn, botMove(s));
      const held = s.supply.reduce((a, b) => a + b) + s.players.reduce((sum, p) => sum + p.tokens.reduce((a, b) => a + b), 0);
      assert.equal(held, start, 'tokens are conserved');
      MOUNTAINS.forEach((m, i) => assert.ok(s.players.filter((p) => p.pos[i] === m.height).length <= 1, 'one goat per top'));
      assert.ok(s.turnCount < 600, `seed ${seed} runs too long`);
    }
    assert.equal(s.turnCount % n, 0, 'everyone had the same number of turns');
    lengths.push(s.turnCount / n);
  }
  lengths.sort((a, b) => a - b);
  assert.ok(lengths[0] > 3, 'games are not trivially short');
});
