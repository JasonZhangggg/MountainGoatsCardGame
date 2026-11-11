import { MOUNTAINS, BONUSES, MAX_PLAYERS, MIN_PLAYERS, applyAction, groupTarget, score, topsHeld } from '/rules.js';
import { sfx, setSoundEnabled } from '/sound.js';
import { Board, TERRAIN, goatSvg } from '/board.js';

const $ = (id) => document.getElementById(id);
const CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{5}$/;
const LETTERS = 'ABCD';
const GROUP_COLORS = ['var(--g0)', 'var(--g1)', 'var(--g2)', 'var(--g3)'];
const NAME_KEY = 'cliffhoof:name';
const seatKey = (code) => `cliffhoof:seat:${code}`;
const HEARTBEAT_MS = 15000;

const store = {
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      if (value == null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      // Storage can be unavailable (private mode); the game still works for this visit.
    }
  },
};

const motion = matchMedia('(prefers-reduced-motion: reduce)');
const reduced = () => motion.matches;
const sleep = (ms) => new Promise((r) => setTimeout(r, reduced() ? Math.min(ms, 40) : ms));
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
};
const mountainName = (m) => MOUNTAINS[m].n;
const sum = (faces, group) => group.reduce((s, i) => s + faces[i], 0);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const listText = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

const app = {
  code: null,
  ws: null,
  token: null,
  wantName: null,
  closing: false,
  retry: 0,
  retryTimer: null,
  heartbeat: null,
  lastPong: 0,
  room: null,
  queue: [],
  playing: false,
  fresh: true,
  pending: null,
  sel: null,
  clockOffset: 0,
  tickTimer: null,
  board: null,
  leaving: false,
  celebrated: null,
  shownScores: [],
  tumble: null,
};

/* ---------- small UI helpers ---------- */

let toastTimer;
function toast(message) {
  const t = $('toast');
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 3200);
}

function announce(text) {
  const a = $('announce');
  a.textContent = '';
  requestAnimationFrame(() => (a.textContent = text));
}

function show(screen) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== screen;
  document.body.dataset.screen = screen;
}

function setNet(state) {
  $('net-status').hidden = state !== 'reconnecting';
}

const serverNow = () => Date.now() + app.clockOffset;

/* ---------- preferences ---------- */

function applySound(on) {
  setSoundEnabled(on);
  $('sound-btn').setAttribute('aria-pressed', String(on));
  $('sound-btn').setAttribute('aria-label', on ? 'Sound effects on' : 'Sound effects off');
}
applySound(store.get('cliffhoof:muted') !== '1');
$('sound-btn').addEventListener('click', () => {
  const on = $('sound-btn').getAttribute('aria-pressed') !== 'true';
  store.set('cliffhoof:muted', on ? null : '1');
  applySound(on);
  if (on) sfx.tap();
});

const THEMES = ['system', 'light', 'dark'];
function applyTheme(theme) {
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  $('theme-btn').setAttribute('aria-label', `Theme: ${theme === 'system' ? 'match system' : theme}`);
  $('theme-btn').title = $('theme-btn').getAttribute('aria-label');
}
applyTheme(THEMES.includes(store.get('cliffhoof:theme')) ? store.get('cliffhoof:theme') : 'system');
$('theme-btn').addEventListener('click', () => {
  const current = document.documentElement.dataset.theme ?? 'system';
  const next = THEMES[(THEMES.indexOf(current) + 1) % THEMES.length];
  store.set('cliffhoof:theme', next === 'system' ? null : next);
  applyTheme(next);
});

const rules = $('rules-dialog');
$('help-btn').addEventListener('click', () => rules.showModal());
$('rules-link').addEventListener('click', (e) => {
  e.preventDefault();
  rules.showModal();
});

/* ---------- routing ---------- */

function navigate(path) {
  if (location.pathname !== path) history.pushState({}, '', path);
  route();
}
window.addEventListener('popstate', route);
$('home-link').addEventListener('click', (e) => {
  e.preventDefault();
  navigate('/');
});
for (const id of ['missing-home', 'end-home']) {
  $(id).addEventListener('click', (e) => {
    e.preventDefault();
    navigate('/');
  });
}

function route() {
  const m = location.pathname.match(/^\/r\/([^/]+)\/?$/);
  if (m) {
    enterRoom(m[1].toUpperCase());
    return;
  }
  closeConnection();
  showLanding();
}

function showLanding() {
  show('landing');
  document.title = 'Cliffhoof';
  $('room-chip').hidden = true;
  $('name-input').value = store.get(NAME_KEY) ?? '';
}

function cleanName(raw) {
  return raw.replace(/\s+/g, ' ').trim().slice(0, 16);
}

$('create-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = cleanName($('name-input').value);
  if (!name) {
    toast('Pick a name first.');
    $('name-input').focus();
    return;
  }
  store.set(NAME_KEY, name);
  const btn = $('create-btn');
  btn.disabled = true;
  try {
    const res = await fetch('/api/rooms', { method: 'POST' });
    if (!res.ok) throw new Error();
    const { code } = await res.json();
    app.wantName = name;
    navigate(`/r/${code}`);
  } catch {
    toast("Couldn't create a room. Check your connection and try again.");
  } finally {
    btn.disabled = false;
  }
});

$('code-input').addEventListener('input', (e) => {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
});
$('join-code-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = $('code-input').value.trim().toUpperCase();
  if (!CODE_RE.test(code)) {
    toast('Room codes are 5 letters and numbers, like K7QXM.');
    $('code-input').focus();
    return;
  }
  const name = cleanName($('name-input').value);
  if (name) store.set(NAME_KEY, name);
  navigate(`/r/${code}`);
});

async function enterRoom(code) {
  if (app.code === code && app.ws) return;
  closeConnection();
  Object.assign(app, { code, token: store.get(seatKey(code)), room: null, queue: [], fresh: true, pending: null, sel: null, leaving: false, celebrated: null });
  $('log').replaceChildren();
  $('room-chip').textContent = `Room ${code}`;
  $('room-chip').hidden = false;
  document.title = `Room ${code} · Cliffhoof`;
  if (!CODE_RE.test(code)) {
    showMissing();
    return;
  }
  show('connecting');
  if (app.token || app.wantName) {
    connect();
    return;
  }
  let info;
  try {
    const res = await fetch(`/api/rooms/${code}`);
    if (app.code !== code) return;
    if (res.status === 404) {
      showMissing();
      return;
    }
    info = await res.json();
  } catch {
    if (app.code === code) connect();
    return;
  }
  if (info.phase === 'lobby' && info.players.length < MAX_PLAYERS) showJoin(info);
  else connect();
}

function showMissing(text) {
  closeConnection();
  show('missing');
  $('missing-text').textContent = text ?? "That room code doesn't exist, or the room closed after a day without play.";
}

function seatItem(seat, extras = []) {
  return el('li', { className: 'seat' }, goatSvg(seat.color, seat.name), el('span', { className: 'seat-name', textContent: seat.name }), ...extras);
}

