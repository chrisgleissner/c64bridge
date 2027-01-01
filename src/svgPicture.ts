// SVG source for render_bitmap: drawn by resvg (WebAssembly) in a worker thread. The renderer gets no fonts and no file
// system; a <text> is redrawn here with the C64 character ROM.
import { Buffer } from "node:buffer";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { findGlyphByBasicChar } from "./chargen.js";
import { ToolValidationError } from "./tools/errors.js";
import { VIC_PALETTE, peekImageDimensions } from "./vicBitmap.js";

const MAX_SOURCE_BYTES = 1024 * 1024;
/** Pixels of all embedded images together: one picture of the largest size that render_bitmap accepts as a file. */
const MAX_EMBEDDED_PIXELS = 4096 * 4096;
// Generous, because it counts the waiting on a busy computer too.
const RENDER_TIMEOUT_MS = 30_000;
const SVG_NS = "http://www.w3.org/2000/svg";

/** Comments, CDATA, instructions, declarations and tags; what is between two of them is text. */
export const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE(?:[^>[]|\[[\s\S]*?\])*>|<\/?[^\s/<>!?]+(?:\s+[^\s=/<>"']+\s*=\s*(?:"[^"]*"|'[^']*'))*\s*\/?>/g;
const ATTRIBUTE = /([^\s=/<>"']+)\s*=\s*("[^"]*"|'[^']*')/g;

export interface Tag { readonly name: string; readonly closing: boolean; readonly empty: boolean; readonly attributes: Map<string, string> }

export function parseTag(token: string): Tag | undefined {
  if (token.startsWith("<!") || token.startsWith("<?")) return undefined;
  const closing = token.startsWith("</");
  const name = /^<\/?([^\s/<>]+)/.exec(token)![1]!;
  const attributes = new Map([...token.matchAll(ATTRIBUTE)].map((match) => [match[1]!, match[2]!.slice(1, -1)]));
  return { name, closing, empty: token.endsWith("/>"), attributes };
}

export const writeTag = (name: string, attributes: ReadonlyMap<string, string>, empty: boolean): string =>
  `<${name}${[...attributes].map(([key, value]) => ` ${key}="${value.replace(/"/g, "&quot;")}"`).join("")}${empty ? "/" : ""}>`;

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export const decode = (text: string): string => text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (all, name: string) => {
  if (name[0] !== "#") return ENTITIES[name.toLowerCase()]!;
  const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  return code <= 0x10ffff ? String.fromCodePoint(code) : all;
});

/** A presentation property of a tag, from style="" or the attribute. */
function property(tag: Tag, name: string): string | undefined {
  const styled = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`).exec(tag.attributes.get("style") ?? "");
  return (styled?.[1] ?? tag.attributes.get(name))?.trim();
}

const UNITS: Readonly<Record<string, number>> = { "": 1, px: 1, pt: 4 / 3, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, em: 16, ex: 8 };

/** width or height in pixels; undefined for a percentage or an absent attribute. */
function length(root: Tag, name: "width" | "height"): number | undefined {
  const text = root.attributes.get(name);
  if (text === undefined || text.trim() === "auto") return undefined;
  const match = /^\s*(\+?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(px|pt|pc|mm|cm|in|em|ex|%)?\s*$/i.exec(text);
  const value = match ? Number(match[1]) : Number.NaN;
  if (!Number.isFinite(value) || value <= 0) throw new ToolValidationError(`SVG ${name}="${text}" must be a number above 0.`);
  return match![2] === "%" ? undefined : value * UNITS[(match![2] ?? "").toLowerCase()]!;
}

/** The root tag with a size that fits 320x200, or fills it when the aspect ratio is not kept. */
function sizedRoot(root: Tag, preserveAspect: boolean, xlink: boolean, warnings: string[], natural?: number): string {
  const width = length(root, "width");
  const height = length(root, "height");
  const given = root.attributes.get("viewBox");
  let box = given?.trim().split(/[\s,]+/).map(Number);
  if (box && (box.length !== 4 || !box.every(Number.isFinite) || box[2]! <= 0 || box[3]! <= 0)) {
    throw new ToolValidationError(`SVG viewBox="${given}" must be four numbers, the last two above 0.`);
  }
  let size: readonly [number, number];
  if (width !== undefined && height !== undefined) size = [width, height];
  else if (box) size = [box[2]!, box[3]!];
  else if (natural !== undefined) {
    throw new ToolValidationError("The SVG of a sheet needs a viewBox or width and height: they give its size in pixels.", { path: "$.svg" });
  } else {
    size = [320, 200];
    warnings.push("The SVG has no viewBox and no width and height, so it was taken as 320x200.");
  }
  box ??= [0, 0, size[0], size[1]];
  const scale = natural === undefined ? Math.min(320 / size[0], 200 / size[1]) : 1;
  const fitted = preserveAspect ? [Math.round(size[0] * scale), Math.round(size[1] * scale)] : [320, 200];
  if (natural !== undefined && Math.max(...fitted) > natural) throw new ToolValidationError(`The SVG of a sheet is ${fitted[0]} x ${fitted[1]} pixels; the limit is ${natural} in each direction.`, { path: "$.svg" });
  if (fitted[0]! < 1 || fitted[1]! < 1) throw new ToolValidationError("The aspect ratio of the SVG (width, height or viewBox) leaves less than one pixel on a 320x200 screen.");
  const attributes = new Map(root.attributes);
  // Only a viewBox of another shape than width and height needs the author's rule; else rounding must not leave a gap.
  if (!preserveAspect || Math.abs((box[2]! * size[1]) / (box[3]! * size[0]) - 1) < 0.01) attributes.set("preserveAspectRatio", "none");
  attributes.set("width", String(fitted[0]));
  attributes.set("height", String(fitted[1]));
  attributes.set("viewBox", box.join(" "));
  if (!root.name.includes(":") && !attributes.has("xmlns")) attributes.set("xmlns", SVG_NS);
  if (xlink && !attributes.has("xmlns:xlink")) attributes.set("xmlns:xlink", "http://www.w3.org/1999/xlink");
  return writeTag(root.name, attributes, root.empty);
}

/** A <text> as squares of the C64 character ROM: font-size is the height of the cell, y its lower edge. */
function textAsPath(tag: Tag, content: string, size: number, anchor: string | undefined, missing: Set<string>): string {
  const number = (name: string): number => Number.parseFloat(tag.attributes.get(name) ?? "") || 0;
  const characters = [...decode(content.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")).replace(/\s+/g, " ").trim()];
  const pixel = size / 8;
  const wide = characters.length * size;
  let x = number("x") + number("dx") - (anchor === "middle" ? wide / 2 : anchor === "end" ? wide : 0);
  const y = number("y") + number("dy") - size;
  let d = "";
  for (const character of characters) {
    const glyph = character === " " ? undefined : findGlyphByBasicChar(character);
    if (!glyph && character !== " ") missing.add(character);
    glyph?.bitmap.forEach((bits, row) => {
      for (let column = 0; column < 8; column += 1) {
        let end = column;
        while (end < 8 && bits & (0x80 >> end)) end += 1;
        if (end === column) continue;
        d += `M${x + column * pixel} ${y + row * pixel}h${(end - column) * pixel}v${pixel}h${(column - end) * pixel}z`;
        column = end;
      }
    });
    x += size;
  }
  return `${writeTag("g", tag.attributes, false)}<path d="${d}"/></g>`;
}

/** Rewrites the source into what the renderer gets, and collects what will not be drawn. */
function prepare(source: string, preserveAspect: boolean, natural?: number): { svg: string; warnings: string[] } {
  const warnings: string[] = [];
  const external = new Set<string>();
  const missing = new Set<string>();
  const ignored = new Set<string>();
  let embeddedPixels = 0;
  let out = "";
  let copied = 0;
  let root = false;
  const xlink = /\sxlink:/.test(source);
  const inherited: Array<{ size: number; anchor: string | undefined }> = [];
  let text: { tag: Tag; start: number; content: number; children: boolean } | undefined;

  const embedded = (href: string): boolean => {
    const match = /^data:image\/(?:png|jpe?g|gif);base64,/i.exec(href);
    const size = match ? peekImageDimensions(Buffer.from(href.slice(match[0].length).replace(/\s/g, ""), "base64")) : undefined;
    if (!size) return false;
    embeddedPixels += size.width * size.height;
    if (embeddedPixels > MAX_EMBEDDED_PIXELS) {
      throw new ToolValidationError(`An embedded image of the SVG is ${size.width} x ${size.height} pixels; all of them together may have ${MAX_EMBEDDED_PIXELS} pixels.`);
    }
    return true;
  };

  if (/@keyframes/.test(source)) ignored.add("CSS animation");
  if (/<!ENTITY/.test(source)) throw new ToolValidationError("SVG with <!ENTITY> declarations is not accepted; write the content out.");
  for (const match of source.matchAll(/url\(\s*["']?([^#"')\s][^"')]*)|@import\s+(?:url\()?\s*["']?([^"');\s]+)/g)) {
    const target = match[1] ?? match[2]!;
    if (!target.startsWith("data:")) external.add(target);
  }

  for (const match of source.matchAll(TOKEN)) {
    const token = match[0];
    const tag = parseTag(token);
    if (!tag) continue;
    const local = tag.name.slice(tag.name.indexOf(":") + 1);
    if (text) {
      if (tag.closing && local === "text") {
        const content = source.slice(text.content, match.index);
        if (text.children) ignored.add("<text> with child elements such as <tspan> (write one <text> for each line)");
        else {
          const style = inherited[inherited.length - 1]!;
          out += source.slice(copied, text.start) + textAsPath(text.tag, content, style.size, style.anchor, missing);
          copied = match.index + token.length;
        }
        if (text.children) {
          out += source.slice(copied, text.start);
          copied = match.index + token.length;
        }
        inherited.pop();
        text = undefined;
      } else text.children = true;
      continue;
    }
    if (tag.closing) {
      inherited.pop();
      continue;
    }
    if (local === "script" || local === "foreignObject") ignored.add(`<${local}>`);
    if (/^(?:animate(?:Transform|Motion|Color)?|set)$/.test(local)) ignored.add(`<${local}> (a still picture; convert_sprites and convert_tiles play it)`);
    let replaced: string | undefined;
    for (const [key, value] of tag.attributes) {
      if (!/(?:^|:)(?:href|src)$/.test(key) || local === "a") continue;
      const href = decode(value).trim();
      if (href === "" || href.startsWith("#") || embedded(href)) continue;
      external.add(href.length > 80 ? `${href.slice(0, 77)}...` : href);
      tag.attributes.set(key, "");
      replaced = writeTag(tag.name, tag.attributes, tag.empty);
    }
    if (!root) {
      if (local !== "svg") throw new ToolValidationError(`This is not an SVG: the root element is <${tag.name}>.`);
      root = true;
      replaced = sizedRoot(tag, preserveAspect, xlink, warnings, natural);
    }
    if (replaced !== undefined) {
      out += source.slice(copied, match.index) + replaced;
      copied = match.index + token.length;
    }
    if (tag.empty) continue;
    const parent = inherited[inherited.length - 1] ?? { size: 16, anchor: undefined };
    const size = Number.parseFloat(property(tag, "font-size") ?? "");
    inherited.push({ size: size > 0 ? size : parent.size, anchor: property(tag, "text-anchor") ?? parent.anchor });
    if (local === "text") text = { tag, start: match.index, content: match.index + token.length, children: false };
  }
  if (!root) throw new ToolValidationError("This is not SVG source: it has no <svg> element.");

  if (ignored.size) warnings.push(`Not drawn: ${[...ignored].join(", ")}.`);
  if (missing.size) warnings.push(`The C64 character set has no ${[...missing].join(" ")}; a space was left. Draw other letters as <path>.`);
  if (external.size) warnings.push(`External references are not loaded: ${[...external].slice(0, 5).join(", ")}. Draw the content in the SVG, or embed a data:image URI.`);
  return { svg: out + source.slice(copied), warnings };
}

const require = createRequire(import.meta.url);

/** Runs in the worker: `check` is parsed first, so that an error names the position in the caller's text. */
const WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
(async () => {
  try {
    const { Resvg, initWasm } = require(workerData.module);
    await initWasm(require("node:fs").readFileSync(workerData.wasm));
    new Resvg(workerData.check).free();
    const images = workerData.svgs.map((svg) => {
      const image = new Resvg(svg, workerData.crisp ? { shapeRendering: 1 } : {}).render();
      return { width: image.width, height: image.height, pixels: new Uint8Array(image.pixels) };
    });
    parentPort.postMessage({ images }, images.map((image) => image.pixels.buffer));
  } catch (error) {
    parentPort.postMessage({ error: String(error && error.message || error) });
  }
})();
`;

interface Rendered { readonly images: ReadonlyArray<{ width: number; height: number; pixels: Uint8Array }>; readonly error?: string }

/** A thread of its own, so that a drawing that takes too long or breaks the renderer ends with it. */
function renderInWorker(check: string, svgs: readonly string[], crisp: boolean, timeoutMs: number): Promise<Rendered> {
  const workerData = { check, svgs, crisp, module: require.resolve("@resvg/resvg-wasm"), wasm: require.resolve("@resvg/resvg-wasm/index_bg.wasm") };
  const worker = new Worker(WORKER, { eval: true, workerData });
  return new Promise<Rendered>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ToolValidationError(`Drawing the SVG took longer than ${timeoutMs} ms; use fewer elements, filters and <use> copies.`)), timeoutMs);
    worker.once("message", (result: Rendered) => { clearTimeout(timer); resolve(result); });
    worker.once("error", (error) => { clearTimeout(timer); reject(error); });
  }).finally(() => { void worker.terminate(); });
}

