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

const arpeggio = (notes, step, opts) => notes.forEach((f, i) => tone(f, { ...opts, at: i * step }));

export const sfx = {
  select: () => tone(660, { dur: 0.05, type: 'triangle', gain: 0.04 }),
  card: () => noise({ dur: 0.12, gain: 0.05, freq: 2400 }),
  discard: () => noise({ dur: 0.18, gain: 0.04, freq: 1500 }),
  hop: () => {
    tone(420, { dur: 0.09, to: 760, type: 'triangle' });
    tone(520, { at: 0.13, dur: 0.09, to: 900, type: 'triangle' });
  },
  thud: () => {
    tone(140, { dur: 0.22, to: 55, gain: 0.18 });
    noise({ dur: 0.12, gain: 0.08, freq: 900 });
  },
  rumble: () => {
    noise({ dur: 0.7, gain: 0.12, freq: 380 });
    tone(90, { dur: 0.5, to: 45, type: 'sawtooth', gain: 0.04 });
  },
  summit: () => arpeggio([523, 659, 784], 0.09, { dur: 0.18, type: 'triangle', gain: 0.06 }),
  win: () => arpeggio([523, 659, 784, 1047], 0.12, { dur: 0.3, type: 'triangle', gain: 0.07 }),
  lose: () => arpeggio([392, 330, 262], 0.16, { dur: 0.3, gain: 0.06 }),
};