function showJoin(info) {
  show('join');
  $('join-code').textContent = app.code;
  $('join-seats').replaceChildren(
    ...info.players.map((p) => seatItem(p, [el('span', { className: `dot${p.connected ? '' : ' off'}`, title: p.connected ? 'Online' : 'Offline' })])),
  );
  if (!info.players.length) $('join-seats').append(el('li', { className: 'seat empty', textContent: 'Nobody here yet. You will be the host.' }));
  $('join-name').value = store.get(NAME_KEY) ?? '';
  $('join-name').focus();
}

$('join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = cleanName($('join-name').value);
  if (!name) {
    toast('Pick a name first.');
    $('join-name').focus();
    return;
  }
  store.set(NAME_KEY, name);
  app.wantName = name;
  show('connecting');
  connect();
});
$('watch-btn').addEventListener('click', () => {
  show('connecting');
  connect();
});

/* ---------- connection ---------- */

function connect() {
  clearTimeout(app.retryTimer);
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/api/rooms/${app.code}/ws`);
  app.ws = ws;
  app.closing = false;
  ws.addEventListener('open', () => {
    if (ws !== app.ws) return;
    app.retry = 0;
    app.fresh = true;
    app.lastPong = Date.now();
    setNet('open');
    ws.send(JSON.stringify({ t: 'hello', name: app.wantName ?? '', token: app.token ?? undefined }));
    clearInterval(app.heartbeat);
    app.heartbeat = setInterval(() => {
      if (Date.now() - app.lastPong > HEARTBEAT_MS * 2.5) ws.close();
      else if (ws.readyState === WebSocket.OPEN) ws.send('ping');
    }, HEARTBEAT_MS);
  });
  ws.addEventListener('message', (e) => {
    if (ws === app.ws) onMessage(e.data);
  });
  ws.addEventListener('close', (e) => onClose(ws, e));
}

function closeConnection() {
  clearTimeout(app.retryTimer);
  clearInterval(app.heartbeat);
  clearTimeout(app.tickTimer);
  app.closing = true;
  try {
    app.ws?.close();
  } catch {
    // Already closed.
  }
  app.ws = null;
  app.code = null;
  setNet('open');
}

async function onClose(ws, e) {
  if (ws !== app.ws) return;
  clearInterval(app.heartbeat);
  app.ws = null;
  if (app.closing) return;
  if (e.code === 4000) {
    showMissing('This room closed after a day without play.');
    return;
  }
  setNet(app.room ? 'reconnecting' : 'open');
  app.retry++;
  if (app.retry >= 3 && app.retry % 3 === 0) {
    const code = app.code;
    try {
      const res = await fetch(`/api/rooms/${code}`);
      if (res.status === 404 && app.code === code) {
        showMissing();
        return;
      }
    } catch {
      // Offline; keep retrying.
    }
  }
  const delay = Math.min(8000, 300 * 2 ** app.retry) * (0.75 + Math.random() * 0.5);
  app.retryTimer = setTimeout(() => app.code && !app.ws && connect(), delay);
}

function reconnectNow() {
  if (app.code && !app.ws && !app.closing) {
    app.retry = 0;
    connect();
  }
}
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && reconnectNow());
window.addEventListener('online', reconnectNow);

function send(msg) {
  if (app.ws?.readyState !== WebSocket.OPEN) {
    toast('Not connected right now. Trying again…');
    return false;
  }
  app.ws.send(JSON.stringify(msg));
  return true;
}

function onMessage(data) {
  if (data === 'pong') {
    app.lastPong = Date.now();
    return;
  }
  let msg;
  try {
    msg = JSON.parse(data);
  } catch {
    return;
  }
  app.lastPong = Date.now();
  if (msg.t === 'welcome') {
    if (msg.token) {
      app.token = msg.token;
      store.set(seatKey(app.code), msg.token);
    } else if (app.token) {
      store.set(seatKey(app.code), null);
      app.token = null;
      toast("Your old seat isn't available any more, so you're watching.");
    } else if (app.wantName) {
      toast("The room filled up or the game started, so you're watching.");
    }
    app.wantName = null;
  } else if (msg.t === 'state') {
    app.clockOffset = msg.room.now - Date.now();
    enqueue(msg.room);
  } else if (msg.t === 'nudge') {
    onNudge(msg);
  } else if (msg.t === 'error') {
    // Mashing the nudge button can land a press just inside the server's cooldown; that is not worth an error.
    if (msg.message.startsWith('You can nudge again')) return;
    sfx.error();
    toast(msg.message);
    if (app.pending) {
      app.pending = null;
      stopTumble();
      if (app.room?.game && !app.playing) renderTurn(app.room);
    }
  }
}

/* ---------- state queue and playback ---------- */

function enqueue(room) {
  app.queue.push({ room, animate: !app.fresh });
  app.fresh = false;
  if (!app.playing) drain();
}

async function drain() {
  app.playing = true;
  document.body.dataset.busy = 'true';
  while (app.queue.length) {
    const { room, animate } = app.queue.shift();
    const prev = app.room;
    const canAnimate = animate && app.queue.length < 3 && prev?.game && room.game && room.version === prev.version + 1 && prev.phase !== 'over' && room.game.events?.length && gameKey(prev.game) !== gameKey(room.game);
    if (canAnimate) {
      try {
        await playEvents(prev, room);
      } catch (err) {
        console.warn('animation skipped', err);
      }
    } else if (prev?.game && room.game && gameKey(prev.game) !== gameKey(room.game) && room.game.events?.length && room.version === prev.version + 1) {
      logEvents(room.game.events, room.game.players);
    }
    app.room = room;
    if (app.leaving && room.you == null) {
      store.set(seatKey(room.code), null);
      navigate('/');
      break;
    }
    render(prev);
  }
  app.playing = false;
  delete document.body.dataset.busy;
  if (app.room) document.body.dataset.version = app.room.version;
}

const gameKey = (g) => `${g.turnCount}:${g.phase}:${g.dice.join('')}`;

function render(prev) {
  const room = app.room;
  if (!room) return;
  if (room.phase === 'lobby') renderLobby(room, prev);
  else renderGame(room, prev);
}

/* ---------- lobby ---------- */

function renderLobby(room, prev) {
  show('lobby');
  document.title = `Room ${room.code} · Cliffhoof`;
  const url = `${location.origin}/r/${room.code}`;
  $('lobby-code').textContent = room.code;
  $('lobby-code').setAttribute('aria-label', `Room code ${room.code.split('').join(' ')}`);
  $('invite-url').textContent = url;
  $('share-link').hidden = !navigator.share;
  const me = room.you;
  const host = room.seats[room.hostSeat];
  const items = [];
  for (let i = 0; i < MAX_PLAYERS; i++) {
    const s = room.seats[i];
    if (!s) {
      items.push(el('li', { className: 'seat empty' }, el('span', { className: 'seat-name', textContent: 'Open seat' })));
      continue;
    }
    const extras = [];
    if (i === me) extras.push(el('span', { className: 'tag', textContent: 'You' }));
    if (i === room.hostSeat) extras.push(el('span', { className: 'tag', textContent: 'Host' }));
    extras.push(el('span', { className: `dot${s.connected ? '' : ' off'}`, title: s.connected ? 'Online' : 'Offline', role: 'img', ariaLabel: s.connected ? 'online' : 'offline' }));
    const li = seatItem(s, extras);
    li.dataset.seat = i;
    items.push(li);
  }
  $('seats').replaceChildren(...items);
  $('seat-count').textContent = `(${room.seats.length}/${MAX_PLAYERS})`;
  if (prev?.phase === 'lobby' && room.seats.length > prev.seats.length) sfx.join();

  const isHost = me != null && me === room.hostSeat;
  const enough = room.seats.length >= MIN_PLAYERS;
  $('start-btn').hidden = !isHost;
  $('start-btn').disabled = !enough;
  $('start-btn').textContent = enough ? `Start game with ${room.seats.length}` : 'Start game';
  const wait = $('lobby-wait');
  if (me == null) wait.textContent = room.seats.length < MAX_PLAYERS ? 'You are watching. Take a seat to play' : 'The room is full. You are watching';
  else if (isHost) wait.textContent = enough ? '' : 'Waiting for at least one more player. Send them the link';
  else wait.textContent = `Waiting for ${host?.name ?? 'the host'} to start the game`;
  wait.hidden = !wait.textContent;
  $('lobby-join').hidden = !(me == null && room.seats.length < MAX_PLAYERS);
  if (!$('lobby-join').hidden && !$('lobby-name').value) $('lobby-name').value = store.get(NAME_KEY) ?? '';
  $('leave-btn').textContent = me == null ? 'Back to the start' : 'Leave room';
  $('lobby-note').textContent = room.spectators ? `${plural(room.spectators, 'person')} watching` : '';
}

$('copy-link').addEventListener('click', async () => {
  const url = $('invite-url').textContent;
  const btn = $('copy-link');
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    const range = document.createRange();
    range.selectNodeContents($('invite-url'));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    toast('Press Ctrl+C (or Cmd+C) to copy the selected link.');
    return;
  }
  btn.textContent = 'Copied!';
  announce('Invite link copied');
  sfx.tap();
  setTimeout(() => (btn.textContent = 'Copy invite link'), 1800);
});
$('share-link').addEventListener('click', () => {
  navigator.share?.({ title: 'Cliffhoof', text: 'Join my Cliffhoof game', url: $('invite-url').textContent }).catch(() => {});
});
$('start-btn').addEventListener('click', () => send({ t: 'start' }));
$('leave-btn').addEventListener('click', () => {
  if (app.room?.you == null) {
    navigate('/');
    return;
  }
  app.leaving = true;
  send({ t: 'leave' });
});
$('lobby-join').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = cleanName($('lobby-name').value);
  if (!name) {
    toast('Pick a name first.');
    return;
  }
  store.set(NAME_KEY, name);
  app.wantName = name;
  send({ t: 'hello', name });
});

/* ---------- game ---------- */

function ensureBoard() {
  if (!app.board) app.board = new Board($('board'));
  app.board.reduced = reduced();
  return app.board;
}

function renderGame(room, prev) {
  show('game');
  const game = room.game;
  const board = ensureBoard();
  board.sync(game, { slide: false });
  board.setActive(room.phase === 'over' ? -1 : game.turn);
  renderPlayers(room, game);
  renderStrip(room, game);
  renderBonuses(game);
  renderFinal(game, room.phase);
  renderBoardDesc(game);
  if (room.phase === 'over') {
    $('turn').hidden = true;
    board.clearPreview();
    renderEnd(room);
    document.title = `Game over · Cliffhoof`;
  } else {
    $('end').hidden = true;
    $('turn').hidden = false;
    app.celebrated = null;
    renderTurn(room);
    const mine = room.you === game.turn;
    const wasMine = prev?.game && prev.phase === 'playing' && prev.you === prev.game.turn && prev.game.turnCount === game.turnCount;
    if (mine && !wasMine && game.phase === 'roll') {
      sfx.turn();
      announce('Your turn. Roll the dice.');
      const active = document.activeElement;
      if (!active || active === document.body || $('turn').contains(active)) $('roll-btn').focus({ preventScroll: true });
    }
    document.title = mine ? '● Your turn · Cliffhoof' : `${game.players[game.turn].name}'s turn · Cliffhoof`;
  }
}