export interface SvgRaster {
  readonly width: number;
  readonly height: number;
  /** RGBA; opaque when a background colour was given. */
  readonly data: Uint8Array;
  readonly warnings: string[];
}

/** Without a background colour the pixels keep their alpha; `natural` draws at the size of the SVG, up to that many pixels. */
export interface SvgOptions {
  readonly background?: readonly [number, number, number];
  readonly natural?: number;
  readonly preserveAspect: boolean;
  readonly timeoutMs?: number;
}

export async function rasteriseSvg(source: string, options: SvgOptions): Promise<SvgRaster> {
  return (await rasteriseSvgFrames([source], options))[0]!;
}

const COLOUR_PLACE = /((?<![\w-])(?:fill|stroke|stop-color|flood-color|color)\s*(?:=\s*["']|:)\s*)(#[\w]*)/g;
const COLOUR_STEPS = /((?<![\w-])(?:values|from|to)\s*=\s*)("[^"]*"|'[^']*')/g;

/** `#7` or `#14` names a C64 colour, as the digits of pixels do; SVG itself would draw it black. */
export function namedColours(source: string, unknown?: Set<string>): string {
  const colour = (text: string): string => {
    const index = /^#[0-9a-f]$/i.test(text) ? parseInt(text.slice(1), 16) : /^#1[0-5]$/.test(text) ? Number(text.slice(1)) : undefined;
    if (index !== undefined) return `#${VIC_PALETTE[index]!.map((part) => part.toString(16).padStart(2, "0")).join("")}`;
    if (!/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(text)) unknown?.add(text);
    return text;
  };
  return source.replace(COLOUR_PLACE, (_, before: string, text: string) => before + colour(text))
    .replace(COLOUR_STEPS, (_, before: string, steps: string) => before + steps.replace(/#\w+/g, colour));
}

/** Several drawings with one start of the renderer. */
export async function rasteriseSvgFrames(sources: readonly string[], options: SvgOptions): Promise<SvgRaster[]> {
  const prepared = sources.map((source) => {
    const bytes = Buffer.byteLength(source);
    if (bytes > MAX_SOURCE_BYTES) throw new ToolValidationError(`The SVG has ${bytes} bytes; the limit is ${MAX_SOURCE_BYTES} bytes.`);
    const unknown = new Set<string>();
    const text = namedColours(source.replace(/^\uFEFF/, "").trimStart(), unknown);
    const ready = prepare(text, options.preserveAspect, options.natural);
    if (unknown.size) ready.warnings.push(`Not a colour, so drawn black or not at all: ${[...unknown].slice(0, 5).join(", ")}. Write #rrggbb, or #0 to #f for a C64 colour.`);
    return { text, ...ready };
  });
  const { text, svg } = prepared[0]!;
  const check = /<svg[^>]*\sxmlns\s*=/.test(text) ? text : text.replace(/<svg(?=[\s/>])/, `<svg xmlns="${SVG_NS}"`);
  const rendered = await renderInWorker(/\sxlink:/.test(text) && !text.includes("xmlns:xlink") ? svg : check, prepared.map((one) => one.svg), options.natural !== undefined, options.timeoutMs ?? RENDER_TIMEOUT_MS);
  if (rendered.error !== undefined) throw new ToolValidationError(`The SVG could not be drawn: ${rendered.error}`);
  return rendered.images.map((image, i) => finished(image, options, prepared[i]!.warnings, sources.length === 1));
}

function finished({ width, height, pixels }: Rendered["images"][number], options: SvgOptions, warnings: string[], alone: boolean): SvgRaster {
  let drawn = false;
  // The renderer gives colours that are already multiplied by their alpha.
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3]!;
    if (alpha) drawn = true;
    const under = options.background;
    if (under) {
      for (let c = 0; c < 3; c += 1) pixels[i + c] = Math.min(255, pixels[i + c]! + Math.round((under[c]! * (255 - alpha)) / 255));
      pixels[i + 3] = 255;
    } else if (alpha > 0 && alpha < 255) {
      for (let c = 0; c < 3; c += 1) pixels[i + c] = Math.min(255, Math.round((pixels[i + c]! * 255) / alpha));
    }
  }
  if (!drawn && alone) warnings.push("Nothing was drawn: the SVG is empty or fully transparent, so only the background shows.");
  return { width, height, data: pixels, warnings };
}
