// Protocol test against a running server: npm run dev:test, then npm run test:protocol.
// The server must run with SKIP_AFTER_MS set low (dev:test uses 1500 ms).
import assert from 'node:assert/strict';
import { botMove } from '../test/bot.js';

const BASE = (process.argv[2] ?? 'http://localhost:8787').replace(/\/$/, '');
const WS_BASE = BASE.replace(/^http/, 'ws');
const SKIP_AFTER_MS = Number(process.env.SKIP_AFTER_MS ?? 1500);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const all = [];

class Client {
  constructor(code, label) {
    this.label = label;
    this.inbox = [];
    this.raw = [];
    this.states = new Map();
    this.waiters = [];
    this.token = null;
    this.ws = new WebSocket(`${WS_BASE}/api/rooms/${code}/ws`);
    this.opened = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', () => reject(new Error(`${label}: socket failed to open`)), { once: true });
    });
    this.closed = new Promise((resolve) => this.ws.addEventListener('close', resolve, { once: true }));
    this.ws.addEventListener('message', ({ data }) => {
      this.raw.push(data);
      const msg = JSON.parse(data);
      if (msg.t === 'state') {
        this.state = msg.room;
        this.states.set(msg.room.version, msg.room);
      }
      this.inbox.push(msg);
      this.waiters = this.waiters.filter((w) => !w(msg));
    });
    all.push(this);
  }

  send(msg) {
    this.ws.send(typeof msg === 'string' || ArrayBuffer.isView(msg) ? msg : JSON.stringify(msg));
  }

  next(pred, what, ms = 5000) {
    const seen = this.inbox.find(pred);
    if (seen) {
      this.inbox.splice(this.inbox.indexOf(seen), 1);
      return Promise.resolve(seen);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${this.label}: timed out waiting for ${what}; unread: ${JSON.stringify(this.inbox.filter((m) => m.t !== 'state'))}, at v${this.state?.version}`)), ms);
      this.waiters.push((msg) => {
        if (!pred(msg)) return false;
        clearTimeout(timer);
        this.inbox.splice(this.inbox.indexOf(msg), 1);
        resolve(msg);
        return true;
      });
    });
  }

  error(what) {
    return this.next((m) => m.t === 'error', `error for ${what}`).then((m) => m.message);
  }

  welcome() {
    return this.next((m) => m.t === 'welcome', 'welcome');
  }

  stateAt(version) {
    if (this.state?.version >= version) return Promise.resolve(this.states.get(version) ?? this.state);
    return this.next((m) => m.t === 'state' && m.room.version >= version, `state v${version}`).then(() => this.states.get(version) ?? this.state);
  }

  until(pred, what) {
    if (this.state && pred(this.state)) return Promise.resolve(this.state);
    this.drain();
    return this.next((m) => m.t === 'state' && pred(m.room), what).then((m) => m.room);
  }

  drain() {
    this.inbox = this.inbox.filter((m) => m.t !== 'state');
  }

  async join(name, token) {
    await this.opened;
    this.send({ t: 'hello', name, ...(token ? { token } : {}) });
    const w = await this.welcome();
    this.token = w.token ?? this.token;
    return w;
  }

  close() {
    this.ws.close();
    return this.closed;
  }
}

async function http(path, init) {
  const res = await fetch(BASE + path, init);
  return { status: res.status, headers: res.headers, body: await res.text() };
}

async function createRoom() {
  const res = await http('/api/rooms', { method: 'POST' });
  assert.equal(res.status, 201, 'creating a room returns 201');
  return JSON.parse(res.body).code;
}

const results = [];
async function check(name, fn) {
  const started = Date.now();
  await fn();
  results.push(name);
  console.log(`ok - ${name} (${Date.now() - started} ms)`);
}

await check('HTTP routes, headers, and code validation', async () => {
  const home = await http('/');
  assert.equal(home.status, 200, 'GET / serves the page');
  assert.match(home.headers.get('content-type'), /text\/html/);
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(home.headers.get('cache-control'), 'public, max-age=0, must-revalidate');
  const rules = await http('/rules.js');
  assert.equal(rules.status, 200, '/rules.js is served for the browser');
  assert.match(rules.headers.get('content-type'), /text\/javascript/);
  assert.match(rules.body, /export function applyAction/);
  for (const path of ['/app.js', '/sound.js']) assert.equal((await http(path)).status, 200, `${path} is served`);
  assert.equal((await http('/r/ABCDE')).status, 200, 'room links serve the page');
  assert.equal((await http('/r/AB0DE')).status, 404, 'an invalid code in a room link is 404');
  assert.equal((await http('/nope')).status, 404, 'unknown paths are 404');
  assert.equal((await http('/', { method: 'PUT' })).status, 405, 'other methods are 405');
  assert.equal((await http('/api/rooms/ZZZZZ')).status, 404, 'unknown room is 404');
  assert.equal((await http('/api/rooms/bad!!')).status, 404, 'malformed code is 404');
  assert.equal((await http('/app.js', { method: 'POST' })).status, 404, 'POST elsewhere is 404');
  assert.equal((await http('/api/rooms/ZZZZZ/ws')).status, 426, 'the socket route needs an upgrade');
  const ghost = new Client('ZZZZZ', 'ghost');
  await assert.rejects(ghost.opened, /failed to open/, 'a socket to an unknown room is refused');
  all.pop();
});

const code = await createRoom();
assert.match(code, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{5}$/, 'room code uses the unambiguous alphabet');
const players = ['Ana', 'Bea', 'Cal', 'Dov'].map((n) => new Client(code, n));
let spectator;

await check('four players join, a fifth becomes a spectator', async () => {
  const info = JSON.parse((await http(`/api/rooms/${code}`)).body);
  assert.deepEqual(info, { exists: true, phase: 'lobby', players: [] }, 'a new room is an empty lobby');
  for (const [i, c] of players.entries()) {
    const w = await c.join(c.label);
    assert.equal(w.seat, i, `${c.label} takes seat ${i}`);
    assert.match(w.token, /^[0-9a-f-]{36}$/, 'seat token is a UUID');
  }
  assert.equal(new Set(players.map((p) => p.token)).size, 4, 'tokens are distinct');
  spectator = new Client(code, 'spectator');
  const w = await spectator.join('Eve');
  assert.deepEqual(w, { t: 'welcome', token: null, seat: null }, 'a fifth hello watches');
  const st = await spectator.next((m) => m.t === 'state', 'spectator state');
  assert.equal(st.room.you, null);
  assert.equal(st.room.seats.length, 4);
  assert.equal(st.room.spectators, 1);
  const lobbyInfo = JSON.parse((await http(`/api/rooms/${code.toLowerCase()}`)).body);
  assert.deepEqual(lobbyInfo.players.map((p) => p.name), ['Ana', 'Bea', 'Cal', 'Dov'], 'room info lists players, case-insensitive code');
  assert.ok(lobbyInfo.players.every((p) => p.connected && Object.keys(p).sort().join() === 'color,connected,name'), 'room info has no tokens');
});

await check('bad messages get errors and never break the room', async () => {
  const [ana, bea] = players;
  ana.send('not json');
  assert.match(await ana.error('garbage'), /Malformed/);
  ana.send({ t: 'fly' });
  assert.match(await ana.error('unknown type'), /Unknown message/);
  ana.send({ t: 'hello', name: 'x'.repeat(5000) });
  assert.match(await ana.error('huge'), /too large/);
  ana.send(new Uint8Array([1, 2, 3]));
  assert.match(await ana.error('binary'), /text/);
  bea.send({ t: 'start' });
  assert.match(await bea.error('non-host start'), /host/);
  ana.send({ t: 'act', action: { type: 'roll' } });
  assert.match(await ana.error('act in lobby'), /No game/);
  spectator.send({ t: 'leave' });
  assert.match(await spectator.error('spectator leave'), /seated/);
});

await check('host leaving the lobby passes host; an empty lobby stays joinable', async () => {
  const side = await createRoom();
  const [x, y] = [new Client(side, 'x'), new Client(side, 'y')];
  await x.join('Xan');
  await y.join('Yul');
  y.send({ t: 'hello', name: 'Yul' });
  assert.equal((await y.welcome()).seat, 1, 'a repeated hello keeps the seat');
  x.drain();
  y.drain();
  x.send({ t: 'leave' });
  const after = (await y.next((m) => m.t === 'state' && m.room.seats.length === 1, 'seat freed')).room;
  assert.equal(after.seats[0].name, 'Yul');
  assert.equal(after.hostSeat, 0, 'host passes to the next seat');
  assert.equal(after.you, 0);
  y.send({ t: 'leave' });
  await y.next((m) => m.t === 'state' && m.room.seats.length === 0, 'room empty');
  const z = new Client(side, 'z');
  assert.equal((await z.join('Zed')).seat, 0, 'empty lobby is joinable');
  await Promise.all([x.close(), y.close(), z.close()]);
});

async function everyoneAt(version, clients) {
  return Promise.all(clients.map((c) => c.stateAt(version)));
}

await check('host starts; wrong-turn and malformed actions are rejected', async () => {
  const [ana, bea] = players;
  ana.send({ t: 'start' });
  const views = await Promise.all([...players, spectator].map((c) => c.next((m) => m.t === 'state' && m.room.phase === 'playing', 'game start')));
  views.forEach((v, i) => assert.equal(v.room.you, i < 4 ? i : null, 'each socket sees its own seat'));
  assert.equal(views[0].room.game.turn, 0);
  bea.send({ t: 'act', action: { type: 'roll' } });
  assert.match(await bea.error('wrong turn'), /isn't your turn/);
  ana.send({ t: 'act', action: { type: 'move', faces: 'abcd', groups: [] } });
  assert.match(await ana.error('bad faces'), /Malformed move/);
  ana.send({ t: 'act', action: { type: 'move', faces: [1, 2, 3, 4], groups: [] } });
  assert.match(await ana.error('move before roll'), /Roll first/);
  ana.send({ t: 'act', action: { type: 'teleport' } });
  assert.match(await ana.error('unknown action'), /Unknown action/);
  spectator.send({ t: 'act', action: { type: 'roll' } });
  assert.match(await spectator.error('spectator act'), /seated/);
  ana.send({ t: 'start' });
  assert.match(await ana.error('second start'), /already started/);
  const newcomer = new Client(code, 'late');
  assert.equal((await newcomer.join('Late')).seat, null, 'joining mid-game watches');
  await newcomer.close();
});

await check('a waiting player nudges whoever is up; everyone hears it, nothing else changes', async () => {
  const [ana, bea] = players;
  // Presence updates (the late visitor from the last check leaving) may still arrive, so compare the game, not the version.
  const game = JSON.stringify(spectator.state.game);
  bea.send({ t: 'nudge' });
  const heard = await Promise.all([...players, spectator].map((c) => c.next((m) => m.t === 'nudge', 'nudge')));
  heard.forEach((m) => assert.deepEqual(m, { t: 'nudge', from: 1, to: 0 }));
  bea.send({ t: 'nudge' });
  assert.match(await bea.error('nudge during cooldown'), /nudge again in 1s/);
  ana.send({ t: 'nudge' });
  assert.match(await ana.error('nudging yourself'), /your turn/);
  spectator.send({ t: 'nudge' });
  assert.match(await spectator.error('spectator nudge'), /seated/);
  await sleep(1050);
  bea.send({ t: 'nudge' });
  await ana.next((m) => m.t === 'nudge', 'nudge after the cooldown');
  assert.equal(JSON.stringify(spectator.state.game), game, 'a nudge never changes the game');
  for (const c of [...players, spectator]) c.inbox = c.inbox.filter((m) => m.t !== 'nudge');
});

let reconnected = false;
let skipped = false;
let badToken = false;

async function playTurn(clients, state) {
  const { turn: seat, turnCount } = state.game;
  const actor = clients[seat];
  actor.send({ t: 'act', action: { type: 'roll' } });
  const rolled = await actor.until((r) => r.game?.turnCount === turnCount && r.game.phase === 'move', 'roll result');
  assert.equal(rolled.game.events[0].type, 'roll', 'the roll is announced');
  actor.send({ t: 'act', action: botMove(rolled.game) });
  return actor.until((r) => r.game?.turnCount === turnCount + 1, 'move result');
}

await check('reconnect, bad token, and skip work mid-game; a full game reaches over with identical state everywhere', async () => {
  let clients = [...players];
  let state = spectator.state;
  let guard = 0;
  while (state.phase !== 'over') {
    assert.ok(guard++ < 1000, 'game finishes');
    const seat = state.game.turn;

    if (!reconnected && state.game.turnCount === 5) {
      const old = clients[seat];
      const otherSeat = (seat + 1) % 4;
      clients.forEach((c) => c.drain());
      await old.close();
      const away = (await clients[otherSeat].next((m) => m.t === 'state' && m.room.seats[seat].connected === false, 'disconnect seen')).room;
      assert.equal(typeof away.seats[seat].disconnectedAt, 'number', 'away time is published');
      const back = new Client(code, `${old.label}-2`);
      const w = await back.join('', old.token);
      assert.deepEqual([w.seat, w.token], [seat, old.token], 'token reclaims the same seat');
      const seen = (await clients[otherSeat].next((m) => m.t === 'state' && m.room.seats[seat].connected, 'reconnect seen')).room;
      assert.equal(seen.seats[seat].disconnectedAt, null);
      const view = await back.next((m) => m.t === 'state', 'state after reconnect');
      assert.equal(view.room.you, seat);
      assert.deepEqual(view.room.game.players, seen.game.players, 'reconnected client gets the current game');
      clients[seat] = back;
      reconnected = true;
    }

    if (!badToken && state.game.turnCount === 7) {
      const impostor = new Client(code, 'impostor');
      const w = await impostor.join('Mal', '00000000-0000-4000-8000-000000000000');
      assert.deepEqual([w.seat, w.token], [null, null], 'a bad token does not get a seat');
      await impostor.close();
      badToken = true;
    }

    if (!skipped && state.game.turnCount === 9 && state.game.phase === 'roll') {
      const gone = clients[seat];
      const voter = clients[(seat + 1) % 4];
      clients.forEach((c) => c.drain());
      await gone.close();
      await voter.next((m) => m.t === 'state' && !m.room.seats[seat].connected, 'away seen');
      voter.send({ t: 'skip' });
      assert.match(await voter.error('early skip'), /moment to reconnect/, 'skip refused before the threshold');
      await sleep(SKIP_AFTER_MS + 100);
      const before = voter.state.version;
      voter.send({ t: 'skip' });
      const after = await voter.stateAt(before + 1);
      assert.equal(after.game.events[0].type, 'skip', 'skip allowed after the threshold');
      assert.equal(after.game.turn, (seat + 1) % 4, 'turn moves on');
      const back = new Client(code, `${gone.label}-3`);
      assert.equal((await back.join('', gone.token)).seat, seat);
      clients[seat] = back;
      skipped = true;
      state = await spectator.stateAt(Math.max(...clients.map((c) => c.state?.version ?? 0)));
      continue;
    }

    state = await playTurn(clients, state);
    state = await spectator.stateAt(state.version);
    if (state.game.turnCount !== spectator.state.game.turnCount) state = spectator.state;
  }
  assert.ok(reconnected && skipped && badToken, 'every mid-game check ran');
  assert.equal(state.game.phase, 'over');
  assert.ok(state.game.winners.length >= 1);
  await everyoneAt(state.version, [...clients, spectator]);

  const watchers = [spectator, ...clients];
  let compared = 0;
  for (const [version, view] of spectator.states) {
    if (!view.game) continue;
    const reference = JSON.stringify(view.game);
    for (const c of watchers) {
      const other = c.states.get(version);
      if (!other) continue;
      assert.equal(JSON.stringify(other.game), reference, `${c.label} sees the same game at v${version}`);
      compared++;
    }
  }
  const versions = [...spectator.states.keys()];
  assert.deepEqual(versions, versions.map((_, i) => versions[0] + i), 'the spectator saw every version in order');
  assert.ok(compared > 200, 'many versions were compared');
  players.splice(0, 4, ...clients);
});

await check('only the host rematches; seats rotate so the next player goes first', async () => {
  const [ana, bea] = players;
  const before = spectator.state;
  bea.send({ t: 'rematch' });
  assert.match(await bea.error('non-host rematch'), /host/);
  ana.send({ t: 'rematch' });
  const after = await spectator.stateAt(before.version + 1);
  assert.equal(after.phase, 'playing');
  assert.deepEqual(after.seats.map((s) => s.name), ['Bea', 'Cal', 'Dov', 'Ana']);
  assert.equal(after.seats[after.hostSeat].name, 'Ana', 'host stays with Ana');
  assert.equal(after.game.turn, 0);
  assert.equal(after.game.players[0].name, 'Bea', 'Bea goes first');
  const anaView = await ana.stateAt(after.version);
  assert.equal(anaView.you, 3, 'Ana is told her new seat');
  assert.deepEqual(anaView.game.scores, [0, 0, 0, 0]);
});

await check('no seat token ever reaches another socket', async () => {
  const tokens = new Map(all.filter((c) => c.token).map((c) => [c.token, c.label]));
  assert.ok(tokens.size >= 4);
  let messages = 0;
  for (const c of all) {
    for (const raw of c.raw) {
      messages++;
      for (const [token, owner] of tokens) {
        if (token === c.token) {
          if (raw.includes(token)) assert.equal(JSON.parse(raw).t, 'welcome', `${c.label} only sees its own token in welcome`);
        } else {
          assert.ok(!raw.includes(token), `${c.label} never sees ${owner}'s token`);
        }
      }
    }
  }
  assert.ok(messages > 500, 'checked many messages');
});

await Promise.all(all.map((c) => (c.ws.readyState === WebSocket.OPEN ? c.close() : null)));
console.log(`\n${results.length} protocol checks passed`);