function needFor(p) {
  return Math.min(...p.tokens) + 1;
}

function renderPlayers(room, game, { pop = -1 } = {}) {
  const scores = game.players.map(score);
  const items = game.players.map((p, i) => {
    const seat = room.seats[i];
    const need = needFor(p);
    const name = el('div', { className: 'player-name' }, el('span', { textContent: p.name }));
    if (i === room.you) name.append(el('span', { className: 'tag', textContent: 'You' }));
    if (i === room.hostSeat) name.append(el('span', { className: 'tag', textContent: 'Host' }));
    if (seat) name.append(el('span', { className: `dot${seat.connected ? '' : ' off'}`, title: seat.connected ? 'Online' : 'Offline' }));
    if (seat && !seat.connected && seat.disconnectedAt) name.append(el('span', { className: 'away', textContent: `away ${awayText(seat)}` }));
    const sets = el('div', { className: 'sets' });
    const missing = [];
    MOUNTAINS.forEach((mt, m) => {
      const have = p.tokens[m] >= need;
      if (!have) missing.push(mt.n);
      const box = el('span', { className: `set-box${have ? ' have' : ''}`, textContent: mt.n, title: `${p.tokens[m]} token${p.tokens[m] === 1 ? '' : 's'} from ${mt.n}` });
      box.style.setProperty('--terrain', TERRAIN[m].bands[1]);
      box.setAttribute('aria-hidden', 'true');
      sets.append(box);
    });
    p.bonuses.forEach((b) => sets.append(el('span', { className: 'player-bonus', textContent: `+${b}` })));
    const scoreEl = el('div', { className: 'player-score' }, el('span', { textContent: scores[i] }), el('small', { textContent: 'points' }));
    scoreEl.dataset.score = scores[i];
    if (i === pop) scoreEl.classList.add('pop');
    const li = el('li', { className: `player${i === game.turn && room.phase !== 'over' ? ' turn' : ''}` }, goatSvg(p.color, p.name), name, sets, scoreEl);
    li.dataset.seat = i;
    const status = i === game.turn && room.phase !== 'over' ? ', taking their turn' : '';
    const need6 = missing.length === 6 ? 'no tokens toward a set yet' : missing.length ? `needs ${listText(missing.map(String))} for the next set` : 'set complete';
    li.setAttribute('aria-label', `${p.name}${i === room.you ? ' (you)' : ''}: ${scores[i]} points, ${need6}, ${plural(p.bonuses.length, 'bonus')}${status}`);
    return li;
  });
  $('players').replaceChildren(...items);
  app.shownScores = scores;
}

function renderStrip(room, game) {
  $('strip').replaceChildren(...game.players.map((p, i) => {
    const seat = room.seats[i];
    const item = el('div', { className: `strip-item${i === game.turn && room.phase !== 'over' ? ' turn' : ''}` }, goatSvg(p.color, p.name), el('span', { textContent: score(p) }), el('span', { className: `dot${seat?.connected ? '' : ' off'}` }));
    item.dataset.seat = i;
    return item;
  }));
}

