import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { newGame, isConsistentState, HUMAN, RIVAL } from '../public/game.js';

const { chromium, devices } = createRequire(import.meta.url)('playwright');
const url = process.argv[2] ?? 'http://localhost:8787/';
const shots = process.argv[3] ?? '.';
const only = process.argv[4];

const browser = await chromium.launch();
const errors = [];
const results = [];

function scenario({ mine, theirs, myCards, rivalCards, turn = HUMAN, seed = 11 }) {
  const s = newGame(seed);
  s.turn = turn;
  s.players[HUMAN].goats = mine;
  s.players[RIVAL].goats = theirs;
  const take = (type) => s.deck.splice(s.deck.findIndex((c) => c.type === type), 1)[0];
  for (const [p, types] of [[HUMAN, myCards], [RIVAL, rivalCards]]) {
    if (!types) continue;
    s.deck.push(...s.players[p].hand);
    s.players[p].hand = types.map(take);
  }
  assert.ok(isConsistentState(s), 'scenario is a legal game state');
  return JSON.stringify({ state: s, log: [] });
}

async function open(options) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const tag = options.label;
  page.on('pageerror', (e) => errors.push(`${tag}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`${tag}: ${m.text()}`));
  const res = await page.goto(url);
  assert.equal(res.status(), 200);
  return { context, page };
}

async function load(page, save, prefs) {
  await page.evaluate(([s, p]) => {
    localStorage.setItem('cliffhoof:v1', s);
    if (p) localStorage.setItem('cliffhoof:prefs', p);
  }, [save, prefs]);
  await page.reload();
  await page.waitForSelector('.card');
}

const isOpen = (page, id) => page.locator(`#${id}`).evaluate((d) => d.open);
const waitHumanTurn = (page, timeout = 8000) =>
  page.waitForFunction(() => document.getElementById('end').open || !document.querySelector('#hand .card')?.disabled, null, { timeout });
const waitTurnPassed = (page) =>
  page.waitForFunction(() => document.getElementById('end').open || /Rival's turn|won/.test(document.getElementById('status').textContent));
const goatsOn = (page, pos) => page.$$eval(`.ledge[data-pos="${pos}"] .goat`, (gs) => gs.map((g) => g.dataset.key));
const focusKey = (page) => page.evaluate(() => document.activeElement?.dataset?.focus ?? document.activeElement?.id ?? document.activeElement?.tagName);

async function cardByName(page, name) {
  const cards = page.locator('#hand .card');
  for (let i = 0; i < await cards.count(); i++) if ((await cards.nth(i).locator('.name').textContent()) === name) return cards.nth(i);
  throw new Error(`no ${name} card in hand`);
}

async function checkBoard(page) {
  const narrow = await page.$$eval('.ledge.narrow', (ls) => ls.map((l) => l.querySelectorAll('.goat').length));
  assert.ok(narrow.every((n) => n <= 1), 'narrow ledges show at most one goat');
  assert.equal(await page.locator('.goat').count(), 6, 'six goats always on the board');
}

async function playGame(page, mode) {
  for (let turn = 0; turn < 120; turn++) {
    await waitHumanTurn(page, 10000);
    if (await isOpen(page, 'end')) return page.locator('#end-title').textContent();
    const cards = page.locator('#hand .card');
    let played = false;
    for (let i = 0; i < await cards.count() && !played; i++) {
      if (mode === 'touch') await cards.nth(i).tap(); else await cards.nth(i).click();
      const targets = page.locator('.goat.target');
      if (await targets.count()) {
        if (mode === 'touch') {
          await targets.first().tap();
          await targets.first().tap();
        } else {
          await targets.first().click();
        }
        played = true;
      } else if (mode === 'touch') {
        await cards.nth(i).tap();
      } else {
        await cards.nth(i).click();
      }
    }
    if (!played) {
      await cards.first().click();
      await page.locator('#discard-btn').click();
    }
    try {
      await waitTurnPassed(page);
    } catch (e) {
      await page.screenshot({ path: `${shots}/stalled.png` });
      const why = await page.evaluate(() => ({
        status: document.getElementById('status').textContent,
        hint: document.getElementById('hint').textContent,
        selected: document.querySelectorAll('#hand .card.selected').length,
        enabled: document.querySelectorAll('#hand .card:not(:disabled)').length,
        targets: document.querySelectorAll('.goat.target').length,
        log: document.querySelector('#log li')?.textContent,
      }));
      throw new Error(`turn did not pass after the ${played ? 'play' : 'discard'}: ${JSON.stringify(why)}`);
    }
    await checkBoard(page);
  }
  throw new Error('game did not finish within 120 human turns');
}

const desktop = { label: 'desktop', viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 };
const phone = { label: 'phone', ...devices['iPhone 13'] };

const tests = {
  async 'first visit shows rules, then a fresh board'() {
    const { context, page } = await open(desktop);
    assert.ok(await isOpen(page, 'rules'), 'rules open on first visit');
    await page.screenshot({ path: `${shots}/desktop-rules.png` });
    await page.locator('#rules button[type=submit]').click();
    assert.deepEqual((await goatsOn(page, 0)).length, 6, 'all goats start in the meadow');
    assert.equal(await page.locator('#hand .card').count(), 4, 'four cards in hand');
    assert.match(await page.locator('#hint').textContent(), /Pick a card/);
    assert.match(await page.locator('#status').textContent(), /Your turn/);
    await page.reload();
    assert.ok(!(await isOpen(page, 'rules')), 'returning visitors skip the rules');
    await page.locator('#rules-btn').click();
    assert.ok(await isOpen(page, 'rules'), 'How to play reopens the rules');
    await context.close();
  },

  async 'selecting, previewing, deselecting'() {
    const { context, page } = await open(desktop);
    await load(page, scenario({ mine: [0, 0, 1], theirs: [4, 0, 0], myCards: ['climb3', 'climb2', 'leap', 'rockslide'] }));
    const climb3 = await cardByName(page, 'Climb 3');
    await climb3.click();
    assert.equal(await climb3.getAttribute('aria-pressed'), 'true');
    assert.match(await page.locator('#hint').textContent(), /Climb 3: pick a glowing goat to move it up 3/);
    assert.equal(await page.locator('.goat.target').count(), 3, 'all three of my goats can climb 3');
    assert.equal(await page.locator('.goat.rival.target').count(), 0, 'rival goats are not climb targets');
    await page.locator('.goat[data-key="0-2"]').hover();
    assert.equal(await page.locator('.ledge.preview').getAttribute('data-pos'), '4', 'ghost lands on ledge 4');
    assert.equal(await page.locator('.ghost-goat').count(), 1);
    assert.equal(await page.locator('.goat.will-hit').getAttribute('data-key'), '1-0', 'rival goat on 4 is marked for a headbutt');
    assert.match(await page.locator('#hint').textContent(), /Headbutts rival goat 1 down to ledge 2.*Click to play/);
    await page.screenshot({ path: `${shots}/desktop-preview-headbutt.png` });
    await page.mouse.move(5, 5);
    assert.equal(await page.locator('.ghost-goat').count(), 0, 'moving away clears the preview');
    assert.match(await page.locator('#hint').textContent(), /Climb 3:/);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#hand .card.selected').count(), 0, 'Escape deselects the card');
    assert.equal(await page.locator('.goat.target').count(), 0);
    assert.ok(await page.locator('#discard-btn').isDisabled(), 'discard needs a selected card');
    const slide = await cardByName(page, 'Rockslide');
    await slide.click();
    assert.equal(await page.locator('.goat.target').count(), 1, 'rockslide targets the rival goat on a narrow ledge');
    assert.equal(await page.locator('.goat.target').getAttribute('data-key'), '1-0');
    await page.locator('.goat.target').hover();
    assert.equal(await page.locator('.ledge.preview').getAttribute('data-pos'), '0', 'knocked to 1, finds my goat there, slides to the meadow');
    await context.close();
  },

  async 'headbutt plays out with animation, effects, log, and redraw'() {
    const { context, page } = await open(desktop);
    await load(page, scenario({ mine: [0, 0, 1], theirs: [4, 0, 0], myCards: ['climb3', 'climb2', 'climb1', 'climb4'], rivalCards: ['climb1', 'climb1', 'climb1', 'climb1'] }));
    await (await cardByName(page, 'Climb 3')).click();
    await page.locator('.goat[data-key="0-2"]').click();
    await page.waitForFunction(() => document.querySelector('.goat[data-key="0-2"]')?.closest('.ledge').dataset.pos === '4');
    const animating = await page.$$eval('.goat', (gs) => gs.filter((g) => g.getAnimations().length).map((g) => g.dataset.key).sort());
    assert.deepEqual(animating, ['0-2', '1-0'], 'mover hops and victim tumbles');
    assert.ok(await page.locator('#fx span').count() > 0, 'impact effects spawn');
    assert.deepEqual(await goatsOn(page, 2), ['1-0'], 'rival goat knocked from 4 to 2');
    assert.equal(await page.locator('#hand .card.dealt').count(), 1, 'one new card is dealt in');
    assert.match(await page.locator('#log li').nth(0).textContent(), /Headbutt! The rival's goat 1 was knocked down to ledge 2/);
    assert.match(await page.locator('#log li').nth(1).textContent(), /You played Climb 3\. Goat 3 climbed from ledge 1 to ledge 4/);
    assert.match(await page.locator('#status').textContent(), /Rival's turn/);
    await page.screenshot({ path: `${shots}/desktop-headbutt.png` });
    await page.waitForSelector('.reveal');
    assert.match(await page.locator('.reveal').textContent(), /Rival playsClimb 1/);
    await page.screenshot({ path: `${shots}/desktop-reveal.png` });
    await waitHumanTurn(page);
    await page.waitForFunction(() => !document.querySelector('.reveal'), null, { timeout: 1000 });
    assert.match(await page.locator('#log li').nth(0).textContent(), /^Rival played Climb 1/);
    await context.close();
  },

  async 'rockslide drops rocks and knocks the goat down 3'() {
    const { context, page } = await open(desktop);
    await load(page, scenario({ mine: [0, 0, 0], theirs: [5, 0, 0], myCards: ['rockslide', 'climb1', 'climb1', 'climb1'] }));
    await (await cardByName(page, 'Rockslide')).click();
    await page.locator('.goat.target').click();
    await page.waitForFunction(() => document.querySelector('.goat[data-key="1-0"]')?.closest('.ledge').dataset.pos === '2');
    assert.ok(await page.$$eval('#fx span', (s) => s.some((x) => x.textContent === '🪨')), 'rocks fall');
    assert.match(await page.locator('#log li').nth(0).textContent(), /Rockslide.*tumbled from ledge 5 to ledge 2/);
    await context.close();
  },

  async 'discarding a card'() {
    const { context, page } = await open(desktop);
    await load(page, scenario({ mine: [0, 0, 0], theirs: [3, 0, 0], myCards: ['rockslide', 'climb2', 'climb1', 'climb1'] }));
    await (await cardByName(page, 'Rockslide')).click();
    assert.match(await page.locator('#hint').textContent(), /Rockslide can't be used right now/, 'unusable card explains itself');
    assert.equal(await page.locator('.goat.target').count(), 0);
    await page.locator('#discard-btn').click();
    await waitTurnPassed(page);
    assert.match(await page.locator('#log li').nth(0).textContent(), /You discarded Rockslide/);
    assert.match(await page.locator('#scores').textContent(), /Discard Rockslide/);
    await context.close();
  },

  async 'winning shows the end screen and play again resets'() {
    const { context, page } = await open(desktop);
    await load(page, scenario({ mine: [10, 10, 8], theirs: [0, 0, 0], myCards: ['climb2', 'climb1', 'climb1', 'climb1'] }));
    await (await cardByName(page, 'Climb 2')).click();
    await page.locator('.goat[data-key="0-2"]').hover();
    assert.match(await page.locator('#hint').textContent(), /That wins the game/);
    await page.locator('.goat[data-key="0-2"]').click();
    await page.waitForFunction(() => document.getElementById('end').open, null, { timeout: 5000 });
    assert.equal(await page.locator('#end-title').textContent(), 'King of the crag!');
    assert.match(await page.locator('#status').textContent(), /You won/);
    await page.screenshot({ path: `${shots}/desktop-win.png` });
    await page.locator('#again-btn').click();
    await page.waitForFunction(() => document.querySelectorAll('.ledge.meadow .goat').length === 6);
    assert.ok(!(await isOpen(page, 'end')));
    await context.close();
  },

  async 'losing shows the end screen and the board stays viewable'() {
    const { context, page } = await open(desktop);
    await load(page, scenario({ mine: [0, 0, 0], theirs: [10, 10, 9], myCards: ['climb1', 'climb1', 'climb1', 'climb1'], rivalCards: ['climb2', 'climb2', 'climb2', 'climb2'] }));
    await page.locator('#hand .card').first().click();
    await page.locator('#discard-btn').click();
    await page.waitForFunction(() => document.getElementById('end').open, null, { timeout: 8000 });
    assert.equal(await page.locator('#end-title').textContent(), 'Outclimbed this time.');
    assert.match(await page.locator('#end-text').textContent(), /Normal rival reached the summit first.*Easy rival/);
    await page.getByRole('button', { name: 'Look at the board' }).click();
    assert.ok(!(await isOpen(page, 'end')));
    assert.equal((await goatsOn(page, 10)).length, 3, 'rival herd visible on the summit');
    assert.equal(await page.locator('#hand .card:not(:disabled)').count(), 0, 'no moves after the game ends');
    await page.locator('#new-btn').click();
    assert.ok(!(await isOpen(page, 'confirm')), 'finished games restart without a confirm');
    await page.waitForFunction(() => document.querySelectorAll('.ledge.meadow .goat').length === 6);
    await context.close();
  },

  async 'new game asks before abandoning a game in progress'() {
    const { context, page } = await open(desktop);
    await page.locator('#rules button[type=submit]').click();
    await page.locator('#hand .card').first().click();
    await page.locator('#discard-btn').click();
    await waitHumanTurn(page);
    const before = await page.locator('#log').textContent();
    await page.locator('#new-btn').click();
    assert.ok(await isOpen(page, 'confirm'), 'confirm opens mid-game');
    await page.getByRole('button', { name: 'Keep playing' }).click();
    assert.equal(await page.locator('#log').textContent(), before, 'keep playing leaves the game alone');
    await page.locator('#new-btn').click();
    await page.locator('#confirm-new').click();
    await page.waitForFunction(() => document.querySelectorAll('#log li').length === 1);
    assert.match(await page.locator('#log').textContent(), /A new climb begins/);
    await context.close();
  },

  async 'options change difficulty and sound, and persist'() {
    const { context, page } = await open(desktop);
    await page.locator('#rules button[type=submit]').click();
    assert.equal(await page.locator('#level-chip').textContent(), 'Normal rival');
    await page.locator('#options-btn').click();
    assert.ok(await isOpen(page, 'options'));
    assert.equal(await page.locator('input[name=level]:checked').getAttribute('value'), 'normal');
    assert.equal(await page.locator('#options .choice').count(), 4, 'three levels and a sound toggle');
    await page.locator('label.choice', { hasText: 'Hard' }).click();
    await page.locator('#sound-toggle').uncheck();
    await page.screenshot({ path: `${shots}/desktop-options.png` });
    await page.getByRole('button', { name: 'Done' }).click();
    assert.equal(await page.locator('#level-chip').textContent(), 'Hard rival');
    await page.reload();
    assert.equal(await page.locator('#level-chip').textContent(), 'Hard rival', 'difficulty persists');
    await page.locator('#level-chip').click();
    assert.ok(await isOpen(page, 'options'), 'the difficulty chip opens options');
    assert.ok(!(await page.locator('#sound-toggle').isChecked()), 'sound setting persists');
    await page.keyboard.press('Escape');
    await context.close();
  },

  async 'keyboard-only play'() {
    const { context, page } = await open(desktop);
    await load(page, scenario({ mine: [0, 0, 0], theirs: [0, 0, 0], myCards: ['climb2', 'climb1', 'climb1', 'climb1'] }));
    await page.locator('#hand .card').first().focus();
    await page.keyboard.press('Enter');
    assert.match(await focusKey(page), /^card-/, 'focus stays on the selected card');
    for (let i = 0; i < 25 && !(await page.evaluate(() => document.activeElement.classList.contains('target'))); i++) await page.keyboard.press('Shift+Tab');
    assert.ok(await page.evaluate(() => document.activeElement.classList.contains('target')), 'Tab reaches a glowing goat');
    assert.equal(await page.locator('.ghost-goat').count(), 1, 'focus previews the move');
    assert.match(await page.locator('#hint').textContent(), /Press Enter to play/);
    await page.keyboard.press('Enter');
    await waitTurnPassed(page);
    assert.notEqual(await focusKey(page), 'BODY', 'focus never drops to the page body');
    await waitHumanTurn(page);
    assert.match(await focusKey(page), /^card-/, 'focus returns to my hand on my turn');
    await context.close();
  },

  async 'saved games survive a reload, including mid rival turn'() {
    const { context, page } = await open(desktop);
    await page.locator('#rules button[type=submit]').click();
    await (await page.locator('#hand .card').first()).click();
    await page.locator('#discard-btn').click();
    await waitTurnPassed(page);
    await page.reload();
    await waitHumanTurn(page);
    assert.match(await page.locator('#log li').nth(0).textContent(), /^Rival/, 'rival finishes its turn after reload');
    const board = await page.$$eval('.goat', (gs) => gs.map((g) => g.getAttribute('aria-label')).sort());
    await page.reload();
    assert.deepEqual(await page.$$eval('.goat', (gs) => gs.map((g) => g.getAttribute('aria-label')).sort()), board);
    await page.evaluate(() => localStorage.setItem('cliffhoof:v1', '{"state":{"players":[]}, "log": []}'));
    await page.reload();
    assert.equal((await goatsOn(page, 0)).length, 6, 'a corrupt save falls back to a new game');
    await context.close();
  },

  async 'desktop full games against every difficulty'() {
    const { context, page } = await open(desktop);
    await page.locator('#rules button[type=submit]').click();
    const outcomes = [];
    for (const level of ['easy', 'normal', 'hard']) {
      await load(page, scenario({ mine: [0, 0, 0], theirs: [0, 0, 0], seed: outcomes.length + 40 }), JSON.stringify({ level, sound: true }));
      outcomes.push(`${level}: ${await playGame(page, 'mouse')}`);
      await page.locator('#again-btn').click();
    }
    await page.screenshot({ path: `${shots}/desktop-after-games.png` });
    results.push(`desktop full games: ${outcomes.join(' | ')}`);
    await context.close();
  },

  async 'phone fits the screen and uses tap-to-preview'() {
    const { context, page } = await open(phone);
    await page.locator('#rules button[type=submit]').tap();
    const fit = await page.evaluate(() => ({
      meadow: document.querySelector('.ledge.meadow').getBoundingClientRect().bottom,
      hand: document.querySelector('.hand-wrap').getBoundingClientRect().top,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    }));
    assert.ok(fit.meadow <= fit.hand, `meadow visible above the hand (${JSON.stringify(fit)})`);
    assert.ok(fit.overflow <= 0, 'no horizontal scroll');
    await load(page, scenario({ mine: [0, 0, 1], theirs: [4, 0, 0], myCards: ['climb3', 'climb2', 'climb1', 'climb1'] }));
    await (await cardByName(page, 'Climb 3')).tap();
    await page.locator('.goat[data-key="0-2"]').tap();
    assert.equal(await page.locator('.ghost-goat').count(), 1, 'first tap previews');
    assert.ok(await page.locator('#play-btn').isVisible(), 'Play button appears');
    assert.match(await page.locator('#hint').textContent(), /Tap again or press Play/);
    assert.match(await page.locator('#status').textContent(), /Your turn/, 'nothing played yet');
    await page.screenshot({ path: `${shots}/phone-preview.png` });
    await page.locator('#play-btn').tap();
    await waitTurnPassed(page);
    assert.deepEqual(await goatsOn(page, 4), ['0-2'], 'Play confirms the previewed move');
    await page.waitForSelector('.reveal');
    await page.screenshot({ path: `${shots}/phone-reveal.png` });
    const outcome = await playGame(page, 'touch');
    results.push(`phone full game: ${outcome}`);
    await page.screenshot({ path: `${shots}/phone-end.png` });
    await context.close();
  },

  async 'reduced motion and dark mode still play a full game'() {
    const { context, page } = await open({ ...phone, label: 'phone-reduced-dark', reducedMotion: 'reduce', colorScheme: 'dark' });
    await page.locator('#rules button[type=submit]').tap();
    await page.locator('#hand .card').first().tap();
    await page.screenshot({ path: `${shots}/phone-dark.png` });
    await page.locator('#hand .card').first().tap();
    const outcome = await playGame(page, 'mouse');
    assert.equal(await page.locator('#fx span').count(), 0, 'no effects under reduced motion');
    results.push(`reduced-motion game: ${outcome}`);
    await context.close();
  },
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  if (only && !name.includes(only)) continue;
  const t0 = Date.now();
  try {
    await fn();
    console.log(`ok   ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.message.split('\n').slice(0, 4).join('\n     ')}`);
  }
}
await browser.close();
for (const r of results) console.log(r);
if (errors.length) {
  failed++;
  console.log('console/page errors:\n  ' + errors.join('\n  '));
}
console.log(failed ? `${failed} failing` : 'all e2e checks passed');
process.exit(failed ? 1 : 0);
