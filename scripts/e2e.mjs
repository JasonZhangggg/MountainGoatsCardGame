// Browser suite against a running server: npm run dev:test, then npm run e2e.
// Three browser contexts (desktop, phone, dark reduced-motion desktop) play a full game through the UI.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyAction, createGame, publicView, score, topsHeld, MOUNTAINS } from '../src/rules.js';
import { botMove } from '../test/bot.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const BASE = (process.argv[2] ?? 'http://localhost:8787').replace(/\/$/, '');
const SHOTS = process.env.SHOTS ?? join(tmpdir(), 'cliffhoof-shots');
await mkdir(SHOTS, { recursive: true });

const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } : undefined;
const browser = await chromium.launch({ proxy });
const errors = [];
const started = Date.now();
const step = (text) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${text}`);

async function player(label, options) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...options });
  const page = await context.newPage();
  page.on('console', (m) => m.type() === 'error' && errors.push(`${label}: ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  return { label, context, page, phone: Boolean(options.isMobile) };
}

const ana = await player('Ana', { viewport: { width: 1280, height: 860 } });
const bea = await player('Bea', { viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const cal = await player('Cal', { viewport: { width: 1100, height: 820 }, reducedMotion: 'reduce', colorScheme: 'dark' });
const seats = [ana, bea, cal];
await ana.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });

const press = (who, selector) => (who.phone ? who.page.tap(selector) : who.page.click(selector));
const overflow = (who) => who.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const shot = (who, name) => who.page.screenshot({ path: `${SHOTS}/${name}.png` });

async function idle(who, version) {
  await who.page.waitForFunction((v) => Number(document.body.dataset.version) >= v && !document.body.dataset.busy, version, { timeout: 20000 });
}