function renderBonuses(game) {
  const taken = BONUSES.length - game.bonuses.length;
  $('bonuses').replaceChildren(...BONUSES.map((b, i) => {
    const owner = game.players.findIndex((p) => p.bonuses.includes(b));
    const chip = el('span', { className: `bonus${i < taken ? ' taken' : ''}${i === taken ? ' next' : ''}`, textContent: b });
    chip.dataset.bonus = b;
    if (owner !== -1) chip.append(goatSvg(game.players[owner].color, game.players[owner].name));
    chip.title = owner !== -1 ? `${b} points, claimed by ${game.players[owner].name}` : i === taken ? `${b} points, next to be claimed` : `${b} points`;
    return chip;
  }));
}

function renderFinal(game, phase) {
  const banner = $('final-banner');
  banner.hidden = !game.endTriggered || phase === 'over';
  if (banner.hidden) return;
  const left = game.players.length - game.turn;
  $('final-text').textContent = `Final round: ${left === 1 ? `last turn (${game.players[game.turn].name})` : `${left} turns left`}`;
}

function renderBoardDesc(game) {
  $('board-desc').textContent = MOUNTAINS.map((mt, m) => {
    const here = game.players.flatMap((p) => (p.pos[m] === 0 ? [] : [`${p.name} ${p.pos[m] === mt.height ? 'on top' : `on space ${p.pos[m]}`}`]));
    return `Mountain ${mt.n}: ${mt.height} spaces, ${plural(game.supply[m], 'token')} left. ${here.length ? listText(here) : 'Everyone at the foot'}.`;
  }).join(' ');
}

function awayText(seat) {
  const s = Math.max(0, Math.round((serverNow() - seat.disconnectedAt) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m`;
}

/* ---------- turn panel ---------- */

function selection(game) {
  const key = `${game.turnCount}:${game.dice.join('')}`;
  if (app.sel?.key !== key) app.sel = { key, faces: [...game.dice], groups: [[]], active: 0 };
  return app.sel;
}

function normalize(sel) {
  const active = sel.groups[sel.active];
  sel.groups = sel.groups.filter((g) => g.length || g === active);
  if (!sel.groups.length) sel.groups = [[]];
  sel.active = Math.max(0, sel.groups.indexOf(active));
}

function renderDice(faces, { interactive = false, groups = [], original = faces } = {}) {
  const box = $('dice');
  const focused = document.activeElement?.id;
  box.replaceChildren(...faces.map((face, i) => {
    const g = groups.findIndex((gr) => gr.includes(i));
    const die = el('button', { type: 'button', className: `die${face !== original[i] ? ' changed' : ''}${face ? '' : ' blank'}`, id: `die-${i}` });
    die.innerHTML = '<i></i>'.repeat(9);
    die.dataset.die = i;
    if (face) die.dataset.face = face;
    if (g !== -1) {
      die.dataset.group = LETTERS[g];
      die.style.setProperty('--gc', GROUP_COLORS[g]);
    }
    die.disabled = !interactive;
    die.setAttribute('aria-label', face ? `Die ${i + 1}: ${face}${face !== original[i] ? ` (changed from ${original[i]})` : ''}${g !== -1 ? `, in group ${LETTERS[g]}` : ''}` : `Die ${i + 1}`);
    if (interactive) {
      die.setAttribute('aria-pressed', String(g !== -1));
      die.addEventListener('click', () => tapDie(i));
    }
    const col = el('div', { className: 'die-col' }, die);
    return col;
  }));
  if (focused?.startsWith('die-')) $(focused)?.focus({ preventScroll: true });
}

function renderTurn(room) {
  clearTimeout(app.tickTimer);
  const game = room.game;
  const me = room.you;
  const cur = game.turn;
  const player = game.players[cur];
  const seat = room.seats[cur];
  const mine = me === cur;
  const moving = game.phase === 'move';
  $('turn-goat').replaceChildren(goatSvg(player.color, player.name));
  $('turn-title').textContent = mine ? 'Your turn' : `${player.name}'s turn`;
  let hint;
  if (mine) hint = moving ? 'Tap dice to put them in a group. Each group that adds up to 5–10 climbs that mountain.' : 'Roll four dice to start your turn.';
  else if (!seat.connected) hint = `${player.name} is away.`;
  else hint = moving ? `${player.name} is grouping the dice.` : `${player.name} is about to roll.`;
  if (me == null) hint += ' You are watching.';
  $('turn-hint').textContent = hint;

  const toggle = (id, on) => ($(id).hidden = !on);
  toggle('roll-btn', mine && !moving);
  $('roll-btn').disabled = app.pending === 'roll';
  toggle('new-group', mine && moving);
  toggle('clear-groups', mine && moving);
  toggle('confirm-btn', mine && moving);

  if (mine && moving) {
    renderSelection(room);
  } else {
    if (!app.tumble) renderDice(moving ? game.dice : [0, 0, 0, 0]);
    $('ones-note').hidden = true;
    $('groups').replaceChildren();
    $('preview-text').textContent = '';
    app.board?.clearPreview();
  }

  const canNudge = !mine && me != null && seat.connected && room.phase === 'playing';
  toggle('nudge-btn', canNudge);
  const target = `${game.turnCount}:${cur}`;
  if (nudge.target !== target) {
    nudge.target = target;
    nudge.queued = false;
    nudge.combo = 0;
    $('nudge-combo').hidden = true;
  }
  if (canNudge) {
    $('nudge-label').textContent = `Nudge ${player.name}`;
    $('nudge-btn').setAttribute('aria-label', `Nudge ${player.name} to hurry up`);
  }

  const away = !mine && me != null && !seat.connected && seat.disconnectedAt != null;
  toggle('skip-btn', away);
  if (away) {
    const left = seat.disconnectedAt + room.skipAfterMs - serverNow();
    $('skip-btn').disabled = left > 0;
    $('skip-btn').textContent = left > 0 ? `Skip ${player.name} in ${Math.ceil(left / 1000)}s` : `Skip ${player.name}'s turn`;
  }
  if (room.seats.some((s) => !s.connected && s.disconnectedAt)) {
    app.tickTimer = setTimeout(() => {
      if (app.room === room && !app.playing) {
        renderTurn(room);
        renderPlayers(room, room.game);
      }
    }, 1000);
  }
}

function renderSelection(room) {
  const game = room.game;
  const sel = selection(game);
  const focused = document.activeElement?.id;
  renderDice(sel.faces, { interactive: app.pending !== 'move', groups: sel.groups, original: game.dice });

  const ones = game.dice.flatMap((d, i) => (d === 1 ? [i] : []));
  const note = $('ones-note');
  note.hidden = ones.length < 2;
  if (ones.length >= 2) {
    note.textContent = `You rolled ${['', '', 'two', 'three', 'four'][ones.length]} 1s. One stays a 1; you can turn the other${ones.length > 2 ? 's' : ''} into any number.`;
    const cols = $('dice').children;
    ones.forEach((i, n) => {
      if (n === 0) {
        cols[i].append(el('span', { className: 'stays', textContent: 'stays 1' }));
        return;
      }
      const select = el('select', { id: `face-${i}`, ariaLabel: `Change die ${i + 1} (a 1) to` });
      for (let f = 1; f <= 6; f++) select.append(el('option', { value: f, textContent: f, selected: sel.faces[i] === f }));
      select.disabled = app.pending === 'move';
      select.addEventListener('change', () => {
        sel.faces[i] = Number(select.value);
        sfx.tap();
        renderTurn(app.room);
      });
      cols[i].append(el('label', { className: 'face-pick' }, el('span', { textContent: 'change to' }), select));
    });
  }

  $('groups').replaceChildren(...sel.groups.map((g, gi) => {
    const color = GROUP_COLORS[gi];
    const total = sum(sel.faces, g);
    const m = groupTarget(sel.faces, g);
    const detail = !g.length
      ? el('small', { textContent: gi === sel.active ? 'Tap dice to add them here' : 'Empty' })
      : el('small', {}, m === -1 ? el('span', { className: 'bad', textContent: total < 5 ? 'no mountain yet (needs 5–10)' : 'no mountain (over 10)' }) : el('span', { className: 'ok', textContent: `climbs ${mountainName(m)}` }));
    const label = g.length ? `${g.map((i) => sel.faces[i]).join(' + ')} = ${total}` : `Group ${LETTERS[gi]}`;
    const card = el('div', { className: `group${gi === sel.active ? ' active' : ''}`, role: 'button', tabIndex: 0, id: `group-${gi}` },
      el('span', { className: 'group-letter', textContent: LETTERS[gi], ariaHidden: 'true' }),
      el('span', { className: 'group-sum' }, label, detail));
    card.style.setProperty('--gc', color);
    card.dataset.group = gi;
    card.dataset.target = m === -1 ? '' : mountainName(m);
    card.setAttribute('aria-label', `Group ${LETTERS[gi]}: ${g.length ? `${label}, ${m === -1 ? 'no mountain' : `climbs ${mountainName(m)}`}` : 'empty'}${gi === sel.active ? ', selected' : ''}`);
    const pick = () => {
      sel.active = gi;
      normalize(sel);
      renderTurn(app.room);
    };
    card.addEventListener('click', pick);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        pick();
      }
    });
    if (g.length) {
      const x = el('button', { type: 'button', className: 'group-x', ariaLabel: `Remove group ${LETTERS[gi]}`, textContent: '×' });
      x.addEventListener('click', (e) => {
        e.stopPropagation();
        sel.groups.splice(gi, 1);
        sel.active = Math.max(0, Math.min(sel.active, sel.groups.length - 1));
        normalize(sel);
        sfx.untap();
        renderTurn(app.room);
      });
      card.append(x);
    }
    return card;
  }));
  if (focused?.startsWith('group-') || focused?.startsWith('face-')) $(focused)?.focus({ preventScroll: true });

  const used = new Set(sel.groups.flat());
  const active = sel.groups[sel.active];
  $('new-group').disabled = !active?.length || used.size === 4 || app.pending === 'move';
  $('clear-groups').disabled = (used.size === 0 && sel.faces.every((f, i) => f === game.dice[i])) || app.pending === 'move';

  const preview = computePreview(room, sel);
  const text = $('preview-text');
  if (preview.error) {
    text.textContent = preview.error;
    $('confirm-btn').disabled = true;
    app.board.clearPreview();
    return;
  }
  app.board.showPreview(preview.board);
  const unused = 4 - used.size;
  const parts = [...preview.lines];
  if (!preview.climbs) parts.unshift('No climbs yet.');
  if (unused) parts.push(`${plural(unused, 'die')} unused, which is fine.`.replace('dies', 'dice'));
  text.replaceChildren(...parts.flatMap((p, i) => (i ? [' ', p] : [p])));
  $('confirm-btn').disabled = app.pending === 'move';
  $('confirm-btn').textContent = preview.climbs ? 'Confirm move' : 'End turn without climbing';
}

