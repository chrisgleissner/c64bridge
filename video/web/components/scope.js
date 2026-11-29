// The oscilloscope of the SID scene: real sample windows of the rendered voice stems or of the VICE recording.
import { box, h } from "../lib/dom.js";
import { columns, parseWav, peak, windowStart } from "../lib/wav.js";

const WINDOW = 0.04;
const VIDEO_FPS = 50;
/** C64 colours that no station of the video uses: orange, green, light grey. */
const VOICE_COLOURS = [8, 5, 15];
const files = new Map();

function loadWav(url) {
  let entry = files.get(url);
  if (!entry) {
    entry = fetch(url).then(async (response) => {
      if (!response.ok) throw new Error(`cannot load ${url}: ${response.status}`);
      return { wav: parseWav(await response.arrayBuffer()), peaks: new Map() };
    });
    files.set(url, entry);
  }
  return entry;
}

/** The sources of a beat: the voice stems of an audio render, or the sound recording of a shot. */
function sources(ctx, beat) {
  const shot = ctx.shot(beat.shot);
  if (beat.source === "stems") {
    const stems = shot.info.files?.stems;
    if (stems?.length !== 3) throw new Error(`shot ${beat.shot} holds no three voice stems`);
    return stems.map((stem) => ({
      // The stems lie in the work directory, which the server offers below /data/work/.
      url: `/data/work/${stem.path.split("/work/").at(-1)}`,
      offset: 0,
      label: `voice ${stem.voices.join(", ")}`,
    }));
  }
  if (beat.source !== "recording") throw new Error(`unknown scope source ${beat.source}`);
  return [{ url: `${shot.base}/sound.wav`, offset: shot.info.audioOffsetSeconds, label: beat.label }];
}

function trace(entry, source, time, rect, colour) {
  const { wav } = entry;
  const span = `${source.offset}`;
  if (!entry.peaks.has(span)) entry.peaks.set(span, peak(wav, source.offset, source.offset + 18));
  const width = rect.w - 4;
  const height = rect.h - 4;
  const first = windowStart(wav, source.offset + time, WINDOW);
  const element = h("canvas", { class: "c64", width, height, style: { left: "2px", top: "2px" } });
  element.dataset.key = `${source.url} ${first}`;
  const context = element.getContext("2d");
  const scale = (height * 0.45) / entry.peaks.get(span);
  const y = (value) => height / 2 - value * scale;
  context.strokeStyle = colour;
  context.lineWidth = 2;
  context.lineJoin = "round";
  context.beginPath();
  let previous = 0;
  columns(wav, first, WINDOW, width).forEach(([low, high], x) => {
    // Each column is entered at the end nearer to the previous one, so that the line stays continuous.
    const [a, b] = Math.abs(low - previous) <= Math.abs(high - previous) ? [low, high] : [high, low];
    if (x === 0) context.moveTo(x, y(a));
    else context.lineTo(x, y(a));
    context.lineTo(x + 0.5, y(b));
    previous = b;
  });
  context.stroke();
  return element;
}

/**
 * Beat fields: `source` ("stems" or "recording"), `shot`, `label` (recording only, optional). Time 0 of the beat is the start of
 * the stems, or the first note of the recording (`audioOffsetSeconds` of shot.json). The lanes are in `layout.scopes`.
 */
const scope = {
  name: "scope",
  slot: "scope",
  async render(ctx, beat, t) {
    const wanted = sources(ctx, beat);
    const lanes = ctx.layout.scopes?.[wanted.length === 1 ? "single" : "voices"];
    if (!lanes) throw new Error(`the layout has no scope lanes for ${wanted.length} traces`);
    const loaded = await Promise.all(wanted.map((source) => loadWav(source.url)));
    const style = getComputedStyle(document.documentElement);
    return wanted.map((source, i) => {
      const rect = lanes[i];
      const index = VOICE_COLOURS[i];
      const colour = style.getPropertyValue(`--ui-${index}`).trim();
      // Lane rectangles are given in video pixels; the elements lie inside the slot container.
      return h("div", { class: "scope-lane", style: box({ ...rect, x: rect.x - ctx.rect.x, y: rect.y - ctx.rect.y }) },
        trace(loaded[i], source, t / VIDEO_FPS, rect, colour),
        source.label ? h("div", { class: "scope-label mono", "data-critical": true, "data-fit": true, style: { color: colour } }, source.label) : undefined);
    });
  },
};

export default scope;
