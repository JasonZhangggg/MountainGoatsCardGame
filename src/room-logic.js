import { createGame, applyAction, publicView, IllegalAction, MIN_PLAYERS, MAX_PLAYERS } from './rules.js';

export const PALETTE = ['#f5c518', '#f4f1e8', '#e5383b', '#3a3d44'];
export const SKIP_AFTER_MS = 20_000;
export const NUDGE_COOLDOWN_MS = 1_000;
export const ROOM_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_MESSAGE_BYTES = 2048;
export const NAME_MAX = 16;
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 5;
export const CODE_RE = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);

export class RoomError extends Error {}

export function randomCode() {
  const limit = 256 - (256 % CODE_ALPHABET.length);
  let code = '';
  while (code.length < CODE_LENGTH) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      if (b < limit && code.length < CODE_LENGTH) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
    }
  }
  return code;
}

export const newRoom = (code, now) => ({ code, phase: 'lobby', seats: [], hostSeat: 0, game: null, version: 0, lastActivity: now });

export const seatOf = (room, token) => (typeof token === 'string' ? room.seats.findIndex((s) => s.token === token) : -1);

export function cleanName(raw) {
  const name = String(raw ?? '')
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  const length = [...name].length;
  if (length < 1 || length > NAME_MAX) throw new RoomError(`Names are 1 to ${NAME_MAX} characters.`);
  return name;
}

const isIntArray = (a, max) => Array.isArray(a) && a.length <= max && a.every(Number.isInteger);

export function parseMessage(raw) {
  if (typeof raw !== 'string') throw new RoomError('Messages must be text.');
  if (new TextEncoder().encode(raw).length > MAX_MESSAGE_BYTES) throw new RoomError('Message too large.');
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    throw new RoomError('Malformed message.');
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) throw new RoomError('Malformed message.');
  switch (msg.t) {
    case 'hello': {
      if (msg.name != null && typeof msg.name !== 'string') throw new RoomError('Malformed message.');
      if (msg.token != null && (typeof msg.token !== 'string' || msg.token.length > 64)) throw new RoomError('Malformed message.');
      return { t: 'hello', name: msg.name ?? '', token: msg.token ?? null };
    }
    case 'start':
    case 'leave':
    case 'skip':
    case 'rematch':
    case 'nudge':
      return { t: msg.t };
    case 'act': {
      const a = msg.action;
      if (a?.type === 'roll') return { t: 'act', action: { type: 'roll' } };
      if (a?.type === 'move') {
        if (!isIntArray(a.faces, 4) || !Array.isArray(a.groups) || a.groups.length > 4 || !a.groups.every((g) => isIntArray(g, 4))) {
          throw new RoomError('Malformed move.');
        }
        return { t: 'act', action: { type: 'move', faces: [...a.faces], groups: a.groups.map((g) => [...g]) } };
      }
      throw new RoomError('Unknown action.');
    }
    default:
      throw new RoomError('Unknown message type.');
  }
}

function requireSeat(room, token) {
  const seat = seatOf(room, token);
  if (seat === -1) throw new RoomError('Only seated players can do that.');
  return seat;
}

const awayFor = (seat, ctx) => (ctx.connected(seat.token) || seat.disconnectedAt == null ? 0 : ctx.now - seat.disconnectedAt);

// The host can start or rematch; if the host has been gone past the skip threshold, any seated player takes over so the room never stalls.
function requireLeader(room, seat, ctx) {
  if (seat === room.hostSeat) return;
  if (awayFor(room.seats[room.hostSeat], ctx) >= ctx.skipAfterMs) return;
  throw new RoomError('Only the host can do that.');
}

const gamePlayers = (seats) => seats.map(({ name, color }) => ({ name, color }));

/**
 * Applies one validated client message. ctx: { token, now, connected(token), skipAfterMs, seed, nudgedAt? }.
 * Returns { room, welcome?, left?, nudge? } where room is the next room, or null when nothing changed.
 */
