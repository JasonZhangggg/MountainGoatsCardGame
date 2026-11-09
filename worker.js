import FILES from './src/generated/files.js';
import { CODE_RE, randomCode } from './src/room-logic.js';

export { Room } from './src/room.js';

const BASE_HEADERS = {
  'cache-control': 'public, max-age=0, must-revalidate',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
};
const PAGE_HEADERS = {
  ...BASE_HEADERS,
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const NO_STORE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

const text = (status, body, headers = {}) =>
  new Response(body, { status, headers: { ...NO_STORE, 'content-type': 'text/plain; charset=utf-8', ...headers } });
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { ...NO_STORE, 'content-type': 'application/json' } });

function serve(path) {
  const [body, type] = FILES[path];
  return new Response(body, { headers: { ...(type.startsWith('text/html') ? PAGE_HEADERS : BASE_HEADERS), 'content-type': type } });
}

const roomStub = (env, code) => env.ROOMS.get(env.ROOMS.idFromName(code));

async function createRoom(env) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = randomCode();
    if (await roomStub(env, code).create(code)) return json(201, { code });
  }
  return json(503, { error: 'Could not find a free room code. Try again.' });
}

export default {
  async fetch(request, env) {
    const { method } = request;
    if (method !== 'GET' && method !== 'POST') return text(405, 'Method not allowed', { allow: 'GET, POST' });
    const { pathname } = new URL(request.url);

    if (method === 'POST') return pathname === '/api/rooms' ? createRoom(env) : text(404, 'Not found');

    if (pathname === '/') return serve('/index.html');
    const page = pathname.match(/^\/r\/([^/]+)\/?$/);
    if (page) return CODE_RE.test(page[1].toUpperCase()) ? serve('/index.html') : text(404, 'Not found');
    if (Object.hasOwn(FILES, pathname)) return serve(pathname);

    const api = pathname.match(/^\/api\/rooms\/([^/]+)(\/ws)?$/);
    if (!api) return text(404, 'Not found');
    const code = api[1].toUpperCase();
    if (!CODE_RE.test(code)) return json(404, { exists: false });
    const stub = roomStub(env, code);
    if (api[2]) {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return text(426, 'Expected a WebSocket upgrade', { upgrade: 'websocket' });
      return stub.fetch(request);
    }
    const info = await stub.info();
    return info ? json(200, info) : json(404, { exists: false });
  },
};
