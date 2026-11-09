import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
import assert from 'node:assert/strict';

const url = process.argv[2] ?? 'http://localhost:8787/';
const shots = process.argv[3] ?? '.';
const games = Number(process.argv[4] ?? 3);
const browser = await chromium.launch();
const errors = [];

const focusKey = (page) => page.evaluate(() => document.activeElement?.dataset?.focus ?? document.activeElement?.id ?? document.activeElement?.tagName);

async function playGame(page) {
  for (let turn = 0; turn < 200; turn++) {
    if (await page.locator('#end').evaluate((d) => d.open)) return page.locator('#end-title').textContent();
    await page.waitForFunction(() => document.getElementById('end').open || !document.querySelector('.card').disabled, null, { timeout: 5000 });
    if (await page.locator('#end').evaluate((d) => d.open)) continue;
    const cards = page.locator('.card');
    let played = false;
    for (let i = 0; i < await cards.count() && !played; i++) {
      await cards.nth(i).click();
      const targets = page.locator('.goat.target');
      if (await targets.count()) {
        await targets.first().hover();
        assert.equal(await page.locator('.ledge.preview').count(), 1, 'hover previews exactly one destination ledge');
        await targets.first().click();
        assert.notEqual(await focusKey(page), 'BODY', 'focus is never dropped to the page body after a move');
        await page.waitForFunction(() => document.getElementById('end').open || document.querySelector('.card').disabled);
        played = true;
      } else {
        await cards.nth(i).click();
      }
    }
    if (!played) {
      await cards.first().click();
      assert.match(await page.locator('#hint').textContent(), /No goat can use this card/);
      await page.locator('#discard-btn').click();
    }
    const narrow = await page.$$eval('.ledge.narrow', (ls) => ls.map((l) => l.querySelectorAll('.goat').length));
    assert.ok(narrow.every((n) => n <= 1), 'narrow ledges show at most one goat');
    assert.equal(await page.locator('.goat').count(), 6, 'six goats always on the board');
  }
  throw new Error('game did not finish within 200 human turns');
}

for (const [label, options] of [['desktop', { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 }], ['phone', devices['iPhone 13']]]) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`${label}: ${m.text()}`));
  const res = await page.goto(url);
  assert.equal(res.status(), 200);
  assert.ok(await page.locator('#rules').evaluate((d) => d.open), 'rules open on first visit');
  await page.screenshot({ path: `${shots}/${label}-rules.png` });
  await page.locator('#rules button').click();
  const fit = await page.evaluate(() => ({
    meadow: document.querySelector('.ledge.meadow').getBoundingClientRect().bottom,
    hand: document.querySelector('.hand-wrap').getBoundingClientRect().top,
  }));
  if (label === 'phone') assert.ok(fit.meadow <= fit.hand, `${label}: meadow visible above the hand without scrolling (${JSON.stringify(fit)})`);
  await page.locator('.card').first().focus();
  await page.keyboard.press('Enter');
  assert.match(await focusKey(page), /^card-/, 'keyboard focus stays on the selected card');
  await page.keyboard.press('Enter');
  assert.match(await focusKey(page), /^card-/, 'keyboard focus stays on the card after deselecting');
  await page.locator('.card').first().click();
  await page.screenshot({ path: `${shots}/${label}-start.png` });
  await page.locator('.card').first().click();

  const results = [];
  for (let g = 0; g < (label === 'desktop' ? games : 1); g++) {
    results.push(await playGame(page));
    if (g === 0) await page.screenshot({ path: `${shots}/${label}-end.png` });
    await page.locator('#again-btn').click();
    await page.waitForFunction(() => document.querySelectorAll('.ledge.meadow .goat').length === 6, null, { timeout: 3000 });
  }
  console.log(label, 'finished games:', results.join(' | '));

  await page.locator('.card').first().click();
  const t = page.locator('.goat.target').first();
  if (await t.count()) await t.click(); else await page.locator('#discard-btn').click();
  await page.waitForTimeout(1500);
  const boardBefore = await page.$$eval('.goat', (gs) => gs.map((g) => g.getAttribute('aria-label')).sort());
  await page.reload();
  assert.ok(!(await page.locator('#rules').evaluate((d) => d.open)), 'returning visitors skip the rules');
  const boardAfter = await page.$$eval('.goat', (gs) => gs.map((g) => g.getAttribute('aria-label')).sort());
  assert.deepEqual(boardAfter, boardBefore, 'game survives a reload');
  await page.screenshot({ path: `${shots}/${label}-midgame.png`, fullPage: label === 'phone' });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 0, `${label} has no horizontal scroll (${overflow}px)`);
  await context.close();
}

await browser.close();
assert.deepEqual(errors, [], 'no console or page errors');
console.log('e2e passed');