class Observer {
  constructor(code) {
    this.ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/api/rooms/${code}/ws`);
    this.waiters = [];
    this.ws.addEventListener('open', () => this.ws.send(JSON.stringify({ t: 'hello' })));
    this.ws.addEventListener('message', ({ data }) => {
      const msg = JSON.parse(data);
      if (msg.t !== 'state') return;
      this.state = msg.room;
      this.waiters = this.waiters.filter((w) => !w());
    });
  }

  until(pred, what, ms = 20000) {
    if (this.state && pred(this.state)) return Promise.resolve(this.state);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`observer timed out waiting for ${what}`)), ms);
      this.waiters.push(() => {
        if (!pred(this.state)) return false;
        clearTimeout(timer);
        resolve(this.state);
        return true;
      });
    });
  }
}

step('landing');
await ana.page.goto(BASE);
await ana.page.waitForSelector('#landing:not([hidden]) #hero-board svg');
await ana.page.evaluate(() => document.fonts.ready);
await shot(ana, 'landing-desktop');
await bea.page.goto(BASE);
assert.equal(await overflow(bea), 0, 'landing has no horizontal overflow on a phone');
await shot(bea, 'landing-phone');

step('create and join');
await ana.page.fill('#name-input', 'Ana');
await ana.page.click('#create-btn');
await ana.page.waitForSelector('#lobby:not([hidden])');
const code = (await ana.page.textContent('#lobby-code')).trim();
assert.match(code, /^[A-Z2-9]{5}$/, 'lobby shows the room code');
assert.equal(new URL(ana.page.url()).pathname, `/r/${code}`, 'the address bar holds the invite link');

await bea.page.goto(`${BASE}/r/${code}`);
await bea.page.waitForSelector('#join:not([hidden])');
await bea.page.fill('#join-name', 'Bea');
await press(bea, '#join-submit');
await bea.page.waitForSelector('#lobby:not([hidden])');

await cal.page.goto(BASE);
await cal.page.fill('#name-input', 'Cal');
await cal.page.fill('#code-input', code.toLowerCase());
await cal.page.click('#join-btn');
await cal.page.waitForSelector('#join:not([hidden])');
assert.equal(await cal.page.inputValue('#join-name'), 'Cal', 'the join form remembers the name');
await cal.page.click('#join-submit');
await cal.page.waitForSelector('#lobby:not([hidden])');

const dee = await player('Dee', { viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true });
await dee.page.goto(`${BASE}/r/${code}`);
await dee.page.fill('#join-name', 'Dee');
await press(dee, '#join-submit');
await ana.page.waitForFunction(() => document.querySelectorAll('#seats [data-seat]').length === 4);
await press(dee, '#leave-btn');
await dee.page.waitForSelector('#landing:not([hidden])');
assert.equal(new URL(dee.page.url()).pathname, '/', 'leaving the lobby returns to the start');
await dee.context.close();
await ana.page.waitForFunction(() => document.querySelectorAll('#seats [data-seat]').length === 3);
assert.equal(await ana.page.isEnabled('#start-btn'), true, 'host can start with three players');
assert.equal(await bea.page.isVisible('#start-btn'), false, 'only the host sees Start');
assert.match(await bea.page.textContent('#lobby-wait'), /Waiting for Ana to start/);
await ana.page.click('#copy-link');
await ana.page.waitForFunction(() => document.querySelector('#copy-link').textContent === 'Copied!');
assert.equal(await ana.page.evaluate(() => navigator.clipboard.readText()), `${BASE}/r/${code}`, 'copied the invite link');
assert.equal(await overflow(bea), 0, 'lobby fits a phone');
await shot(ana, 'lobby-desktop');
await shot(bea, 'lobby-phone');

step('start');
await ana.page.click('#start-btn');
for (const s of seats) await s.page.waitForSelector('#game:not([hidden])');
const observer = new Observer(code);
let state = await observer.until((r) => r.phase === 'playing', 'game start');

let reloaded = false;
let nudged = false;
let skipped = false;
let watched = false;
let onesChecked = 0;
let keyboardTurn = false;
let previews = 0;
const shotsTaken = new Set();

async function scoresOn(who) {
  return who.page.$$eval('#players [data-seat] [data-score]', (els) => els.map((e) => Number(e.dataset.score)));
}

async function checkScores(version) {
  for (const s of seats) {
    await idle(s, version);
    assert.deepEqual(await scoresOn(s), state.game.scores, `${s.label} shows the same scores at v${version}`);
  }
}

while (state.phase === 'playing') {
  const { turn, turnCount } = state.game;
  const who = seats[turn];
  await checkScores(state.version);

  if (!nudged && turnCount === 1) {
    step('Ana mashes the nudge button at Bea');
    await idle(ana, state.version);
    assert.match(await ana.page.textContent('#nudge-btn'), /Nudge Bea/);
    assert.equal(await bea.page.isVisible('#nudge-btn'), false, 'the player who is up has no nudge button');
    assert.equal(await cal.page.isVisible('#nudge-btn'), true, 'every waiting player can nudge');
    for (let i = 0; i < 5; i++) await ana.page.click('#nudge-btn');
    // Mashed presses queue into one nudge per cooldown, so the streak shows on both ends.
    await bea.page.waitForFunction(() => /Ana is nudging you ×[2-9]/.test(document.querySelector('#toast').textContent), null, { timeout: 8000 });
    await ana.page.waitForFunction(() => /^×[2-9]$/.test(document.querySelector('#nudge-combo').textContent) && !document.querySelector('#nudge-combo').hidden, null, { timeout: 8000 });
    nudged = true;
  }

  if (!reloaded && turnCount === 4) {
    step(`reload ${bea.label}'s page mid-game`);
    await bea.page.reload();
    await bea.page.waitForSelector('#game:not([hidden])');
    state = await observer.until((r) => r.seats[1].connected && r.version > state.version, 'Bea back');
    await idle(bea, state.version);
    assert.match(await bea.page.textContent('#players [data-seat="1"]'), /You/, 'Bea keeps her seat after a reload');
    reloaded = true;
    continue;
  }

