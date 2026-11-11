let ctx = null;
let enabled = true;

export function setSoundEnabled(on) {
  enabled = on;
}

function audio() {
  if (!enabled) return null;
  try {
    ctx ??= new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

function tone(freq, { at = 0, dur = 0.12, type = 'sine', gain = 0.07, to = null } = {}) {
  const a = audio();
  if (!a) return;
  const t = a.currentTime + at;
  const osc = a.createOscillator();
  const amp = a.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  if (to) osc.frequency.exponentialRampToValueAtTime(to, t + dur);
  amp.gain.setValueAtTime(0.0001, t);
  amp.gain.exponentialRampToValueAtTime(gain, t + 0.01);
  amp.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(amp).connect(a.destination);
  osc.start(t);
  osc.stop(t + dur + 0.02);
}

function noise({ at = 0, dur = 0.3, gain = 0.08, freq = 600 } = {}) {
  const a = audio();
  if (!a) return;
  const length = Math.floor(a.sampleRate * dur);
  const buffer = a.createBuffer(1, length, a.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length);
  const src = a.createBufferSource();
  src.buffer = buffer;
  const filter = a.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = freq;
  const amp = a.createGain();
  amp.gain.value = gain;
  src.connect(filter).connect(amp).connect(a.destination);
  src.start(a.currentTime + at);
}

const semis = (n) => 2 ** (n / 12);

const arpeggio = (notes, step, opts) => notes.forEach((f, i) => tone(f, { ...opts, at: i * step }));

export const sfx = {
  tap: () => tone(660, { dur: 0.05, type: 'triangle', gain: 0.04 }),
  untap: () => tone(440, { dur: 0.05, type: 'triangle', gain: 0.035 }),
  group: () => arpeggio([520, 700], 0.05, { dur: 0.07, type: 'triangle', gain: 0.04 }),
  roll: () => {
    for (let i = 0; i < 7; i++) noise({ at: i * 0.07 + Math.random() * 0.03, dur: 0.05, gain: 0.07, freq: 2600 + Math.random() * 1400 });
  },
  land: () => noise({ dur: 0.08, gain: 0.08, freq: 1800 }),
  confirm: () => tone(560, { dur: 0.12, to: 840, type: 'triangle', gain: 0.05 }),
  hop: () => tone(420, { dur: 0.1, to: 780, type: 'triangle' }),
  knock: () => {
    tone(160, { dur: 0.25, to: 50, gain: 0.18 });
    noise({ dur: 0.35, gain: 0.09, freq: 700 });
  },
  coin: () => arpeggio([988, 1319], 0.07, { dur: 0.16, type: 'square', gain: 0.025 }),
  empty: () => tone(220, { dur: 0.18, type: 'triangle', gain: 0.04 }),
  bonus: () => arpeggio([523, 659, 784, 1047, 1319], 0.08, { dur: 0.22, type: 'triangle', gain: 0.06 }),
  horn: () => {
    tone(392, { dur: 0.35, type: 'sawtooth', gain: 0.03 });
    tone(523, { at: 0.3, dur: 0.5, type: 'sawtooth', gain: 0.03 });
  },
  // A nudge streak climbs a semitone per nudge, capped at an octave, so mashing builds.
  nudgeTap: (step = 0) => {
    const k = semis(step);
    tone(380 * k, { dur: 0.09, to: 760 * k, type: 'square', gain: 0.03 });
    tone(1200 * k, { at: 0.03, dur: 0.14, type: 'sine', gain: 0.05 });
  },
  nudge: (step = 0) => {
    const k = semis(step);
    for (const at of [0, 0.17]) {
      tone(1319 * k, { at, dur: 0.6, type: 'sine', gain: 0.13 });
      tone(3300 * k, { at, dur: 0.18, type: 'sine', gain: 0.03 });
      tone(660 * k, { at, dur: 0.45, type: 'triangle', gain: 0.06 });
    }
  },
  nudgeFar: (step = 0) => tone(1319 * semis(step), { dur: 0.3, type: 'sine', gain: 0.025 }),
  turn: () => arpeggio([660, 880], 0.1, { dur: 0.18, type: 'sine', gain: 0.06 }),
  join: () => tone(600, { dur: 0.1, to: 900, type: 'sine', gain: 0.04 }),
  error: () => tone(200, { dur: 0.15, type: 'square', gain: 0.03 }),
  win: () => arpeggio([523, 659, 784, 1047], 0.12, { dur: 0.3, type: 'triangle', gain: 0.07 }),
  lose: () => arpeggio([392, 330, 262], 0.16, { dur: 0.3, gain: 0.06 }),
};
