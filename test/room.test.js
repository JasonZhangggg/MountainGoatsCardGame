import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CODE_RE, NUDGE_COOLDOWN_MS, PALETTE, RoomError, cleanName, handle, markDisconnected, newRoom, parseMessage, randomCode, viewFor,
} from '../src/room-logic.js';
import { IllegalAction } from '../src/rules.js';

const SKIP = 1000;
const ctx = (token, extra = {}) => ({ token, now: 10_000, connected: () => true, skipAfterMs: SKIP, seed: 5, ...extra });

function lobby(names) {
  let room = newRoom('ABCDE', 0);
  const tokens = [];
  for (const name of names) {
    const r = handle(room, { t: 'hello', name, token: null }, ctx(null));
    room = r.room;
    tokens.push(r.welcome.token);
  }
  return { room, tokens };
}

test('room codes use the unambiguous alphabet', () => {
  for (let i = 0; i < 200; i++) assert.match(randomCode(), CODE_RE);
  assert.ok(!CODE_RE.test('ABCD0'), 'zero is excluded');
  assert.ok(!CODE_RE.test('ABCDO') && !CODE_RE.test('ABCDI') && !CODE_RE.test('ABCDL') && !CODE_RE.test('ABCD1'));
});

test('names are trimmed, control characters dropped, and limited to 16 characters', () => {
  assert.equal(cleanName('  Ana \n Bel  '), 'Ana Bel');
  assert.equal(cleanName('Zo‮e'), 'Zoe');
  assert.equal(cleanName('🐐'.repeat(16)), '🐐'.repeat(16), 'length counts characters, not code units');
  assert.throws(() => cleanName('   '), RoomError);
  assert.throws(() => cleanName('x'.repeat(17)), RoomError);
});

test('messages are parsed and validated at the boundary', () => {
  assert.throws(() => parseMessage('{'), /Malformed/);
  assert.throws(() => parseMessage('[]'), /Malformed/);
  assert.throws(() => parseMessage(JSON.stringify({ t: 'nope' })), /Unknown message/);
  assert.throws(() => parseMessage(JSON.stringify({ t: 'hello', name: 5 })), /Malformed/);
  assert.throws(() => parseMessage(JSON.stringify({ t: 'act', action: { type: 'skip' } })), /Unknown action/, 'players cannot skip themselves through act');
  assert.throws(() => parseMessage(JSON.stringify({ t: 'act', action: { type: 'move', faces: [1, 2, 'x', 4], groups: [] } })), /Malformed move/);
  assert.throws(() => parseMessage(JSON.stringify({ t: 'hello', name: 'x'.repeat(3000) })), /too large/);
  assert.throws(() => parseMessage(null), /text/);
  const move = parseMessage(JSON.stringify({ t: 'act', action: { type: 'move', faces: [1, 2, 3, 4], groups: [[0, 1]], extra: 1 } }));
  assert.deepEqual(move, { t: 'act', action: { type: 'move', faces: [1, 2, 3, 4], groups: [[0, 1]] } });
});

test('the first four named hellos take seats with distinct colors; later ones and nameless ones watch', () => {
  const { room, tokens } = lobby(['A', 'B', 'C', 'D']);
  assert.equal(room.seats.length, 4);
  assert.deepEqual(room.seats.map((s) => s.color), PALETTE);
  assert.equal(new Set(tokens).size, 4);
  assert.deepEqual(handle(room, { t: 'hello', name: 'E', token: null }, ctx(null)).welcome, { token: null, seat: null });
  const open = lobby(['A']).room;
  assert.deepEqual(handle(open, { t: 'hello', name: '', token: null }, ctx(null)).welcome, { token: null, seat: null }, 'no name means spectate');
});

