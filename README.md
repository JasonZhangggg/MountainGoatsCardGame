# Cliffhoof

A goat-herding card game for the browser. You and a computer rival each race three mountain goats from the meadow to the summit. Land on a rival goat to headbutt it off its ledge. Cliffhoof is an original design, not a version of any published game.

It runs as a single [Cloudflare Worker](https://developers.cloudflare.com/workers/). `worker.js` imports the four files in `public/` as text and serves them, so there is no build step and no separate asset upload.

## Rules in brief

- Each turn, play one card or discard one, then draw back up to four.
- **Climb 1 to 5** moves one of your goats up that many ledges.
- Grey narrow ledges hold one goat. Landing on a rival goat headbutts it down 2. You can't land on your own goat.
- Green outcrops (ledges 3 and 6) hold any number of goats, and goats there can't be hit.
- **Leap** jumps a goat to just above the highest goat on the mountain.
- **Rockslide** knocks a rival goat on a narrow ledge down 3.
- The first herd with all three goats on the summit wins.

The full rules are in the in-game **How to play** dialog.

## Layout

| Path | Role |
| --- | --- |
| `worker.js` | Serves the game files with their content types. Unknown paths get 404. |
| `public/game.js` | Pure rules engine and the three rival difficulties. No DOM. |
| `public/app.js` | UI: rendering, animations, input, save and restore. |
| `public/sound.js` | Synthesized sound effects (Web Audio, no audio files). |
| `public/index.html` | Markup, styles, and the rules text. |
| `test/game.test.js` | Engine tests, including thousands of simulated games. |
| `scripts/e2e.mjs` | Playwright suite that plays the real page. |
| `scripts/levels.mjs` | Head-to-head win rates between difficulties. |

## Develop

```bash
npm install
```

```bash
npm run dev
```

The game is then at http://localhost:8787/.

## Test

```bash
npm test
```

With `npm run dev` running in another terminal:

```bash
npm run e2e
```

The e2e suite needs Playwright with Chromium. It checks every control on desktop, keyboard, touch, reduced motion, and dark mode, and plays full games against each difficulty.

## Deploy

```bash
npx wrangler login
```

```bash
npm run deploy
```