  if (!watched && turnCount === 2) {
    step('a late visitor watches');
    const eve = await player('Eve', { viewport: { width: 1024, height: 768 } });
    await eve.page.goto(`${BASE}/r/${code}`);
    await eve.page.waitForSelector('#game:not([hidden])');
    assert.match(await eve.page.textContent('#turn-hint'), /You are watching/, 'a visitor mid-game watches');
    assert.equal(await eve.page.locator('#players .tag', { hasText: 'You' }).count(), 0, 'the visitor has no seat');
    await eve.context.close();
    state = await observer.until((r) => r.spectators === 1 && r.version > state.version, 'visitor gone');
    watched = true;
    continue;
  }

  if (!skipped && who === cal && turnCount >= 9) {
    step('Cal drops out and gets skipped');
    await cal.page.close();
    await observer.until((r) => !r.seats[2].connected, 'Cal away');
    await ana.page.waitForSelector('#skip-btn:not([hidden])');
    assert.match(await ana.page.textContent('#skip-btn'), /Skip Cal in \d+s/, 'skip counts down first');
    await ana.page.waitForFunction(() => !document.querySelector('#skip-btn').disabled, null, { timeout: observer.state.skipAfterMs + 10000 });
    assert.equal(await ana.page.textContent('#skip-btn'), "Skip Cal's turn");
    await ana.page.click('#skip-btn');
    state = await observer.until((r) => r.game.turnCount === turnCount + 1, 'skip');
    assert.equal(state.game.events[0].type, 'skip', 'the turn was skipped');
    cal.page = await cal.context.newPage();
    cal.page.on('console', (m) => m.type() === 'error' && errors.push(`Cal: ${m.text()}`));
    cal.page.on('pageerror', (e) => errors.push(`Cal: ${e.message}`));
    await cal.page.goto(`${BASE}/r/${code}`);
    await cal.page.waitForSelector('#game:not([hidden])');
    state = await observer.until((r) => r.seats[2].connected, 'Cal back');
    assert.match(await cal.page.textContent('#players [data-seat="2"]'), /You/, 'reopening the link reclaims the seat');
    skipped = true;
    continue;
  }

  const useKeyboard = !keyboardTurn && who === cal && turnCount > 2;
  if (useKeyboard) {
    await cal.page.locator('body').focus();
    await cal.page.keyboard.press('r');
  } else {
    await press(who, '#roll-btn');
  }
  state = await observer.until((r) => r.game.turnCount === turnCount && r.game.phase === 'move', 'roll');
  await idle(who, state.version);
  const dice = state.game.dice;
  const move = botMove(state.game);
  const keyboardOk = useKeyboard && move.faces.every((f, i) => f === dice[i]);

  const ones = dice.flatMap((d, i) => (d === 1 ? [i] : []));
  if (ones.length >= 2) {
    assert.equal(await who.page.locator(`#face-${ones[0]}`).count(), 0, 'one 1 always stays');
    const i = ones[1];
    await who.page.selectOption(`#face-${i}`, '6');
    assert.equal(await who.page.getAttribute(`#die-${i}`, 'data-face'), '6', 'the converted die shows its new face');
    assert.match(await who.page.getAttribute(`#die-${i}`, 'class'), /changed/);
    await who.page.selectOption(`#face-${i}`, '1');
    onesChecked++;
  } else {
    assert.equal(await who.page.locator('#dice select').count(), 0, 'no face controls without two 1s');
  }
  for (const [i, f] of move.faces.entries()) {
    if (f !== dice[i]) await who.page.selectOption(`#face-${i}`, String(f));
  }
  for (const [gi, group] of move.groups.entries()) {
    if (gi > 0) {
      if (keyboardOk) await who.page.keyboard.press('n');
      else await press(who, '#new-group');
    }
    for (const d of group) {
      if (keyboardOk) await who.page.keyboard.press(String(d + 1));
      else await press(who, `#die-${d}`);
    }
  }
  const targets = await who.page.$$eval('#groups [data-group]', (els) => els.map((e) => e.dataset.target));
  assert.deepEqual(targets.filter(Boolean).map(Number), move.groups.map((g) => g.reduce((s, d) => s + move.faces[d], 0)), 'each group card names the mountain it climbs');

