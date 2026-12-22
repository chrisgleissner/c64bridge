/** Spectrum helpers for the audio analysis. */

const hannWindows = new Map<number, Float64Array>();

export function hann(size: number): Float64Array {
  let window = hannWindows.get(size);
  if (!window) {
    window = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / size));
    hannWindows.set(size, window);
  }
  return window;
}

/** Twiddle factors per transform size. */
const twiddles = new Map<number, { cos: Float64Array; sin: Float64Array }>();

/** In-place radix-2 FFT; the length must be a power of two. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  let table = twiddles.get(n);
  if (!table) {
    table = {
      cos: Float64Array.from({ length: n / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / n)),
      sin: Float64Array.from({ length: n / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / n)),
    };
    twiddles.set(n, table);
  }
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const r = re[i]!; re[i] = re[j]!; re[j] = r;
      const m = im[i]!; im[i] = im[j]!; im[j] = m;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const stride = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k += 1) {
        const wr = table.cos[k * stride]!;
        const wi = table.sin[k * stride]!;
        const a = start + k;
        const b = a + half;
        const xr = re[b]! * wr - im[b]! * wi;
        const xi = re[b]! * wi + im[b]! * wr;
        re[b] = re[a]! - xr; im[b] = im[a]! - xi;
        re[a] = re[a]! + xr; im[a] = im[a]! + xi;
      }
    }
  }
}

/** Power spectrum (bins 0 to size / 2) of the Hann-windowed samples from `from`; samples outside the signal count as zero. */
export function powerSpectrum(signal: Float32Array, from: number, size: number): Float64Array {
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const window = hann(size);
  const first = Math.max(0, -from);
  const last = Math.min(size, signal.length - from);
  let mean = 0;
  for (let i = first; i < last; i += 1) mean += signal[from + i]!;
  mean /= Math.max(1, last - first);
  for (let i = first; i < last; i += 1) re[i] = (signal[from + i]! - mean) * window[i]!;
  fft(re, im);
  const power = new Float64Array(size / 2 + 1);
  for (let k = 0; k <= size / 2; k += 1) power[k] = re[k]! * re[k]! + im[k]! * im[k]!;
  return power;
}

/** Magnitude of one frequency in the Hann-windowed samples `from` to `to`. */
export function toneMagnitude(signal: Float32Array, from: number, to: number, cyclesPerSample: number): number {
  const window = 2 * Math.PI / (to - from);
  const step = 2 * Math.PI * cyclesPerSample;
  let re = 0;
  let im = 0;
  for (let i = from; i < to; i += 1) {
    const value = signal[i]! * (0.5 - 0.5 * Math.cos(window * (i - from + 0.5)));
    re += value * Math.cos(step * (i - from));
    im += value * Math.sin(step * (i - from));
  }
  return (2 * Math.hypot(re, im)) / (to - from);
}
