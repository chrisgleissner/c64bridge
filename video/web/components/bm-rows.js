// The recorded binary monitor frames of one tool call, one row per frame.
import { columnsFor, h } from "../lib/dom.js";
import { annotate, findRow, hex, schedule } from "../lib/bm.js";
import { easeOut, progress } from "../lib/ease.js";
import { monitorFrames } from "../lib/trace.js";
import { wipe } from "./agent.js";

/** Rows wipe in and scroll for 6 frames, and for less when they follow each other closely. */
const motionFrames = (every) => (every === undefined ? 6 : Math.min(6, Math.floor(every / 3)));
const BYTES_SHOWN = 16;
const BYTES_PER_LINE = 8;

/**
 * The rows of a beat and the scene frames at which they appear. Without `rows`, one row per request of the call; with
 * `rows` [{ name, dir?, sizeLabel? }], those frames in that order.
 */
export function rowPlan(beat, frames) {
  const requests = frames.filter((frame) => frame.dir === "c2s");
  const rows = beat.rows ? beat.rows.map((wanted) => ({ frame: frames[findRow(frames, wanted)], sizeLabel: wanted.sizeLabel })) : requests.map((frame) => ({ frame }));
  const shown = rows.map((row) => row.frame);
  for (const pause of beat.pauses ?? []) {
    const index = findRow(shown, pause);
    rows[index] = { ...rows[index], note: pause.note, paused: true };
  }
  for (const wanted of beat.highlight ?? []) rows[findRow(shown, wanted)].highlighted = true;
  const times = schedule({
    count: rows.length,
    start: beat.at,
    every: beat.every,
    span: beat.span,
    pauses: rows.flatMap((row, i) => (row.paused ? [i] : [])),
    pauseFrames: beat.pauseFrames,
  });
  const connections = [...new Set(requests.map((frame) => frame.conn))];
  return rows.map((row, i) => ({ ...row, at: times[i], connection: connections.indexOf(row.frame.conn) + 1, connections: connections.length }));
}

const hexLines = (bytes, mark) => {
  const lines = [];
  for (let at = 0; at < bytes.length; at += BYTES_PER_LINE) {
    lines.push(h("div", { class: "bm-hex" }, [...bytes.subarray(at, at + BYTES_PER_LINE)].map((byte, i) => [
      i > 0 ? " " : "",
      at + i === mark ? h("span", { class: "mark" }, hex(byte)) : hex(byte),
    ])));
  }
  return lines;
};

function rowElement(row, columns) {
  const { frame } = row;
  if (frame.known < Math.min(BYTES_SHOWN, frame.size)) throw new Error(`trace seq ${frame.seq}: the first ${BYTES_SHOWN} bytes are not held`);
  const response = frame.dir === "s2c";
  const name = response ? `${frame.name} response` : frame.name;
  const side = row.sizeLabel ? `${frame.size} bytes` : `id ${frame.reqId}`;
  const beside = columns >= name.length + side.length + 3;
  const note = row.note ? annotate(frame, row.note) : undefined;
  return h("div", { class: `bm-row${row.highlighted || row.paused ? " hl" : ""}`, "data-seq": frame.seq, "data-critical": true, "data-fit": true },
    h("div", { class: "bm-name" }, name, beside ? [" ", h("span", { class: "side" }, `· ${side}`)] : undefined),
    beside ? undefined : h("div", { class: "muted" }, side),
    hexLines(frame.bytes.subarray(0, Math.min(BYTES_SHOWN, frame.size))),
    note ? h("div", { class: "bm-note" },
      note.lines.map((line) => h("div", { class: "what" }, line)),
      note.dump ? hexLines(note.dump, note.mark) : undefined) : undefined);
}

/**
 * Beat fields: `ref` { shot, call }, `every` or `span` with `pauseFrames`, `pauses` [{ name, start?, after?, note }]
 * (note: program, keys, screen or range), `highlight` [{ name, start? }], `rows`, `title`, `size`.
 */
function render(ctx, beat, t) {
  const frame = beat.at + t;
  const size = beat.size ?? ctx.layout.size.label;
  const plan = rowPlan(beat, monitorFrames(ctx.shot(beat.ref.shot).trace, beat.ref.call));
  const columns = columnsFor(ctx.rect.w - 28, size);
  const shown = plan.filter((row) => row.at <= frame);
  const list = h("div", { class: "bm-rows" });
  const items = shown.map((row, i) => {
    const nodes = [];
    if (i === 0 || shown[i - 1].connection !== row.connection) {
      const label = columns >= 24 ? `TCP connection ${row.connection} of ${row.connections}` : `connection ${row.connection} of ${row.connections}`;
      nodes.push(h("div", { class: "bm-connection", "data-fit": true }, label));
    }
    nodes.push(rowElement(row, columns));
    const group = h("div", { class: "bm-rows", style: wipe(frame - row.at, motionFrames(beat.every)) }, nodes);
    list.append(group);
    return { group, row };
  });
  const view = h("div", { class: "bm-view", style: { flex: "1 1 0", "min-height": "0" } }, list);
  const nodes = [beat.title ? h("div", { class: "label mono", style: { color: "var(--bm)" } }, beat.title) : undefined, h("div", { class: "mono", style: { display: "flex", "flex-direction": "column", flex: "1 1 0", "min-height": "0", "font-size": `${size}px` } }, view)].filter(Boolean);
  return {
    nodes,
    // Earlier rows scroll up and leave whole: the view starts at the top of a row.
    after() {
      if (!items.length) return;
      const height = view.clientHeight;
      const tops = [...list.querySelectorAll(".bm-connection, .bm-row")].map((element) => element.offsetTop);
      const offset = (index) => {
        if (index < 0) return 0;
        const { group } = items[index];
        const bottom = group.offsetTop + group.offsetHeight;
        return bottom <= height ? 0 : tops.find((top) => bottom - top <= height) ?? bottom - height;
      };
      const last = items.length - 1;
      const p = easeOut(progress(frame - items[last].row.at, 0, motionFrames(beat.every)));
      const from = offset(last - 1);
      const to = offset(last);
      const scroll = Math.round(from + (to - from) * p);
      list.style.transform = `translateY(${-scroll}px)`;
      // While the view scrolls, the entering row is still partly below it.
      if (p < 1 && from !== to) list.dataset.moving = "";
      for (const element of list.querySelectorAll(".bm-connection, .bm-row")) {
        if (element.offsetTop < scroll - 1) {
          element.style.visibility = "hidden";
          element.removeAttribute("data-critical");
        }
      }
    },
  };
}

export default { name: "bm-rows", slot: "bm", render };
