// Station labels and trace-backed counters.
import { h } from "../lib/dom.js";
import { countUp } from "../lib/ease.js";
import { callNumbers } from "../lib/trace.js";
import { wipe } from "./agent.js";

const fill = (template, values) => template.replace(/\{([a-zA-Z]+)\}/g, (match, key) => {
  if (!Object.hasOwn(values, key)) throw new Error(`unknown value {${key}} in ${JSON.stringify(template)}`);
  return String(values[key]);
});

function numbers(ctx, ref) {
  const found = ctx.message({ ...ref, part: "response" });
  return { values: { call: ref.call, latencyMs: found.record.latencyMs, ...toolName(found.request) }, seq: found.record.seq };
}

/** The name of one station of the wire layout. Fields: `title`, `sub`, `lane` (rpc, bm or ok). */
const station = {
  name: "station",
  slot: "head-rpc",
  render(ctx, beat) {
    return h("div", { class: beat.lane ?? "rpc", "data-critical": true, "data-fit": true },
      h("div", { class: "station-title", style: { color: "var(--lane)" } }, beat.title),
      beat.sub ? h("div", { class: "station-sub" }, beat.sub) : undefined);
  },
};

/** Large numbers of one tool call that count up over 20 frames: `ref`, `items` [{ value?, key?, label }]. */
const factsPanel = {
  name: "facts-panel",
  slot: "facts",
  render(ctx, beat, t) {
    const values = callNumbers(ctx.shot(beat.ref.shot).trace, beat.ref.call);
    const every = beat.every ?? 10;
    return h("div", { class: "panel bm", "data-critical": true, "data-fit": true, style: { height: "100%" } },
      h("div", { class: "facts" }, beat.items.map((item, i) => {
        const target = item.key ? values[item.key] : item.value;
        if (target === undefined) throw new Error(`no number ${item.key} for call ${beat.ref.call}`);
        return h("div", { class: "fact", style: t >= i * every ? {} : { visibility: "hidden" } },
          h("span", { class: "number" }, countUp(t, i * every, 20, target)), " ",
          h("span", { class: "what" }, item.label));
      })));
  },
};

/** One line with numbers of a call that count up: `ref`, `text` with {bmRequests}, {connections}, {latencyMs}. */
const counter = {
  name: "counter",
  slot: "facts",
  render(ctx, beat, t) {
    const values = callNumbers(ctx.shot(beat.ref.shot).trace, beat.ref.call);
    const shown = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, countUp(t, 0, 20, value)]));
    return h("div", { class: "counter", "data-critical": true, "data-fit": true, style: wipe(t) }, fill(beat.text, shown));
  },
};

/** Empties its slot. */
const blank = { name: "blank", slot: "wire", render: () => undefined };

export default [station, factsPanel, counter, blank];