export function handle(room, msg, ctx) {
  const next = structuredClone(room);
  switch (msg.t) {
    case 'hello': {
      const claimed = [msg.token, ctx.token].find((t) => seatOf(room, t) !== -1);
      if (claimed) {
        const seat = seatOf(room, claimed);
        next.seats[seat].disconnectedAt = null;
        return { room: next, welcome: { token: claimed, seat } };
      }
      if (room.phase === 'lobby' && room.seats.length < MAX_PLAYERS && msg.name.trim() !== '') {
        const name = cleanName(msg.name);
        const token = crypto.randomUUID();
        const used = new Set(room.seats.map((s) => s.color));
        next.seats.push({ token, name, color: PALETTE.find((c) => !used.has(c)), disconnectedAt: null });
        if (room.seats.length === 0) next.hostSeat = 0;
        return { room: next, welcome: { token, seat: next.seats.length - 1 } };
      }
      return { room: next, welcome: { token: null, seat: null } };
    }
    case 'start': {
      const seat = requireSeat(room, ctx.token);
      if (room.phase !== 'lobby') throw new RoomError('The game has already started.');
      requireLeader(room, seat, ctx);
      if (room.seats.length < MIN_PLAYERS) throw new RoomError(`You need at least ${MIN_PLAYERS} players to start.`);
      next.hostSeat = seat;
      next.game = createGame(gamePlayers(room.seats), ctx.seed);
      next.phase = 'playing';
      return { room: next };
    }
    case 'leave': {
      const seat = requireSeat(room, ctx.token);
      if (room.phase !== 'lobby') throw new RoomError('You can only leave from the lobby.');
      next.seats.splice(seat, 1);
      if (seat < room.hostSeat) next.hostSeat--;
      else if (seat === room.hostSeat) next.hostSeat = next.seats.length ? seat % next.seats.length : 0;
      return { room: next, left: true };
    }
    case 'act': {
      const seat = requireSeat(room, ctx.token);
      if (room.phase !== 'playing') throw new RoomError('No game is in progress.');
      next.game = applyAction(room.game, seat, msg.action);
      if (next.game.phase === 'over') next.phase = 'over';
      return { room: next };
    }
    case 'skip': {
      const seat = requireSeat(room, ctx.token);
      if (room.phase !== 'playing') throw new RoomError('No game is in progress.');
      const current = room.game.turn;
      if (current === seat) throw new RoomError("It's your turn, so just make your move.");
      const away = room.seats[current];
      if (ctx.connected(away.token)) throw new RoomError(`${away.name} is still connected.`);
      if (awayFor(away, ctx) < ctx.skipAfterMs) throw new RoomError(`Give ${away.name} a moment to reconnect.`);
      next.game = applyAction(room.game, current, { type: 'skip' });
      if (next.game.phase === 'over') next.phase = 'over';
      return { room: next };
    }
    case 'nudge': {
      const seat = requireSeat(room, ctx.token);
      if (room.phase !== 'playing') throw new RoomError('No game is in progress.');
      const current = room.game.turn;
      if (current === seat) throw new RoomError("It's your turn, so just make your move.");
      const target = room.seats[current];
      if (!ctx.connected(target.token)) throw new RoomError(`${target.name} is away, so a nudge won't reach them.`);
      const wait = (ctx.nudgedAt ?? -Infinity) + NUDGE_COOLDOWN_MS - ctx.now;
      if (wait > 0) throw new RoomError(`You can nudge again in ${Math.ceil(wait / 1000)}s.`);
      return { room: null, nudge: { from: seat, to: current } };
    }
    case 'rematch': {
      const seat = requireSeat(room, ctx.token);
      if (room.phase !== 'over') throw new RoomError('The game is not over yet.');
      requireLeader(room, seat, ctx);
      const n = room.seats.length;
      next.seats = [...room.seats.slice(1), room.seats[0]];
      next.hostSeat = (seat - 1 + n) % n;
      next.game = createGame(gamePlayers(next.seats), ctx.seed);
      next.phase = 'playing';
      return { room: next };
    }
    default:
      throw new RoomError('Unknown message type.');
  }
}

export function markDisconnected(room, token, now) {
  const seat = seatOf(room, token);
  if (seat === -1 || room.seats[seat].disconnectedAt != null) return null;
  const next = structuredClone(room);
  next.seats[seat].disconnectedAt = now;
  return next;
}

/** The only shape that leaves the server: seat tokens are dropped, and `you` is resolved from the socket's own token. */
export function viewFor(room, token, { connected, now, skipAfterMs, spectators, game = room.game && publicView(room.game) }) {
  const you = seatOf(room, token);
  return {
    code: room.code,
    phase: room.phase,
    version: room.version,
    hostSeat: room.hostSeat,
    you: you === -1 ? null : you,
    seats: room.seats.map((s) => {
      const on = connected(s.token);
      return { name: s.name, color: s.color, connected: on, disconnectedAt: on ? null : s.disconnectedAt };
    }),
    game,
    skipAfterMs,
    spectators,
    now,
  };
}

export const roomInfo = (room, connected) => ({
  exists: true,
  phase: room.phase,
  players: room.seats.map((s) => ({ name: s.name, color: s.color, connected: connected(s.token) })),
});

export { IllegalAction };
