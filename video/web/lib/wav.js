// Sample windows of a recorded WAV file for the oscilloscope. Pure.

const ascii = (bytes, at) => String.fromCharCode(...bytes.subarray(at, at + 4));

/** The first channel of a 16-bit PCM WAV file: { rate, samples, mean }. */
export function parseWav(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (ascii(bytes, 0) !== "RIFF" || ascii(bytes, 8) !== "WAVE") throw new Error("not a WAV file");
  let format;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = ascii(bytes, at);
    const size = view.getUint32(at + 4, true);
    if (id === "fmt ") format = { tag: view.getUint16(at + 8, true), channels: view.getUint16(at + 10, true), rate: view.getUint32(at + 12, true), bits: view.getUint16(at + 22, true) };
    if (id === "data") {
      if (!format || format.bits !== 16 || (format.tag !== 1 && format.tag !== 0xfffe)) throw new Error("the WAV file is not 16-bit PCM");
      // A recording that was cut off may announce more data than the file holds.
      const step = format.channels * 2;
      const count = Math.floor(Math.min(size, bytes.length - at - 8) / step);
      const samples = new Int16Array(count);
      let sum = 0;
      for (let i = 0; i < count; i += 1) sum += samples[i] = view.getInt16(at + 8 + i * step, true);
      return { rate: format.rate, samples, mean: count ? sum / count : 0 };
    }
    at += 8 + size + (size & 1);
  }
  throw new Error("the WAV file has no data");
}

/** The largest distance from the mean between two times, at least 1. */
export function peak(wav, from = 0, to = Infinity) {
  const end = Math.min(wav.samples.length, Math.round(Math.min(to * wav.rate, wav.samples.length)));
  let found = 1;
  for (let i = Math.max(0, Math.round(from * wav.rate)); i < end; i += 1) found = Math.max(found, Math.abs(wav.samples[i] - wav.mean));
  return found;
}

/**
 * The first sample of a window of `seconds` at time `at`: the first rising crossing of the mean within `search` seconds
 * after `at`, so that a periodic wave stands still on screen, or `at` itself if there is none.
 */
export function windowStart(wav, at, seconds, search = 0.02) {
  const length = Math.round(seconds * wav.rate);
  const first = Math.max(0, Math.round(at * wav.rate));
  if (first + length > wav.samples.length) throw new Error(`the recording has no ${seconds} s window at ${at} s`);
  const last = Math.min(first + Math.round(search * wav.rate), wav.samples.length - length);
  // The wave must have been clearly below the mean before it counts as crossing, so that noise does not trigger.
  const low = wav.mean - peak(wav, at, at + search) * 0.1;
  let armed = false;
  for (let i = first; i <= last; i += 1) {
    if (wav.samples[i] < low) armed = true;
    else if (armed && wav.samples[i] >= wav.mean) return i;
  }
  return first;
}

/** One [low, high] pair per pixel column, in units of the mean-free sample values. */
export function columns(wav, first, seconds, width) {
  const length = Math.round(seconds * wav.rate);
  return Array.from({ length: width }, (_, x) => {
    const from = first + Math.floor((x * length) / width);
    const to = Math.max(from + 1, first + Math.floor(((x + 1) * length) / width));
    let low = Infinity;
    let high = -Infinity;
    for (let i = from; i <= to && i < wav.samples.length; i += 1) {
      low = Math.min(low, wav.samples[i] - wav.mean);
      high = Math.max(high, wav.samples[i] - wav.mean);
    }
    return [low, high];
  });
}
