// A recorded JSON-RPC message (SPEC.md section 7.5): it travels in for 12 frames showing its first line, then expands.
import { columnsFor, h } from "../lib/dom.js";
import { easeOut, progress } from "../lib/ease.js";
import { excerpt, jsonLines, limitLines, moreLines, wrapWords } from "../lib/json.js";
import { resultText, toolName } from "../lib/trace.js";

export const TRAVEL_FRAMES = 12;
const EXPAND_FRAMES = 6;
const DEFAULT_LINES = 9;
/** Border, padding and head line of a packet, in addition to its body lines. */
const CHROME = (size) => 24 + Math.ceil(size * 1.35);
const OFFSETS = { top: [0, -90], bottom: [0, 90], left: [-220, 0], right: [220, 0] };

export function packetKind(found, part) {
  if (part !== "response") return "rpc";
  return found.record.isError ? "err" : "ok";
}

export function packetHead(found, part) {
  const request = found.requestRecord;
  const name = request.method === "tools/call" ? toolName(found.request).tool : request.method;
  if (part !== "response") return { title: name, side: `request id ${request.id}` };
  return { title: `${found.record.isError ? "error" : "result"} · ${name}`, side: `id ${request.id}` };
}

const pick = (value, path) => path.split(".").reduce((node, key) => node?.[key], value);

/** The body as a list of { segments, hl, row, length }. */
function body(found, beat, part, columns, max) {
  const view = beat.view ?? (part === "response" ? "text" : "arguments");
  if (view === "text") {
    if (!found.message) throw new Error(`seq ${found.record.seq}: the message is elided and has no text to show`);
    const text = resultText(found.message);
    const needles = beat.highlight ?? [];
    const flag = found.record.isError ? [{ segments: [{ text: '"isError": ', cls: "key" }, { text: "true", cls: "value" }], hl: true }] : [];
    const wrap = (value, extra) => wrapWords(value, columns).map((piece) => ({ segments: [{ text: piece, cls: "value" }], ...extra }));
    if (needles.length) {
      const lines = excerpt(text, needles, { max: max - flag.length });
      return [...flag, ...lines.flatMap((line) => {
        if (line.more !== undefined) return [{ segments: [{ text: moreLines(line.more), cls: "more" }] }];
        const hl = beat.mark !== false && needles.some((needle) => line.text.includes(needle));
        // Screen text starts on the second line of a read_screen result.
        return wrap(line.text, hl ? { hl, row: line.index - 1, length: [...line.text.trimEnd()].length } : {});
      })];
    }
    const lines = [...flag, ...text.split("\n").flatMap((line) => wrap(line))];
    return lines.length <= max ? lines : [...lines.slice(0, max - 1), { segments: [{ text: moreLines(lines.length - max + 1), cls: "more" }] }];
  }
  let value;
  if (view === "arguments") value = found.request.params.arguments;
  else if (view === "params") value = found.request.params;
  else if (view === "message") value = found.message;
  else {
    const node = found.message === undefined ? undefined : pick(found.message, view);
    value = node === undefined ? undefined : { [view.split(".").at(-1)]: node };
  }
  if (value === undefined) throw new Error(`seq ${found.record.seq}: the message has no ${view}`);
  const keys = beat.highlightKeys ?? [];
  return limitLines(jsonLines(value, { columns }), max).map((segments) => {
    const path = (segments.path ?? []).join(".");
    const text = segments.map((segment) => segment.text).join("");
    return { segments, hl: keys.includes(path) || (beat.highlightLines ?? []).some((needle) => text.includes(needle)) };
  });
}

/**
 * Beat fields: `ref` { shot, call | method, part }, `view` ("arguments", "params", "message", "text" or a path into
 * the message such as "result.serverInfo"), `from` (top, bottom, left, right), `still` (no entry), `collapsed` (head
 * only), `lines` (body line limit), `size` (font size), `sizeLabel` (show the byte count), `highlight` (strings; text
 * view shows the lines around them and marks them, unless `mark: false`), `highlightKeys` (paths in a JSON view),
 * `highlightLines` (strings; a line of a JSON view that contains one is marked).
 */
function render(ctx, beat, t) {
  const part = beat.ref.part ?? "request";
  const found = ctx.message(beat.ref);
  const size = beat.size ?? ctx.layout.size.code;
  const columns = columnsFor(ctx.rect.w - 30, size);
  const head = packetHead(found, part);
  const moving = !beat.still && t < TRAVEL_FRAMES;
  const [dx, dy] = OFFSETS[beat.from ?? (part === "response" ? "left" : "top")];
  const rest = beat.still ? 0 : 1 - easeOut(progress(t, 0, TRAVEL_FRAMES));
  const open = beat.still ? 1 : progress(t, TRAVEL_FRAMES, EXPAND_FRAMES);
  const side = beat.sizeLabel ? `${found.record.bytes} bytes` : head.side;

  const element = h("div", {
    class: `panel packet mono ${packetKind(found, part)}${beat.narrow ? " narrow" : ""}`,
    style: { "font-size": `${size}px`, transform: rest ? `translate(${dx * rest}px, ${dy * rest}px)` : undefined },
    "data-critical": !moving,
    "data-moving": moving,
    "data-fit": !moving,
    "data-seq": found.record.seq,
  },
  h("div", { class: "packet-head" }, h("span", {}, head.title), columns >= head.title.length + side.length + 2 ? h("span", { class: "side" }, side) : undefined));

  if (!beat.collapsed && open > 0) {
    // A technical frame with a fixed line pitch has no head and no padding.
    const room = ctx.rect.line ? Math.floor(ctx.rect.h / ctx.rect.line) : Math.floor((ctx.rect.h - CHROME(size)) / (size * 1.3));
    const max = Math.min(beat.lines ?? DEFAULT_LINES, room);
    const lines = body(found, beat, part, columns, max).map((line) =>
      h("div", { class: `line${line.hl ? " hl" : ""}`, "data-hl": line.row !== undefined, "data-row": line.row, "data-length": line.length },
        line.segments.map((segment) => h("span", { class: segment.cls }, segment.text))));
    element.append(h("div", { style: open < 1 ? { "clip-path": `inset(0 0 ${(1 - open) * 100}% 0)` } : {} }, lines));
  }
  return element;
}

export default { name: "packet", slot: "wire", render };
