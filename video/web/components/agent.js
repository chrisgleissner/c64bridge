// What the user types or installs, and the BASIC program of the agent.
import { columnsFor, commandLines, h } from "../lib/dom.js";
import { easeOut, progress } from "../lib/ease.js";
import { wrapWords } from "../lib/json.js";
import { toolName } from "../lib/trace.js";

/** The full cut's panel entrance: 15 frames, 24 px from the right, with a fade (SPEC.md section 7.5). */
export const ENTER_FRAMES = 15;
export const ENTER_SLIDE = 24;

export function enter(t) {
  const p = easeOut(progress(t + 1, 0, ENTER_FRAMES));
  return p < 1 ? { opacity: String(p), translate: `${ENTER_SLIDE * (1 - p)}px 0` } : {};
}

/** Set once when the page loads: the full cut uses `enter`, the Short keeps its wipe. */
let entrance = "wipe";
export const setEntrance = (cut) => (entrance = cut === "full" ? "enter" : "wipe");

/** How text appears: in the Short, the 6-frame wipe (SPEC.md section 7.5); in the full cut, `enter`. */
export function wipe(t, frames = 6) {
  if (entrance === "enter") return enter(t);
  const open = progress(t + 1, 0, frames);
  return open < 1 ? { "clip-path": `inset(0 ${(1 - open) * 100}% 0 0)` } : {};
}

const panel = (kind, t, ...children) => h("div", { class: `panel ${kind}`, "data-critical": true, "data-fit": true, style: wipe(t) }, ...children);

/** Beat fields: `text`, `label` (default "example prompt"). */
const prompt = {
  name: "prompt",
  slot: "panel",
  render(ctx, beat, t) {
    return panel("agent", t,
      h("div", { class: "label" }, beat.label ?? "example prompt"),
      h("div", { class: "prompt-text", style: { "font-size": `${ctx.layout.size.prompt}px` } }, beat.text));
  },
};

/** One command, wrapped between words. Beat field: `text`. */
const command = {
  name: "command",
  slot: "panel",
  render(ctx, beat, t) {
    const size = ctx.layout.size.command;
    const lines = commandLines(beat.text, columnsFor(ctx.rect.w - 40, size));
    return panel("agent", t, h("div", { class: "mono", style: { "font-size": `${size}px`, "line-height": "1.45" } }, lines.map((line) => h("div", { class: "command-line" }, line))));
  },
};

/** A short list; the items appear one after the other, `every` frames apart. Fields: `items`, `every`. */
const chips = {
  name: "chips",
  slot: "panel",
  render(ctx, beat, t) {
    const every = beat.every ?? 15;
    return h("div", { class: `chips${beat.compact ? " compact" : ""}`, "data-critical": true, "data-fit": true, style: { "font-size": `${ctx.layout.size.prompt}px` } },
      beat.items.map((item, i) => h("div", { class: "chip", style: t >= i * every ? wipe(t - i * every) : { visibility: "hidden" } }, item)));
  },
};

const programOf = (ctx, ref) => {
  const found = ctx.message(ref);
  const source = found.request.params.arguments.program;
  if (typeof source !== "string") throw new Error(`seq ${found.record.seq}: ${toolName(found.request).tool} has no program`);
  return { lines: source.split("\n"), seq: found.record.seq };
};

/** The characters of `to` replace those of `from` from left to right. */
function replaced(from, to, p) {
  let start = 0;
  while (start < from.length && from[start] === to[start]) start += 1;
  let end = 0;
  while (end < Math.min(from.length, to.length) - start && from.at(-1 - end) === to.at(-1 - end)) end += 1;
  const before = from.slice(start, from.length - end);
  const after = to.slice(start, to.length - end);
  const shown = Math.round(p * after.length);
  return { head: from.slice(0, start), changed: after.slice(0, shown) + before.slice(shown), tail: from.slice(from.length - end) };
}

/**
 * The BASIC program as sent in a recorded call. With `fix` (the ref of the corrected call), the differing line is
 * marked and rewritten from frame `fixAt` (default 40) of the beat. Fields: `ref`, `fix`, `fixAt`.
 */
const program = {
  name: "program",
  slot: "panel",
  render(ctx, beat, t) {
    const sent = programOf(ctx, beat.ref);
    const fixed = beat.fix ? programOf(ctx, beat.fix) : undefined;
    const size = ctx.layout.size.program;
    const columns = columnsFor(ctx.rect.w - 40, size);
    const lines = sent.lines.map((line, i) => {
      const next = fixed?.lines[i];
      if (next === undefined || next === line) return wrapWords(line, columns).map((piece) => h("div", { class: "line" }, piece));
      const parts = replaced(line, next, progress(t, beat.fixAt ?? 40, 12));
      return h("div", { class: "line hl" }, h("span", {}, parts.head),
        h("span", { style: { background: "var(--agent)", color: "var(--panel)", "font-weight": "700" } }, parts.changed),
        h("span", {}, parts.tail));
    });
    return h("div", { class: "panel agent mono", style: { "font-size": `${size}px`, ...wipe(t) }, "data-critical": true, "data-fit": true, "data-seq": (fixed ?? sent).seq }, lines);
  },
};

export default [prompt, command, chips, program];
