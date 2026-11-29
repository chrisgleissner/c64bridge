#!/usr/bin/env node
// Exports the architecture diagram for the landing page (ROUND2.md section 4a) into video/out/architecture/:
//   architecture.html        self-contained animation: inline SVG, CSS, script and fonts, no requests
//   architecture.svg         the finished diagram, static
//   architecture-poster.png  the same picture, 1920 x 1080
// It reads the recorded shots `hello` and `preset` (video/.cache/shots.json) and needs Chrome for the poster.
//
//   node video/export-architecture.mjs [--out <directory>]
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";
import { startChrome } from "./lib/cdp.mjs";
import { readmeCounts } from "./lib/facts.mjs";
import { VIDEO_ROOT } from "./lib/serve.mjs";
import { WAVE_WINDOW } from "./web/components/architecture.js";
import { DEFAULT_BEATS, GREETING_CROP, TIMES, architectureFrame, pixelPicture, screenMemory, waveShape } from "./web/lib/architecture.js";
import { clipFrame, clipRange } from "./web/lib/clip.js";
import { monitorFrames, parseTrace } from "./web/lib/trace.js";
import { columns, parseWav, windowStart } from "./web/lib/wav.js";

export const MAX_HTML_BYTES = 400 * 1024;
/** Frames after the last result has arrived until the diagram stands still, and the hold before it starts again. */
export const SETTLED_FRAME = DEFAULT_BEATS.results.at(-1) + TIMES.travel + 30;
export const HOLD_FRAMES = 100;
/** The video keeps room for its caption below the diagram; the export centres it instead. */
const OFFSET_Y = 58;
const TITLE = "How c64bridge works";
const DESCRIPTION = "You ask your AI agent in plain words. The agent calls c64bridge over MCP. c64bridge checks the call and sends it to the VICE emulator over the binary monitor, or to a C64 Ultimate, Ultimate 64 or Ultimate II+ over the REST API. Screen, memory and sound come back to the agent.";
const FONTS = [["Space Grotesk", 500, "space-grotesk-latin-500"], ["Space Grotesk", 700, "space-grotesk-latin-700"],
  ["JetBrains Mono", 400, "jetbrains-mono-latin-400"], ["JetBrains Mono", 700, "jetbrains-mono-latin-700"]];