test('a token reclaims its seat and clears the away clock; a wrong token does not', () => {
  const { room, tokens } = lobby(['A', 'B']);
  const away = markDisconnected(room, tokens[1], 500);
  assert.equal(away.seats[1].disconnectedAt, 500);
  const back = handle(away, { t: 'hello', name: '', token: tokens[1] }, ctx(null));
  assert.deepEqual(back.welcome, { token: tokens[1], seat: 1 });
  assert.equal(back.room.seats[1].disconnectedAt, null);
  const started = handle(room, { t: 'start' }, ctx(tokens[0])).room;
  assert.deepEqual(handle(started, { t: 'hello', name: 'X', token: 'bogus' }, ctx(null)).welcome, { token: null, seat: null });
});

test('only the host starts, and only with two or more players', () => {
  const one = lobby(['A']);
  assert.throws(() => handle(one.room, { t: 'start' }, ctx(one.tokens[0])), /at least 2/);
  const { room, tokens } = lobby(['A', 'B']);
  assert.throws(() => handle(room, { t: 'start' }, ctx(tokens[1])), /host/);
  assert.throws(() => handle(room, { t: 'start' }, ctx(null)), /seated/);
  const started = handle(room, { t: 'start' }, ctx(tokens[0])).room;
  assert.equal(started.phase, 'playing');
  assert.deepEqual(started.game.players.map((p) => p.name), ['A', 'B']);
  assert.throws(() => handle(started, { t: 'start' }, ctx(tokens[0])), /already started/);
});

test('a host who has been away past the threshold can be replaced at start', () => {
  const { room, tokens } = lobby(['A', 'B']);
  const away = markDisconnected(room, tokens[0], 0);
  const connected = (t) => t !== tokens[0];
  assert.throws(() => handle(away, { t: 'start' }, ctx(tokens[1], { connected, now: SKIP - 1 })), /host/);
  const started = handle(away, { t: 'start' }, ctx(tokens[1], { connected, now: SKIP })).room;
  assert.equal(started.hostSeat, 1);
});

test('leaving the lobby frees the seat and passes host to the next seat', () => {
  const { room, tokens } = lobby(['A', 'B', 'C']);
  const r = handle(room, { t: 'leave' }, ctx(tokens[0]));
  assert.ok(r.left);
  assert.deepEqual(r.room.seats.map((s) => s.name), ['B', 'C']);
  assert.equal(r.room.hostSeat, 0, 'B, now seat 0, is host');
  const lastHost = handle({ ...room, hostSeat: 2 }, { t: 'leave' }, ctx(tokens[2])).room;
  assert.equal(lastHost.hostSeat, 0, 'host wraps to the first seat');
  let empty = room;
  for (const t of tokens) empty = handle(empty, { t: 'leave' }, ctx(t)).room;
  assert.equal(empty.seats.length, 0);
  const rejoin = handle(empty, { t: 'hello', name: 'Z', token: null }, ctx(null));
  assert.equal(rejoin.welcome.seat, 0, 'an empty lobby stays joinable');
  assert.equal(rejoin.room.seats[0].color, PALETTE[0]);
  const started = handle(room, { t: 'start' }, ctx(tokens[0])).room;
  assert.throws(() => handle(started, { t: 'leave' }, ctx(tokens[1])), /lobby/);
});

test('a freed color goes to the next player who joins', () => {
  const { room, tokens } = lobby(['A', 'B', 'C']);
  const left = handle(room, { t: 'leave' }, ctx(tokens[1])).room;
  const joined = handle(left, { t: 'hello', name: 'D', token: null }, ctx(null)).room;
  assert.equal(joined.seats[2].color, PALETTE[1]);
});

test('actions go through the rules engine for the seated player', () => {
  const { room, tokens } = lobby(['A', 'B']);
  const started = handle(room, { t: 'start' }, ctx(tokens[0])).room;
  assert.throws(() => handle(started, { t: 'act', action: { type: 'roll' } }, ctx(tokens[1])), IllegalAction);
  const rolled = handle(started, { t: 'act', action: { type: 'roll' } }, ctx(tokens[0])).room;
  assert.equal(rolled.game.phase, 'move');
  assert.equal(started.game.phase, 'roll', 'the input room is not mutated');
});