function computePreview(room, sel) {
  const game = room.game;
  const me = room.you;
  const groups = sel.groups.filter((g) => g.length).map((g) => [...g]);
  const action = { type: 'move', faces: [...sel.faces], groups };
  let after;
  try {
    after = applyAction(game, me, action);
  } catch (err) {
    return { error: err.message };
  }
  const player = game.players[me];
  const pre = player.pos;
  const post = after.players[me].pos;
  const board = { player: me, color: player.color, name: player.name, ghosts: [], paths: [], rings: [], knocks: [], tokens: [] };
  const labels = MOUNTAINS.map(() => []);
  sel.groups.forEach((g, gi) => {
    const m = g.length ? groupTarget(action.faces, g) : -1;
    if (m !== -1) labels[m].push(LETTERS[gi]);
  });
  const lines = [];
  const tokens = MOUNTAINS.map(() => 0);
  let climbs = 0;
  for (const e of after.events) {
    if (e.type === 'climb' || e.type === 'stay') climbs++;
    if (e.type === 'token') tokens[e.mountain]++;
    if (e.type === 'knock') {
      board.knocks.push({ p: e.player, m: e.mountain });
      lines.push(el('span', {}, 'Sends ', el('b', { textContent: game.players[e.player].name }), ` back to the foot of ${mountainName(e.mountain)}.`));
    }
    if (e.type === 'empty') lines.push(`No ${mountainName(e.mountain)} tokens left to take.`);
    if (e.type === 'bonus') lines.push(el('b', { textContent: `Completes a set: +${e.points} bonus!` }));
  }
  MOUNTAINS.forEach((mt, m) => {
    const label = labels[m].join('+');
    if (post[m] !== pre[m]) {
      board.ghosts.push({ m, k: post[m], label });
      board.paths.push({ m, from: pre[m], to: post[m] });
      board.rings.push({ m, k: post[m] });
      lines.unshift(post[m] === mt.height ? `Reaches the top of ${mt.n}.` : `Climbs ${mt.n} to space ${post[m]} of ${mt.height}.`);
    } else if (labels[m].length) {
      board.rings.push({ m, k: post[m] });
    }
    if (tokens[m]) {
      board.tokens.push({ m, n: tokens[m] * mt.n });
      lines.push(el('span', {}, 'Takes ', el('b', { textContent: `+${tokens[m] * mt.n}` }), ` from ${mt.n}.`));
    }
  });
  return { action, board, lines, climbs };
}

function tapDie(i) {
  const room = app.room;
  if (!room || app.pending || app.playing) return;
  const sel = selection(room.game);
  const g = sel.groups.findIndex((gr) => gr.includes(i));
  if (g !== -1) {
    sel.groups[g] = sel.groups[g].filter((x) => x !== i);
    sfx.untap();
  } else {
    sel.groups[sel.active].push(i);
    sfx.tap();
  }
  normalize(sel);
  renderTurn(room);
}

