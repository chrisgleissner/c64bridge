// The plate on the C64 picture while the CPU is stopped.
import { box, h } from "../lib/dom.js";
import { resultText, toolName } from "../lib/trace.js";
import { wipe } from "./agent.js";

const files = new Map();

/** A JSON file of the server, such as the label file of a shot's work directory. */
function loadJson(url) {
  let entry = files.get(url);
  if (!entry) {
    entry = fetch(url).then((response) => {
      if (!response.ok) throw new Error(`cannot load ${url}: ${response.status}`);
      return response.json();
    });
    files.set(url, entry);
  }
  return entry;
}

/** The structured data of a recorded tool result. */
export function resultData(found) {
  const data = found.message?.result?.structuredContent?.data;
  if (data === undefined) throw new Error(`seq ${found.record.seq}: the result carries no structured data`);
  return data;
}

const response = (ctx, ref) => ctx.message({ ...ref, part: "response" });

const head = (found, size) => h("div", { class: "packet-head", style: { "font-size": `${size}px` } },
  h("span", {}, `result · ${toolName(found.request).tool}`), h("span", { class: "side" }, `id ${found.requestRecord.id}`));

function panel(ctx, found, size, t, kind, ...children) {
  return h("div", { class: `panel ok mono ${kind}`, style: { "font-size": `${size}px`, ...wipe(t) }, "data-critical": true, "data-fit": true, "data-seq": found.record.seq },
    head(found, size), children);
}

const line = (key, value, hl) => h("div", { class: `line${hl ? " hl" : ""}` }, h("span", { class: "key" }, key), h("span", { class: "value" }, value));

/** Fields: `ref` (the wait_for_state call whose response says that the CPU is stopped), `text`. */
const paneTag = {
  name: "pane-tag",
  slot: "overlay",
  render(ctx, beat, t) {
    const found = ctx.message({ ...beat.ref, part: "response" });
    if (found.message?.result?.structuredContent?.data?.cpu !== "stopped") throw new Error(`seq ${found.record.seq}: the CPU is not stopped`);
    const { pane } = ctx.layout;
    return h("div", { style: { position: "absolute", display: "flex", "justify-content": "center", ...box({ x: pane.x, y: pane.y + pane.crop[3] * pane.scale * 0.4, w: pane.crop[2] * pane.scale, h: 110 }) } },
      h("div", { class: "pane-tag mono", "data-critical": true, "data-fit": true, "data-seq": found.record.seq, style: wipe(t) }, beat.text));
  },
};

/**
 * The CPU stop of a wait_for_state response: match, PC and registers, with register A marked and compared with a label
 * of the program's label file. Fields: `ref`, `labels` (URL of the label file), `label`, `noteAfter` (frames), `size`.
 */
const registers = {
  name: "registers",
  slot: "wire",
  async render(ctx, beat, t) {
    const found = response(ctx, beat.ref);
    const data = resultData(found);
    const a = data.registers?.find((register) => register.name === "A");
    const expected = (await loadJson(beat.labels))[beat.label];
    if (!a || a.value !== expected) throw new Error(`seq ${found.record.seq}: register A is ${a?.value}, ${beat.label} is ${expected}`);
    const size = beat.size ?? ctx.layout.size.code;
    const noted = t - (beat.noteAfter ?? 60);
    return panel(ctx, found, size, t, "registers-panel",
      line('"matched": ', String(data.matched)),
      line('"pc": ', JSON.stringify(data.pc)),
      line('"registers":', ""),
      h("div", { class: "registers" }, data.registers.map((register) =>
        h("div", { class: `line${register === a ? " hl" : ""}` }, h("span", { class: "key" }, `  ${register.name.padEnd(4)}`), h("span", { class: "value" }, register.hex)))),
      h("div", { class: "register-note", "data-fit": true, style: noted >= 0 ? wipe(noted) : { visibility: "hidden" } }, `A = ${a.hex} = ${beat.label}`));
  },
};

/** The disassembly in the text of a recorded response, with its labels. Fields: `ref`, `size`. */
const listing = {
  name: "listing",
  slot: "wire",
  render(ctx, beat, t) {
    const found = response(ctx, beat.ref);
    const count = resultData(found).instructionCount ?? found.request.params.arguments.instructionCount;
    // The text holds a heading, the listing and then the same data as one line of JSON.
    const lines = resultText(found.message).split("\n").filter((text) => /^(\S+:|\s+\$[0-9A-F]{4}\s.*)$/.test(text));
    if (lines.filter((text) => text.startsWith(" ")).length !== count) throw new Error(`seq ${found.record.seq}: the text does not list ${count} instructions`);
    return panel(ctx, found, beat.size ?? ctx.layout.size.code, t, "listing-panel", lines.map((text) => {
      if (!text.startsWith(" ")) return h("div", { class: "line hl" }, h("span", { class: "value" }, text));
      // Column padding is reduced to one space; the characters are those of the response.
      const [, address, bytes, rest] = /^\s+(\$\w{4})\s+((?:[0-9A-F]{2} )*[0-9A-F]{2})\s+(.*)$/.exec(text);
      const [code, comment] = rest.split(/\s+(?=;)/);
      return h("div", { class: "line" }, h("span", { class: "key" }, `${address} ${bytes.padEnd(8)} `), h("span", { class: "value" }, code),
        comment ? h("span", { class: "key" }, ` ${comment}`) : undefined);
    }));
  },
};

/** The results of two reads of the same address side by side. Fields: `refs` [before, after], `names`, `title`. */
const compareReads = {
  name: "compare-reads",
  slot: "wire",
  render(ctx, beat, t) {
    const reads = beat.refs.map((ref) => response(ctx, ref));
    const [first, second] = reads.map((found) => found.request.params.arguments);
    if (first.address !== second.address || first.length !== second.length) throw new Error("the two reads are not of the same memory");
    const size = beat.size ?? ctx.layout.size.code;
    return h("div", { class: "mono", "data-critical": true, "data-fit": true, style: { "font-size": `${size}px`, ...wipe(t) } },
      h("div", { class: "muted", style: { "line-height": "1.3" } }, `read ${first.address}, ${first.length} bytes`),
      h("div", { class: "compare" }, reads.map((found, i) =>
        h("div", { class: "panel ok", "data-seq": found.record.seq },
          h("span", { class: "muted" }, `${beat.names[i]} `), h("span", {}, resultData(found).hexData)))));
  },
};

export default [paneTag, registers, listing, compareReads];
