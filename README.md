# Cliffhoof

An online dice-climbing game for 2 to 4 friends. One person creates a room and shares the link; everyone plays live from their own phone or computer.

Each turn you roll four dice, group them, and every group that adds up to 5–10 moves your goat up the mountain with that number. Reach a top to take its point tokens, knock rivals off the peaks, and collect sets for bonuses. The full rules are in the in-game **How to play** dialog.

It runs as one [Cloudflare Worker](https://developers.cloudflare.com/workers/) with a SQLite-backed [Durable Object](https://developers.cloudflare.com/durable-objects/) per room. The Worker serves the browser files from its own bundle, so there is no separate asset upload.

## Layout

| Path | Role |
| --- | --- |
| `src/rules.js` | Pure rules engine. The server runs it as the authority; the browser loads it as `/rules.js` for move previews. |
| `src/room-logic.js` | Pure room logic: message validation, seats, host, skip, rematch, and the per-socket view (never includes seat tokens). |
| `src/room.js` | `Room` Durable Object: WebSocket Hibernation, storage, broadcasts, and the 24-hour cleanup alarm. |
| `worker.js` | HTTP routes: pages, static files, `POST /api/rooms`, `GET /api/rooms/:code`, and the room WebSocket. |
| `scripts/embed.mjs` | Build step: writes `src/generated/files.js` (gitignored) from `public/*` and `src/rules.js`. Wrangler runs it on every `dev` and `deploy`. |
| `public/index.html` | Markup, styles (light and dark), the goat sprite, and the rules text. |
| `public/app.js` | Client: screens, connection and reconnects, dice grouping, previews, event playback, scoreboard. |
| `public/board.js` | The illustrated mountain range (SVG) and the goat layer with hop, tumble, and preview animations. |
| `public/sound.js` | Synthesized sound effects (Web Audio, no audio files). |
| `test/rules.test.js`, `test/bot.js` | Rules tests, including thousands of simulated games, and the simple bot they use. |
| `test/room.test.js` | Room logic tests. |
| `scripts/protocol.mjs` | Protocol test that plays a full four-player game over WebSockets against a running server. |
| `scripts/e2e.mjs` | Playwright suite: three browsers (desktop, phone, dark with reduced motion) play a full game through the UI. |

## Protocol

Clients connect to `/api/rooms/:code/ws` and send JSON:

- `{t:'hello', name, token?}`: a known token reclaims its seat; otherwise a named player takes a free lobby seat; anyone else watches. Reply: `{t:'welcome', token, seat}`.
- `{t:'start'}` (host, lobby, 2–4 players), `{t:'leave'}` (lobby only), `{t:'act', action}` (`roll` or `move`), `{t:'skip'}` (when the current player has been away for 20 seconds), `{t:'rematch'}` (host, after the game), `{t:'nudge'}` (a waiting player pings whoever is up, at most once a second; everyone gets `{t:'nudge', from, to}` and the room does not change).

The server answers bad input with `{t:'error', message}` and broadcasts `{t:'state', room}` after every change. Seat tokens only ever go to their owner, in `welcome`. Clients also send a plain `ping` heartbeat, which the runtime answers with `pong` without waking the room.

## Develop

```bash
npm install
npm run dev
```

The game is then at http://localhost:8787/. Open it in two browser windows (or a private window) to play against yourself.

## Test

```bash
npm test
```

The protocol and browser suites run against a dev server started with a short skip delay:

```bash
npm run dev:test
```

Then, in another terminal:

```bash
npm run test:protocol
npm run e2e
```

The e2e suite needs Playwright with Chromium (`npm run e2e` looks in `/opt/node-tools/node_modules` unless `NODE_PATH` is set). It writes screenshots to the directory in `SHOTS` (default: `cliffhoof-shots` in the system temp directory).

## Deploy

```bash
npx wrangler login
npm run deploy
```

Rooms are deleted after 24 hours without activity.