test('skip needs the current player to be away for the threshold', () => {
  const { room, tokens } = lobby(['A', 'B']);
  const started = handle(room, { t: 'start' }, ctx(tokens[0])).room;
  assert.throws(() => handle(started, { t: 'skip' }, ctx(tokens[0])), /your turn/);
  assert.throws(() => handle(started, { t: 'skip' }, ctx(tokens[1])), /still connected/);
  const away = markDisconnected(started, tokens[0], 1000);
  const connected = (t) => t !== tokens[0];
  assert.throws(() => handle(away, { t: 'skip' }, ctx(tokens[1], { connected, now: 1000 + SKIP - 1 })), /moment/);
  const skipped = handle(away, { t: 'skip' }, ctx(tokens[1], { connected, now: 1000 + SKIP })).room;
  assert.equal(skipped.game.turn, 1);
  assert.equal(skipped.game.events[0].type, 'skip');
});

test('rematch rotates the seats so the next player goes first, keeping the host', () => {
  const { room, tokens } = lobby(['A', 'B', 'C']);
  const over = { ...handle(room, { t: 'start' }, ctx(tokens[0])).room, phase: 'over' };
  assert.throws(() => handle(over, { t: 'rematch' }, ctx(tokens[1])), /host/);
  const again = handle(over, { t: 'rematch' }, ctx(tokens[0])).room;
  assert.deepEqual(again.seats.map((s) => s.name), ['B', 'C', 'A']);
  assert.equal(again.seats[again.hostSeat].name, 'A');
  assert.deepEqual(again.game.players.map((p) => p.name), ['B', 'C', 'A']);
  assert.equal(again.phase, 'playing');
});

test('views never contain seat tokens and resolve `you` from the socket token', () => {
  const { room, tokens } = lobby(['A', 'B']);
  const started = handle(room, { t: 'start' }, ctx(tokens[0])).room;
  const opts = { connected: () => true, now: 1, skipAfterMs: SKIP, spectators: 0 };
  const view = viewFor(started, tokens[1], opts);
  assert.equal(view.you, 1);
  assert.equal(viewFor(started, null, opts).you, null);
  const raw = JSON.stringify(view);
  for (const t of tokens) assert.ok(!raw.includes(t), 'no token in the view');
  assert.ok(!('rng' in view.game), 'no dice seed in the view');
});

test('a waiting player can nudge whoever is taking their turn, once per cooldown', () => {
  const { room: lobbyRoom, tokens } = lobby(['A', 'B', 'C']);
  const { room } = handle(lobbyRoom, { t: 'start' }, ctx(tokens[0]));
  assert.equal(parseMessage(JSON.stringify({ t: 'nudge', extra: 1 })).t, 'nudge');
  const result = handle(room, { t: 'nudge' }, ctx(tokens[2]));
  assert.deepEqual(result, { room: null, nudge: { from: 2, to: 0 } }, 'the nudge names sender and target and changes nothing');
  assert.throws(() => handle(room, { t: 'nudge' }, ctx(tokens[0])), /your turn/, 'you cannot nudge yourself');
  assert.throws(() => handle(room, { t: 'nudge' }, ctx(null)), /seated/, 'watchers cannot nudge');
  assert.throws(() => handle(room, { t: 'nudge' }, ctx(tokens[1], { nudgedAt: 10_000 - 400 })), /again in 1s/);
  assert.ok(handle(room, { t: 'nudge' }, ctx(tokens[1], { nudgedAt: 10_000 - NUDGE_COOLDOWN_MS })).nudge, 'the cooldown ends on time');
  const away = (t) => t !== tokens[0];
  assert.throws(() => handle(room, { t: 'nudge' }, ctx(tokens[1], { connected: away })), /away/, 'an away player is skipped, not nudged');
  assert.throws(() => handle(lobbyRoom, { t: 'nudge' }, ctx(tokens[1])), /No game/);
});
