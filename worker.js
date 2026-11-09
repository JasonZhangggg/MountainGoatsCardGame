import indexHtml from './public/index.html';
import appJs from './public/app.js';
import gameJs from './public/game.js';
import soundJs from './public/sound.js';

const HTML = 'text/html; charset=utf-8';
const JS = 'text/javascript; charset=utf-8';

const FILES = {
  '/': [indexHtml, HTML],
  '/index.html': [indexHtml, HTML],
  '/app.js': [appJs, JS],
  '/game.js': [gameJs, JS],
  '/sound.js': [soundJs, JS],
};

const HEADERS = {
  'cache-control': 'public, max-age=0, must-revalidate',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
};

export default {
  fetch(request) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
    }
    const file = FILES[new URL(request.url).pathname];
    if (!file) return new Response('Not found', { status: 404, headers: HEADERS });
    const [body, type] = file;
    return new Response(request.method === 'HEAD' ? null : body, { headers: { ...HEADERS, 'content-type': type } });
  },
};