/** The pixels of an indexed PNG without row filters, as the recorder writes them: { width, colorAt(x, y) }. */
export function readIndexedPng(buffer) {
  const chunks = {};
  for (let at = 8; at < buffer.length; ) {
    const length = buffer.readUInt32BE(at);
    const type = buffer.toString("ascii", at + 4, at + 8);
    (chunks[type] ??= []).push(buffer.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const header = chunks.IHDR?.[0];
  if (!header || header[8] !== 8 || header[9] !== 3) throw new Error("the frame is not an 8-bit indexed PNG");
  const width = header.readUInt32BE(0);
  const data = inflateSync(Buffer.concat(chunks.IDAT));
  const palette = chunks.PLTE[0];
  return {
    width,
    colorAt(x, y) {
      const row = y * (width + 1);
      if (data[row] !== 0) throw new Error("the frame uses a PNG row filter");
      const entry = data[row + 1 + x] * 3;
      return `#${palette.subarray(entry, entry + 3).toString("hex")}`;
    },
  };
}

/** The recorded content of the diagram: { data, pictures, before, run }; `run` indexes `pictures` per clip frame. */
export function recordedContent(shots) {
  const shot = (name) => {
    const directory = shots[name];
    if (!directory) throw new Error(`shot ${name} is not recorded: run node video/shots/run.mjs ${name}`);
    return { directory, info: JSON.parse(fs.readFileSync(path.join(directory, "shot.json"), "utf8")) };
  };
  const hello = shot("hello");
  const preset = shot("preset");
  const pictures = [];
  const known = new Map();
  const greeting = (index) => {
    const image = readIndexedPng(fs.readFileSync(path.join(hello.directory, "frames", `${String(index).padStart(6, "0")}.png`)));
    const { x, y, w, h } = GREETING_CROP;
    const picture = pixelPicture(w, h, (i, j) => image.colorAt(x + i, y + j));
    const key = JSON.stringify(picture);
    if (!known.has(key)) known.set(key, pictures.push(picture) - 1);
    return known.get(key);
  };
  const before = clipRange(hello.info, { shot: "hello", mark: "before" });
  const after = clipRange(hello.info, { shot: "hello", mark: "after" });
  const first = greeting(before.first + before.count - 1);
  const run = Array.from({ length: after.count }, (_, i) => greeting(after.first + i));
  const sound = parseWav(new Uint8Array(fs.readFileSync(path.join(preset.directory, "sound.wav"))).buffer);
  const at = windowStart(sound, (preset.info.audioOffsetSeconds ?? 0) + WAVE_WINDOW.after, WAVE_WINDOW.seconds);
  const trace = parseTrace(fs.readFileSync(path.join(hello.directory, "trace.jsonl"), "utf8"));
  const data = {
    tools: readmeCounts(fs.readFileSync(path.join(VIDEO_ROOT, "../README.md"), "utf8")).tools,
    screen: pictures[run.at(-1)],
    memory: screenMemory(monitorFrames(trace, 3)),
    wave: waveShape(columns(sound, at, WAVE_WINDOW.seconds, WAVE_WINDOW.columns)),
  };
  return { data, pictures, before: first, run };
}

const fontFaces = () => FONTS.map(([family, weight, file]) => {
  const bytes = fs.readFileSync(path.join(VIDEO_ROOT, "web/fonts", `${file}-normal.woff2`)).toString("base64");
  return `@font-face{font-family:"${family}";font-weight:${weight};src:url(data:font/woff2;base64,${bytes}) format("woff2")}`;
}).join("");

/** The colours of the video: the recorded C64 palette and the design tokens of the first :root block of web/style.css. */
function colours(palette, css) {
  const root = /:root\s*{([^}]*)}/.exec(css)?.[1] ?? "";
  const named = [...root.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => `${name}:${value.trim()}`);
  for (const name of ["bg", "panel", "text", "muted", "agent", "rpc", "ok", "err", "bm"]) {
    if (!named.some((entry) => entry.startsWith(`--${name}:`))) throw new Error(`web/style.css has no --${name}`);
  }
  return [...palette.map((rgb, i) => `--c64-${i}:rgb(${rgb.join(",")})`), ...named].join(";");
}

/** The modules of the diagram as one classic script: imports removed, exports made local. */
const bundle = () => ["ease.js", "clip.js", "architecture-model.js", "icons.js", "architecture.js"].map((file) =>
  fs.readFileSync(path.join(VIDEO_ROOT, "web/lib", file), "utf8").replace(/^import .*;$/gm, "").replace(/^export /gm, "")).join("\n");

export function buildExport({ shots, palette, css }) {
  const content = recordedContent(shots);
  const fonts = fontFaces();
  const vars = colours(palette, css);
  const final = architectureFrame(SETTLED_FRAME, { reducedMotion: true, offsetY: OFFSET_Y, data: { ...content.data, vice: content.pictures[content.run.at(-1)] } });
  const style = `<style>${fonts}.c64bridge-architecture{${vars};font-variant-ligatures:none}</style><rect width="1920" height="1080" fill="var(--bg)"/>`;
  const svg = final.replace(/^<svg ([^>]*)>/, (_, attributes) =>
    `<svg class="c64bridge-architecture" role="img" aria-label="${DESCRIPTION}" ${attributes}>${style}`);

  // `</` cannot end the script element early.
  const json = JSON.stringify(content).replace(/</g, "\\u003c");
  const player = `
const content = ${json};
const target = document.getElementById("diagram");
const still = window.matchMedia("(prefers-reduced-motion: reduce)");
const draw = (frame, reducedMotion) => {
  const run = content.run;
  const index = reducedMotion ? run.at(-1) : frame < TIMES.viceRun ? content.before : run[clipFrame({ first: 0, count: run.length }, frame - TIMES.viceRun)];
  target.innerHTML = architectureFrame(frame, { reducedMotion, offsetY: ${OFFSET_Y}, data: { ...content.data, vice: content.pictures[index] } });
};
let start;
let shown;
const tick = (now) => {
  if (still.matches) {
    if (shown !== -1) draw(${SETTLED_FRAME}, true);
    shown = -1;
    start = undefined;
  } else {
    start ??= now;
    const frame = Math.floor((now - start) / 20) % ${SETTLED_FRAME + HOLD_FRAMES};
    if (frame !== shown) draw((shown = frame), false);
  }
  requestAnimationFrame(tick);
};
document.fonts.ready.then(() => requestAnimationFrame(tick));`;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${TITLE}</title>
<link rel="icon" href="data:,">
<style>${fonts}:root{${vars}}*{margin:0;padding:0;font-variant-ligatures:none}html,body{background:var(--bg)}body{min-height:100vh;display:grid;place-items:center}#diagram{width:min(100vw,177.78vh);aspect-ratio:16/9}#diagram svg{display:block;width:100%;height:100%}</style>
</head>
<body>
<div id="diagram" role="img" aria-label="${DESCRIPTION}">${final}</div>
<script>
(() => {
${bundle()}
${player}
})();
</script>
</body>
</html>
`;
  return { html, svg };
}

/** Writes the three files and returns their paths. */
export async function exportArchitecture({ out = path.join(VIDEO_ROOT, "out/architecture"), cache = path.join(VIDEO_ROOT, ".cache"), shots, palette } = {}) {
  const json = (name) => JSON.parse(fs.readFileSync(path.join(cache, name), "utf8"));
  const { html, svg } = buildExport({ shots: shots ?? json("shots.json"), palette: palette ?? json("palette.json"), css: fs.readFileSync(path.join(VIDEO_ROOT, "web/style.css"), "utf8") });
  if (Buffer.byteLength(html) >= MAX_HTML_BYTES) throw new Error(`architecture.html has ${Buffer.byteLength(html)} bytes, the limit is ${MAX_HTML_BYTES}`);
  fs.mkdirSync(out, { recursive: true });
  const files = Object.fromEntries(["architecture.html", "architecture.svg", "architecture-poster.png"].map((name) => [name, path.join(out, name)]));
  fs.writeFileSync(files["architecture.html"], html);
  fs.writeFileSync(files["architecture.svg"], `${svg}\n`);
  const chrome = await startChrome();
  try {
    await chrome.setViewport(1920, 1080);
    await chrome.navigate(pathToFileURL(files["architecture.svg"]).href);
    await chrome.evaluate("document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))");
    fs.writeFileSync(files["architecture-poster.png"], await chrome.screenshot());
    if (chrome.errors.length) throw new Error(`Chrome reports: ${chrome.errors.join("; ")}`);
  } finally {
    await chrome.close();
  }
  return Object.values(files);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const at = process.argv.indexOf("--out");
  const files = await exportArchitecture(at < 0 ? {} : { out: path.resolve(process.argv[at + 1]) });
  for (const file of files) console.log(`${file} (${fs.statSync(file).size} bytes)`);
}