  const before = state.game.players[turn].pos;
  const expected = applyAction(state.game, turn, move);
  const ghosts = await who.page.$$eval('[data-ghost]', (els) => els.map((e) => [Number(e.dataset.m), Number(e.dataset.space)]));
  const predicted = MOUNTAINS.flatMap((_, m) => (expected.players[turn].pos[m] !== before[m] ? [[m, expected.players[turn].pos[m]]] : []));
  assert.deepEqual(ghosts.sort(), predicted.sort(), 'ghost goats sit where the move will land');
  if (ghosts.length) previews++;

  const shotName = { Ana: 'game-desktop', Bea: 'game-phone', Cal: 'game-dark-reduced-motion' }[who.label];
  if (!shotsTaken.has(shotName) && turnCount >= 6 && ghosts.length) {
    if (who.phone) await who.page.evaluate(() => scrollTo(0, 0));
    await shot(who, shotName);
    if (who.phone) {
      assert.equal(await overflow(who), 0, 'game screen fits a phone');
      await who.page.screenshot({ path: `${SHOTS}/game-phone-full.png`, fullPage: true });
    }
    shotsTaken.add(shotName);
  }

  if (keyboardOk) {
    await who.page.locator('body').focus();
    await who.page.keyboard.press('Enter');
    keyboardTurn = true;
  } else {
    await press(who, '#confirm-btn');
  }
  state = await observer.until((r) => r.game.turnCount === turnCount + 1, 'move result');
  const after = state.game.players[turn].pos;
  for (const [m, k] of ghosts) assert.equal(after[m], k, `the result matches the preview on mountain ${MOUNTAINS[m].n}`);
  MOUNTAINS.forEach((_, m) => ghosts.some(([gm]) => gm === m) || assert.equal(after[m], before[m], 'mountains without a ghost did not move'));
  if (state.game.turnCount % 9 === 0) step(`turn ${state.game.turnCount}, scores ${state.game.scores.join('/')}`);
}

step('game over');
assert.equal(state.phase, 'over');
for (const s of seats) await idle(s, state.version);
const order = state.game.players
  .map((p, i) => ({ name: p.name, points: score(p), tops: topsHeld(p), i }))
  .sort((a, b) => b.points - a.points || b.tops - a.tops || a.i - b.i);
const winners = state.game.winners.map((i) => state.game.players[i].name);
for (const s of seats) {
  assert.equal(await s.page.isVisible('#end'), true, `${s.label} sees the end screen`);
  const ranking = await s.page.$$eval('#ranking .rank', (els) => els.map((e) => ({ name: e.dataset.name, points: Number(e.dataset.points) })));
  assert.deepEqual(ranking.map((r) => r.points), order.map((o) => o.points), `${s.label}'s ranking points match`);
  assert.deepEqual(new Set(ranking.slice(0, winners.length).map((r) => r.name)), new Set(winners), `${s.label}'s ranking starts with the winners`);
  const title = await s.page.textContent('#end-title');
  assert.ok(winners.includes(s.label) ? /You/.test(title) : winners.some((w) => title.includes(w)), `${s.label}'s title names the winner`);
}
assert.equal(await ana.page.isVisible('#rematch-btn'), true, 'host can rematch');
assert.match(await bea.page.textContent('#rematch-wait'), /Waiting for Ana/, 'others see who can rematch');
assert.equal(await overflow(bea), 0, 'end screen fits a phone');
await ana.page.waitForTimeout(1200);
await shot(ana, 'end-desktop');
await shot(bea, 'end-phone');