$('new-group').addEventListener('click', () => {
  const sel = app.sel;
  if (!sel || !sel.groups[sel.active]?.length) return;
  const empty = sel.groups.findIndex((g) => !g.length);
  if (empty === -1) sel.groups.push([]);
  sel.active = empty === -1 ? sel.groups.length - 1 : empty;
  sfx.group();
  renderTurn(app.room);
});
$('clear-groups').addEventListener('click', () => {
  if (!app.room) return;
  app.sel = null;
  selection(app.room.game);
  sfx.untap();
  renderTurn(app.room);
});
$('confirm-btn').addEventListener('click', () => {
  const room = app.room;
  if (!room || app.pending || app.playing) return;
  const preview = computePreview(room, selection(room.game));
  if (preview.error) return;
  if (!send({ t: 'act', action: preview.action })) return;
  app.pending = 'move';
  sfx.confirm();
  renderTurn(room);
});
$('roll-btn').addEventListener('click', () => {
  if (!app.room || app.pending || app.playing) return;
  if (!send({ t: 'act', action: { type: 'roll' } })) return;
  app.pending = 'roll';
  $('roll-btn').disabled = true;
  startTumble();
});
$('skip-btn').addEventListener('click', () => send({ t: 'skip' }));
$('nudge-btn').addEventListener('click', () => {
  restart($('nudge-btn'), 'hit');
  if (Date.now() >= nudge.readyAt) {
    fireNudge();
  } else {
    // Presses during the cooldown queue one nudge for the moment it ends, so mashing keeps a steady beat.
    nudge.queued = true;
    sfx.tap();
  }
});
$('rematch-btn').addEventListener('click', () => send({ t: 'rematch' }));

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return;
  if (e.target.closest?.('input, select, textarea')) return;
  if (document.body.dataset.screen !== 'game') return;
  const key = e.key.toLowerCase();
  const click = (id) => {
    const b = $(id);
    if (!b.hidden && !b.disabled) {
      e.preventDefault();
      b.click();
    }
  };
  if (key === 'r') click('roll-btn');
  else if (key === 'n') click('new-group');
  else if (key === 'c') click('clear-groups');
  else if (key === 'enter' && e.target === document.body) click('confirm-btn');
  else if (['1', '2', '3', '4'].includes(key)) {
    const die = $(`die-${Number(key) - 1}`);
    if (die && !die.disabled) {
      e.preventDefault();
      die.click();
    }
  }
});

/* ---------- dice animation ---------- */

function startTumble() {
  stopTumble();
  sfx.roll();
  renderDice([1, 2, 3, 4].map(() => 1 + Math.floor(Math.random() * 6)));
  const dice = [...$('dice').querySelectorAll('.die')];
  if (reduced()) {
    app.tumble = { dice, timer: null };
    return;
  }
  dice.forEach((d, i) => d.animate(
    [
      { transform: 'translateY(0) rotateX(0) rotateZ(0)' },
      { transform: 'translateY(-16px) rotateX(200deg) rotateZ(120deg)', offset: 0.5 },
      { transform: 'translateY(0) rotateX(360deg) rotateZ(240deg)' },
    ],
    { duration: 380 + i * 40, iterations: Infinity, easing: 'ease-in-out' },
  ));
  const timer = setInterval(() => dice.forEach((d) => (d.dataset.face = 1 + Math.floor(Math.random() * 6))), 80);
  app.tumble = { dice, timer };
}

function stopTumble() {
  if (!app.tumble) return;
  clearInterval(app.tumble.timer);
  app.tumble.dice.forEach((d) => d.getAnimations().forEach((a) => a.cancel()));
  app.tumble = null;
}

async function landDice(faces) {
  stopTumble();
  renderDice(faces);
  sfx.land();
  if (reduced()) return;
  [...$('dice').querySelectorAll('.die')].forEach((d, i) => d.animate(
    [{ transform: `translateY(-22px) rotate(${i % 2 ? 30 : -30}deg) scale(1.08)` }, { transform: 'translateY(2px) rotate(0) scale(.97)', offset: 0.7 }, { transform: 'none' }],
    { duration: 380, delay: i * 50, easing: 'cubic-bezier(.3,.7,.4,1)', fill: 'backwards' },
  ));
  await sleep(450);
}

/* ---------- event playback ---------- */

function describe(events, players) {
  const name = (p) => players[p]?.name ?? '?';
  const lines = [];
  const climbs = [];
  let mover = null;
  for (const e of events) {
    if (e.type === 'roll') lines.push([e.player, `${name(e.player)} rolled ${e.dice.join(' · ')}.`]);
    if (e.type === 'ones') lines.push([e.player, `${name(e.player)} turned ${plural(e.changed.length, 'extra 1')} into ${listText(e.changed.map((c) => String(c.to)))}.`]);
    if (e.type === 'move') mover = e.player;
    if (e.type === 'climb') climbs.push(e.to === MOUNTAINS[e.mountain].height ? `to the top of ${mountainName(e.mountain)}` : `${mountainName(e.mountain)}`);
    if (e.type === 'knock') lines.push([e.by, `${name(e.by)} knocked ${name(e.player)} off the top of ${mountainName(e.mountain)}!`]);
    if (e.type === 'token') lines.push([e.player, `${name(e.player)} took a ${e.points} token.`]);
    if (e.type === 'empty') lines.push([e.player, `No ${mountainName(e.mountain)} tokens were left for ${name(e.player)}.`]);
    if (e.type === 'bonus') lines.push([e.player, `${name(e.player)} completed a set: +${e.points} bonus!`]);
    if (e.type === 'final-round') lines.push([null, 'Final round! Play finishes so everyone has the same number of turns.']);
    if (e.type === 'skip') lines.push([e.player, `${name(e.player)}'s turn was skipped.`]);
    if (e.type === 'over') lines.push([null, `Game over. ${listText(e.winners.map(name))} ${e.winners.length > 1 ? 'share the win' : 'wins'}!`]);
  }
  if (mover != null) {
    const stays = events.filter((e) => e.type === 'stay').length;
    const text = climbs.length ? `${name(mover)} climbed ${listText(climbs)}.` : stays ? `${name(mover)} held the top.` : `${name(mover)} made no climbs.`;
    lines.unshift([mover, text]);
  }
  return lines;
}

function logEvents(events, players) {
  const lines = describe(events, players);
  if (!lines.length) return;
  const log = $('log');
  for (const [p, text] of lines.reverse()) {
    const li = el('li', { textContent: text });
    if (p != null && players[p]) li.style.setProperty('--who', players[p].color);
    log.prepend(li);
  }
  while (log.children.length > 60) log.lastChild.remove();
  announce(lines.reverse().map(([, t]) => t).join(' '));
}

/* ---------- nudges ---------- */

// The server allows one nudge per second per player; the margin keeps network jitter from tripping it.
const NUDGE_EVERY_MS = 1150;
const STREAK_MS = 2600;
const nudge = { readyAt: 0, queued: false, timer: null, target: null, combo: 0, lastAt: 0, seen: new Map(), ring: null, title: null };
const pitch = (count) => Math.min(count - 1, 12);

function restart(node, cls) {
  node.classList.remove(cls);
  void node.offsetWidth;
  node.classList.add(cls);
}

const bellIcon = () => $('nudge-btn').querySelector('.bell').cloneNode(true);

