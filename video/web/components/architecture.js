// The architecture diagram in the video (ROUND2.md section 4a): it collects the recorded pictures, bytes and samples
// and draws web/lib/architecture.js with them.
import { ARCHITECTURE_FRAMES, DEFAULT_BEATS, GREETING_CROP, architectureFrame, defaultBeats, timesOf, pixelPicture, screenMemory, waveShape } from "../lib/architecture.js";
import { clipFrame, clipRange } from "../lib/clip.js";
import { h } from "../lib/dom.js";
import { loadImage } from "../lib/images.js";
import { monitorFrames } from "../lib/trace.js";
import { columns, parseWav, windowStart } from "../lib/wav.js";

/** The sound token shows this much of the recording, this long after its first note. */
export const WAVE_WINDOW = Object.freeze({ after: 2, seconds: 0.012, columns: 89 });
/** Two lights or arrivals are at least this many frames apart, also when the music is faster. */
const MIN_SPACING = 24;

const pictures = new Map();
const waves = new Map();

async function greeting(url) {
  const image = await loadImage(url);
  let found = pictures.get(image.hash);
  if (!found) {
    const { x, y, w, h: height } = GREETING_CROP;
    const context = new OffscreenCanvas(w, height).getContext("2d", { willReadFrequently: true });
    context.drawImage(image.bitmap, x, y, w, height, 0, 0, w, height);
    const { data } = context.getImageData(0, 0, w, height);
    found = pixelPicture(w, height, (i, j) => `#${[0, 1, 2].map((c) => data[(j * w + i) * 4 + c].toString(16).padStart(2, "0")).join("")}`);
    pictures.set(image.hash, found);
  }
  return found;
}

function wave(shot) {
  const url = `${shot.base}/sound.wav`;
  let found = waves.get(url);
  if (!found) {
    found = fetch(url).then(async (response) => {
      if (!response.ok) throw new Error(`cannot load ${url}: ${response.status}`);
      const sound = parseWav(await response.arrayBuffer());
      const first = windowStart(sound, (shot.info.audioOffsetSeconds ?? 0) + WAVE_WINDOW.after, WAVE_WINDOW.seconds);
      return waveShape(columns(sound, first, WAVE_WINDOW.seconds, WAVE_WINDOW.columns));
    });
    waves.set(url, found);
  }
  return found;
}

/** `count` beats of the bed from about frame `start`, one after another. */
export function beatsFrom(beat, start, count) {
  const found = [beat(start)];
  for (let frame = start + 1; found.length < count && frame < start + 600; frame += 1) {
    const next = beat(frame);
    if (next - found.at(-1) >= MIN_SPACING) found.push(next);
  }
  return found;
}

async function recorded(ctx, beat, t, times) {
  const screen = ctx.shot(beat.ref.shot);
  const frame = (index) => greeting(`${screen.base}/frames/${String(index).padStart(6, "0")}.png`);
  const after = clipRange(screen.info, { shot: beat.ref.shot, mark: "after" });
  const before = clipRange(screen.info, { shot: beat.ref.shot, mark: "before" });
  const running = t >= times.viceRun;
  const [vice, thumbnail, samples] = await Promise.all([
    frame(running ? clipFrame(after, t - times.viceRun) : before.first + before.count - 1),
    frame(after.first + after.count - 1),
    wave(ctx.shot(beat.sound)),
  ]);
  return { tools: ctx.facts.tools, vice, screen: thumbnail, wave: samples, memory: screenMemory(monitorFrames(screen.trace, beat.ref.call)) };
}

/**
 * Beat fields: for the full diagram `ref` ({ shot, call }: the recorded screen read) and `sound` (the shot with the
 * recording); optional `step` and `zoom`. With `zoom: 0` the reduced form fills its slot: `nodes`, `step`, `reverse`.
 */
async function render(ctx, beat, t) {
  const element = h("div", { class: "architecture", "data-diagram": true });
  const glow = 0.55 + 0.45 * (ctx.envelope?.(ctx.frame) ?? 1);
  if (beat.zoom === 0) {
    // `pulses` { from, every, until, hop } repeats a pulse over one hop between those frames.
    const { pulses } = beat;
    const pulsing = pulses && ctx.frame >= pulses.from && ctx.frame < pulses.until;
    element.innerHTML = architectureFrame(t, { width: ctx.rect.w, height: ctx.rect.h, zoom: 0, step: pulsing ? pulses.hop : beat.step, nodes: beat.nodes, reverse: beat.reverse, glow,
      column: beat.column, quiet: beat.quiet, pulseFrame: pulsing ? (ctx.frame - pulses.from) % pulses.every : undefined });
    return element;
  }
  const pace = ctx.scene.pace ?? 1;
  const times = timesOf(pace);
  const beats = ctx.beat
    ? { targets: beatsFrom(ctx.beat, times.targets, DEFAULT_BEATS.targets.length), results: beatsFrom(ctx.beat, times.results, DEFAULT_BEATS.results.length) }
    : defaultBeats(times);
  const frame = Math.min(t, Math.round(ARCHITECTURE_FRAMES * pace) - 1);
  element.style.position = "absolute";
  element.style.left = "0";
  element.style.top = "0";
  element.innerHTML = architectureFrame(frame, { width: ctx.width, height: ctx.height, step: beat.step, zoom: beat.zoom, beats, glow, pace, data: await recorded(ctx, beat, frame, times) });
  return element;
}

export default { name: "architecture", slot: "overlay", render };
