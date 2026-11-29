// Loudness of an excerpt of interleaved stereo samples at 48 kHz, weighted as in ITU-R BS.1770 (without gating).
const STAGES = [
  { b: [1.53512485958697, -2.69169618940638, 1.19839281085285], a: [-1.69065929318241, 0.73248077421585] },
  { b: [1, -2, 1], a: [-1.99004745483398, 0.99007225036621] },
];
/** The filters run this many samples before the excerpt, so that they have settled. */
const PREROLL = 4800;

/** LUFS of the samples [from, to) (sample pairs); -Infinity for silence. */
export function loudness(samples, from, to) {
  const first = Math.max(0, from);
  const last = Math.min(samples.length / 2, to);
  let sum = 0;
  for (let channel = 0; channel < 2; channel += 1) {
    const state = STAGES.map(() => [0, 0, 0, 0]);
    for (let n = Math.max(0, first - PREROLL); n < last; n += 1) {
      let value = samples[n * 2 + channel];
      for (let k = 0; k < STAGES.length; k += 1) {
        const { b, a } = STAGES[k];
        const s = state[k];
        const out = b[0] * value + b[1] * s[0] + b[2] * s[1] - a[0] * s[2] - a[1] * s[3];
        s[1] = s[0]; s[0] = value; s[3] = s[2]; s[2] = out;
        value = out;
      }
      if (n >= first) sum += value * value;
    }
  }
  return sum > 0 ? -0.691 + 10 * Math.log10(sum / Math.max(1, last - first)) : -Infinity;
}