function fireNudge() {
  nudge.queued = false;
  if (!send({ t: 'nudge' })) return;
  const now = Date.now();
  nudge.combo = now - nudge.lastAt < STREAK_MS ? nudge.combo + 1 : 1;
  nudge.lastAt = now;
  nudge.readyAt = now + NUDGE_EVERY_MS;
  const btn = $('nudge-btn');
  btn.style.setProperty('--cool', `${NUDGE_EVERY_MS}ms`);
  restart(btn, 'cooling');
  sfx.nudgeTap(pitch(nudge.combo));
  const badge = $('nudge-combo');
  badge.hidden = nudge.combo < 2;
  badge.textContent = `×${nudge.combo}`;
  if (nudge.combo >= 2) restart(badge, 'bump');
  sparks(btn, nudge.combo);
  clearTimeout(nudge.timer);
  nudge.timer = setTimeout(nudgeReady, NUDGE_EVERY_MS);
}

function nudgeReady() {
  if (nudge.queued) return fireNudge();
  $('nudge-btn').classList.remove('cooling');
  nudge.timer = setTimeout(() => ($('nudge-combo').hidden = true), STREAK_MS - NUDGE_EVERY_MS);
}

const SPARK_COLORS = ['#f5c518', '#e5383b', '#4389b8', '#6cbf4a'];
function sparks(from, count) {
  if (reduced()) return;
  const r = from.getBoundingClientRect();
  const n = Math.min(3 + count, 10);
  for (let i = 0; i < n; i++) {
    const s = i % 2 ? el('span', { className: 'spark dot' }) : el('span', { className: 'spark' }, bellIcon());
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 2.2;
    const dist = 50 + Math.random() * 40 + count * 4;
    s.style.cssText = `--x:${r.left + r.width / 2 - 9}px;--y:${r.top + r.height / 2 - 9}px;--dx:${Math.cos(angle) * dist}px;--dy:${Math.sin(angle) * dist}px;--rot:${(Math.random() - 0.5) * 90}deg;--c:${SPARK_COLORS[i % 4]}`;
    s.addEventListener('animationend', () => s.remove(), { once: true });
    document.body.append(s);
  }
}

function streak(key) {
  const now = Date.now();
  const prev = nudge.seen.get(key);
  const count = prev && now - prev.at < STREAK_MS ? prev.count + 1 : 1;
  nudge.seen.set(key, { count, at: now });
  return count;
}

function bubble(card, count) {
  card.querySelector('.nudge-bubble')?.remove();
  const b = el('span', { className: 'nudge-bubble', textContent: count > 1 ? `×${count}` : '' });
  b.prepend(bellIcon());
  b.setAttribute('aria-hidden', 'true');
  card.append(b);
  setTimeout(() => b.remove(), 1600);
}

function flashTitle() {
  if (nudge.title) return;
  const bell = '🔔 ';
  const strip = () => document.title.startsWith(bell) && (document.title = document.title.slice(bell.length));
  nudge.title = setInterval(() => (strip() || (document.title = bell + document.title)), 900);
  document.addEventListener('visibilitychange', function stop() {
    if (document.hidden) return;
    clearInterval(nudge.title);
    nudge.title = null;
    strip();
    document.removeEventListener('visibilitychange', stop);
  });
}

function onNudge({ from, to }) {
  // The server already checked the nudge; the board may still be animating the previous turn, so don't re-check whose turn it is here.
  const room = app.room;
  if (!room?.game) return;
  const count = streak(`${from}>${to}`);
  const name = room.game.players[from]?.name ?? 'Someone';
  const card = visibleTarget(document.querySelector(`#strip [data-seat="${to}"]`), document.querySelector(`#players [data-seat="${to}"]`));
  if (card) {
    restart(card, 'nudged');
    bubble(card, count);
  }
  if (to === room.you) {
    sfx.nudge(pitch(count));
    navigator.vibrate?.(count > 1 ? 90 : [120, 60, 120]);
    toast(count > 1 ? `${name} is nudging you ×${count}! It's your turn.` : `${name} nudged you. It's your turn!`);
    restart($('turn'), 'nudged');
    restart(document.body, 'ringing');
    clearTimeout(nudge.ring);
    nudge.ring = setTimeout(() => document.body.classList.remove('ringing'), 800);
    if (document.hidden) flashTitle();
  } else if (from !== room.you) {
    sfx.nudgeFar(pitch(count));
  }
}

function visibleTarget(...els) {
  for (const e of els) {
    if (!e) continue;
    const r = e.getBoundingClientRect();
    if (r.width && r.bottom > 0 && r.top < innerHeight) return e;
  }
  return els.find(Boolean);
}

async function fly(fromRect, target, node, { duration = 700, lift = 90 } = {}) {
  if (!target || reduced()) return;
  const to = target.getBoundingClientRect();
  const x0 = fromRect.left + fromRect.width / 2;
  const y0 = fromRect.top + fromRect.height / 2;
  const x1 = to.left + to.width / 2;
  const y1 = to.top + to.height / 2;
  const flyer = el('div', { className: 'flyer' }, node);
  document.body.append(flyer);
  const w = node.offsetWidth / 2;
  const frames = [];
  for (let i = 0; i <= 12; i++) {
    const t = i / 12;
    const x = x0 + (x1 - x0) * t - w;
    const y = y0 + (y1 - y0) * t - Math.sin(Math.PI * t) * lift - w;
    frames.push({ transform: `translate(${x}px, ${y}px) scale(${1 + Math.sin(Math.PI * t) * 0.35}) rotate(${t * 360}deg)` });
  }
  await flyer.animate(frames, { duration, easing: 'ease-in-out' }).finished.catch(() => {});
  flyer.remove();
}

function burst(target, color) {
  if (!target || reduced()) return;
  const r = target.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  for (let i = 0; i < 18; i++) {
    const dot = el('div', { className: 'burst' });
    dot.style.background = i % 3 ? color : '#f4c430';
    dot.style.left = `${cx}px`;
    dot.style.top = `${cy}px`;
    document.body.append(dot);
    const a = (i / 18) * Math.PI * 2;
    const d = 40 + Math.random() * 40;
    dot.animate([{ transform: 'translate(-50%, -50%) scale(1)', opacity: 1 }, { transform: `translate(${Math.cos(a) * d - 5}px, ${Math.sin(a) * d - 5}px) scale(.3)`, opacity: 0 }], { duration: 650, easing: 'cubic-bezier(.2,.8,.2,1)' }).finished.then(() => dot.remove());
  }
}

function scoreTargets(p) {
  return visibleTarget(document.querySelector(`#strip [data-seat="${p}"]`), document.querySelector(`#players [data-seat="${p}"] .player-score`));
}