step('rematch');
await ana.page.click('#rematch-btn');
state = await observer.until((r) => r.phase === 'playing', 'rematch');
for (const s of seats) await idle(s, state.version);
assert.equal(state.game.players[0].name, 'Bea', 'the next player goes first in the rematch');
assert.equal(await bea.page.textContent('#turn-title'), 'Your turn');
assert.equal(await ana.page.textContent('#turn-title'), "Bea's turn");
assert.deepEqual(await scoresOn(cal), [0, 0, 0]);

assert.ok(reloaded && skipped && watched, 'reload, skip, and visitor checks ran');
assert.ok(keyboardTurn, 'one turn was played with the keyboard');
assert.ok(onesChecked > 0, 'the 1s control was exercised');
assert.ok(previews > 5, 'many previews were checked');
assert.ok(shotsTaken.has('game-desktop') && shotsTaken.has('game-phone'), 'mid-game screenshots taken');

step('rare events play back: knock, token, last bonus, final round');
{
  const game = createGame([{ name: 'Ana', color: '#f5c518' }, { name: 'Bea', color: '#f4f1e8' }], 3);
  Object.assign(game, { bonuses: [6], phase: 'move', dice: [5, 5, 1, 1] });
  game.players[0].tokens = [1, 1, 1, 1, 1, 0];
  game.players[0].pos = [0, 0, 0, 0, 0, 1];
  game.players[1].pos = [0, 0, 0, 0, 0, 2];
  const after = applyAction(game, 0, { type: 'move', faces: [5, 5, 1, 1], groups: [[0, 1]] });
  assert.deepEqual(after.events.map((e) => e.type), ['move', 'climb', 'knock', 'token', 'bonus', 'final-round']);
  const seatsView = game.players.map(({ name, color }) => ({ name, color, connected: true, disconnectedAt: null }));
  const view = (version, g) => ({ code: 'ABCDE', phase: 'playing', version, hostSeat: 0, you: 1, seats: seatsView, game: publicView(g), skipAfterMs: 20000, spectators: 0, now: Date.now() });
  const script = [{ t: 'welcome', token: 'fake', seat: 1 }, { t: 'state', room: view(1, game) }, { t: 'state', room: view(2, after) }];
  const fake = await player('Fake', { viewport: { width: 1280, height: 860 } });
  // A scripted socket lets the real page play events that a random game rarely produces.
  await fake.page.addInitScript((messages) => {
    localStorage.setItem('cliffhoof:seat:ABCDE', 'fake');
    window.WebSocket = class {
      static OPEN = 1;
      constructor() {
        this.readyState = 1;
        this.handlers = {};
        setTimeout(() => {
          this.handlers.open?.({});
          messages.forEach((m, i) => setTimeout(() => this.handlers.message?.({ data: JSON.stringify(m) }), 300 + i * 400));
        }, 50);
      }
      addEventListener(type, fn) { this.handlers[type] = fn; }
      send() {}
      close() {}
    };
  }, script);
  await fake.page.goto(`${BASE}/r/ABCDE`);
  await idle(fake, 2);
  assert.match(await fake.page.getAttribute('#bonuses [data-bonus="6"]', 'class'), /taken/, 'the bonus chip is claimed');
  assert.equal(await fake.page.getAttribute('#players [data-seat="0"] [data-score]', 'data-score'), String(score(after.players[0])), 'the score includes token and bonus');
  assert.equal(await fake.page.isVisible('#final-banner'), true, 'the final round banner shows');
  const log = await fake.page.$$eval('#log li', (items) => items.map((li) => li.textContent).join(' | '));
  assert.match(log, /knocked Bea off the top of 10/);
  assert.match(log, /\+6 bonus/);
  assert.equal(await fake.page.getAttribute('.goat[data-player="1"][data-m="5"]', 'data-space'), '0', 'the knocked goat is back at the foot');
}

assert.deepEqual(errors, [], 'no console errors');
observer.ws.close();
await browser.close();
step(`passed: ${state.game.players.length} players, full game played, ones checked ${onesChecked}x, ${previews} previews matched; screenshots in ${SHOTS}`);
