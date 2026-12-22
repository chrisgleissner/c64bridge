/** Synthetic SID-like audio with exactly known pitches and note times, for tests of the audio analysis. */

export const midiHz = (midi) => 440 * 2 ** ((midi - 69) / 12);

const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export const midiName = (midi) => `${NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;

/** Fourier amplitude of harmonic `h` of a SID waveform. */
const HARMONIC = {
  tri: (h) => (h % 2 ? (0.81 * (h % 4 === 1 ? 1 : -1)) / (h * h) : 0),
  saw: (h) => 0.64 / h,
  pulse: (h) => (1.27 * Math.sin(Math.PI * h * 0.5)) / h,
  thin: (h) => (1.27 * Math.sin(Math.PI * h * 0.12)) / h,
};
const TABLE = 2048;
const tables = new Map();

/** One period of a waveform, limited to the harmonics below the Nyquist frequency. */
function waveTable(wave, hz, rate) {
  const harmonics = Math.min(TABLE / 4, Math.max(1, Math.floor(rate / 2 / hz)));
  const key = `${wave}/${harmonics}`;
  let table = tables.get(key);
  if (!table) {
    table = new Float32Array(TABLE + 1);
    for (let h = 1; h <= harmonics; h += 1) {
      const amplitude = HARMONIC[wave](h);
      if (Math.abs(amplitude) < 1e-5) continue;
      for (let i = 0; i <= TABLE; i += 1) table[i] += amplitude * Math.sin((2 * Math.PI * h * i) / TABLE);
    }
    tables.set(key, table);
  }
  return table;
}

/** A repeatable noise generator in -1..1. */
export function noiseSource(seed = 1) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2147483648 - 1;
  };
}

/**
 * Mixes notes into one signal.
 * A note is { start, length (s), midi | hz, wave: "tri"|"saw"|"pulse"|"thin"|"noise", level, attack, decay, sustain, release,
 * vibrato: { cents, rate } }. The release starts at `start + length`.
 */
export function synthesize(notes, seconds, rate = 44100) {
  const out = new Float32Array(Math.round(seconds * rate));
  notes.forEach((note, index) => {
    const { start = 0, length = seconds, wave = "pulse", level = 0.2, attack = 0.002, decay = 0.05, sustain = 1, release = 0.006 } = note;
    const hz = note.hz ?? (note.midi === undefined ? 0 : midiHz(note.midi));
    const table = wave === "noise" ? undefined : waveTable(wave, hz * 1.03, rate);
    const noise = noiseSource(index + 7);
    let phase = (index * 0.37) % 1;
    const from = Math.round(start * rate);
    const to = Math.min(out.length, Math.round((start + length + release) * rate));
    for (let i = from; i < to; i += 1) {
      const t = (i - from) / rate;
      let gain = t < attack ? t / attack : sustain + (1 - sustain) * Math.exp(-(t - attack) / decay);
      if (t > length) gain *= Math.max(0, 1 - (t - length) / release);
      if (!table) {
        out[i] += level * gain * noise();
        continue;
      }
      const bend = note.vibrato ? 2 ** ((note.vibrato.cents * Math.sin(2 * Math.PI * note.vibrato.rate * t)) / 1200) : 1;
      phase += (hz * bend) / rate;
      phase -= Math.floor(phase);
      const at = phase * TABLE;
      const k = Math.floor(at);
      out[i] += level * gain * (table[k] + (table[k + 1] - table[k]) * (at - k));
    }
  });
  return out;
}

/** A line of equal steps: one entry of `midis` per step (null = rest), each `step` seconds, sounding for `gate` of the step. */
export function line(midis, step, options = {}) {
  const { gate = 0.8, offset = 0, ...rest } = options;
  return midis.flatMap((midi, i) => (midi === null ? [] : [{ start: offset + i * step, length: step * gate, ...(rest.wave === "noise" ? {} : { midi }), ...rest }]));
}