async function playEvents(prev, room) {
  const board = ensureBoard();
  const g = structuredClone(prev.game);
  const players = room.game.players;
  const events = room.game.events;
  const self = events.some((e) => e.player === room.you && (e.type === 'move' || e.type === 'roll'));
  board.clearPreview();
  for (const e of events) {
    const p = e.player;
    switch (e.type) {
      case 'roll':
        if (!app.tumble) startTumble();
        await sleep(self ? 300 : 650);
        await landDice(e.dice);
        app.pending = null;
        break;
      case 'ones':
        renderDice(e.changed.reduce((f, c) => Object.assign([...f], { [c.die]: c.to }), g.dice), { original: g.dice });
        await sleep(self ? 100 : 500);
        break;
      case 'move':
        renderDice(e.faces, { groups: e.groups, original: g.dice });
        $('groups').replaceChildren();
        $('preview-text').textContent = '';
        await sleep(self ? 150 : 700);
        break;
      case 'climb': {
        sfx.hop();
        g.players[p].pos[e.mountain] = e.to;
        await board.hop(p, e.mountain, e.from, e.to);
        if (e.to === MOUNTAINS[e.mountain].height) board.setFlag(e.mountain, g.players[p].color, true);
        break;
      }
      case 'knock':
        sfx.knock();
        g.players[p].pos[e.mountain] = 0;
        await board.tumble(p, e.mountain, e.from);
        break;
      case 'stay':
        sfx.hop();
        await board.bounce(p, e.mountain);
        break;
      case 'token': {
        g.supply[e.mountain]--;
        g.players[p].tokens[e.mountain]++;
        board.setPile(e.mountain, g.supply[e.mountain], true);
        const coin = el('div', { className: 'coin', textContent: e.points });
        coin.style.setProperty('--terrain', TERRAIN[e.mountain].bands[1]);
        await fly(board.pileRect(e.mountain), scoreTargets(p), coin);
        sfx.coin();
        renderPlayers(room, g, { pop: p });
        renderStrip(room, g);
        break;
      }
      case 'empty':
        sfx.empty();
        await sleep(250);
        break;
      case 'bonus': {
        const chip = document.querySelector(`#bonuses [data-bonus="${e.points}"]`);
        g.bonuses.shift();
        g.players[p].bonuses.push(e.points);
        sfx.bonus();
        const coin = el('div', { className: 'coin gold', textContent: e.points });
        await fly(chip?.getBoundingClientRect() ?? board.root.getBoundingClientRect(), scoreTargets(p), coin, { duration: 900, lift: 140 });
        renderBonuses(g);
        renderPlayers(room, g, { pop: p });
        renderStrip(room, g);
        burst(scoreTargets(p), g.players[p].color);
        await sleep(300);
        break;
      }
      case 'final-round':
        g.endTriggered = true;
        sfx.horn();
        renderFinal({ ...g, turn: room.game.turn }, room.phase);
        await sleep(500);
        break;
      default:
        break;
    }
  }
  logEvents(events, players);
  await sleep(events.some((e) => e.type === 'move' || e.type === 'skip') ? 250 : 80);
}

/* ---------- end of game ---------- */

function rankOrder(game) {
  const key = (p) => [score(p), topsHeld(p), Math.max(-1, ...p.pos.map((pos, m) => (pos === MOUNTAINS[m].height ? MOUNTAINS[m].n : -1)))];
  return game.players.map((p, i) => ({ i, k: key(p) })).sort((a, b) => b.k[0] - a.k[0] || b.k[1] - a.k[1] || b.k[2] - a.k[2] || a.i - b.i);
}

function renderEnd(room) {
  const game = room.game;
  const winners = game.winners ?? [];
  const me = room.you;
  const names = winners.map((w) => game.players[w].name);
  $('end').hidden = false;
  let title;
  if (winners.includes(me)) title = winners.length > 1 ? 'You share the win!' : 'You win!';
  else title = winners.length > 1 ? `${listText(names)} share the win!` : `${names[0]} wins!`;
  $('end-title').textContent = title;
  const order = rankOrder(game);
  const top = order[0].k[0];
  const tiedOnPoints = order.filter((o) => o.k[0] === top).length > 1;
  $('end-sub').textContent = tiedOnPoints && winners.length === 1 ? 'Tied on points, decided by goats on tops.' : `After ${plural(game.turnCount / game.players.length, 'round')}.`;
  let place = 0;
  $('ranking').replaceChildren(...order.map(({ i, k }, n) => {
    if (n === 0 || k.join() !== order[n - 1].k.join()) place = n + 1;
    const p = game.players[i];
    const li = el('li', { className: `rank${winners.includes(i) ? ' winner' : ''}` },
      el('span', { className: 'rank-place', textContent: place }),
      goatSvg(p.color, p.name),
      el('span', { className: 'rank-name', textContent: `${p.name}${i === me ? ' (you)' : ''}` }),
      el('span', { className: 'rank-tops', textContent: plural(k[1], 'top') }),
      el('span', { className: 'rank-points', textContent: k[0] }));
    li.dataset.name = p.name;
    li.dataset.points = k[0];
    return li;
  }));
  const isHost = me != null && me === room.hostSeat;
  const host = room.seats[room.hostSeat];
  const hostAway = host && !host.connected && host.disconnectedAt != null && serverNow() - host.disconnectedAt >= room.skipAfterMs;
  $('rematch-btn').hidden = !(isHost || (me != null && hostAway));
  $('rematch-wait').hidden = !$('rematch-btn').hidden;
  $('rematch-wait').textContent = `Waiting for ${host?.name ?? 'the host'} to start a rematch`;
  const key = `${room.code}:${room.version}`;
  if (app.celebrated == null) {
    app.celebrated = key;
    if (winners.includes(me)) sfx.win();
    else if (me != null) sfx.lose();
    confetti(winners.map((w) => game.players[w].color));
    announce(`${title} Final scores: ${order.map(({ i, k }) => `${game.players[i].name} ${k[0]}`).join(', ')}.`);
  }
}

function confetti(colors) {
  if (reduced()) return;
  const canvas = $('confetti');
  canvas.hidden = false;
  const dpr = Math.min(2, devicePixelRatio || 1);
  canvas.width = innerWidth * dpr;
  canvas.height = innerHeight * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  const palette = [...colors, '#f4c430', '#0e9f97', '#e8590c', '#7c4dff'];
  const bits = Array.from({ length: 140 }, () => ({
    x: innerWidth / 2 + (Math.random() - 0.5) * innerWidth * 0.3,
    y: innerHeight * 0.35,
    vx: (Math.random() - 0.5) * 12,
    vy: -6 - Math.random() * 9,
    r: Math.random() * Math.PI,
    vr: (Math.random() - 0.5) * 0.3,
    w: 6 + Math.random() * 6,
    c: palette[Math.floor(Math.random() * palette.length)],
  }));
  const start = performance.now();
  const frame = (now) => {
    const t = now - start;
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    for (const b of bits) {
      b.vy += 0.28;
      b.vx *= 0.99;
      b.x += b.vx;
      b.y += b.vy;
      b.r += b.vr;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.r);
      ctx.fillStyle = b.c;
      ctx.globalAlpha = Math.max(0, 1 - t / 3000);
      ctx.fillRect(-b.w / 2, -b.w / 4, b.w, b.w / 2);
      ctx.restore();
    }
    if (t < 3000) requestAnimationFrame(frame);
    else canvas.hidden = true;
  };
  requestAnimationFrame(frame);
}

/* ---------- start ---------- */

new Board($('hero-board'), { decorative: true });
motion.addEventListener('change', () => app.board && (app.board.reduced = reduced()));
route();
