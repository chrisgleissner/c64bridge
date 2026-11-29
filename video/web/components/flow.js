// The flow of a request (SPEC.md sections 7.4 and 7.6): the rail above the right column, the beam and the frame fields
// of the wire view, the counter of S03, the opening of S05 and the stand-in for scenes of other work packages.
import { architectureFrame, beam as stripe } from "../lib/architecture.js";
import { hex } from "../lib/bm.js";
import { box, h } from "../lib/dom.js";
import { easeOut, progress } from "../lib/ease.js";
import { monitorFrames } from "../lib/trace.js";
import { accentBeam, beamStrip, glowOf, HOP_FRAMES, pulseMarkup } from "./beam.js";
import { rowPlan } from "./bm-rows.js";
import { FLASH_FRAMES } from "./payoff.js";
import { accentOf } from "./indicator.js";

const STATION = Object.freeze({ w: 176, h: 86 });
/** The lane colour of each hop of the rail: agent to c64bridge, and c64bridge to the emulator. */
const HOPS = Object.freeze(["var(--rpc)", "var(--bm)"]);

/**
 * Three stations on a beam. The two stations of the active hop are bright and framed in the lane colour of the hop, the
 * rest stands at 50 %. Fields: `stations` [{ title, sub }], `active` (hop before the first pulse), `pulses`
 * [{ at (scene frame), hop, back, color }]. At a payoff the whole beam flashes in the colour of success.
 */
const rail = {
  name: "rail",
  slot: "rail",
  render(ctx, beat) {
    const { rect, frame } = ctx;
    const gap = (rect.w - beat.stations.length * STATION.w) / (beat.stations.length - 1);
    const left = (i) => i * (STATION.w + gap);
    const y = rect.h / 2;
    const last = [...(beat.pulses ?? [])].filter((pulse) => pulse.at <= frame).sort((a, b) => a.at - b.at).at(-1);
    const hop = last?.hop ?? beat.active ?? 0;
    const color = HOPS[hop];
    const glow = glowOf(ctx);
    const flash = ctx.payoff === undefined ? 0 : 1 - progress(frame, ctx.payoff, FLASH_FRAMES);
    const segment = { from: left(hop) + STATION.w, to: left(hop + 1) };
    const pulses = (beat.pulses ?? []).map((pulse) => {
      const from = left(pulse.hop) + STATION.w;
      const to = left(pulse.hop + 1);
      return pulseMarkup(pulse.back ? to : from, pulse.back ? from : to, y, (frame - pulse.at) / HOP_FRAMES, pulse.color ?? HOPS[pulse.hop]);
    }).join("");
    const lines = h("div", { class: "beam", style: { position: "absolute", left: "0px", top: "0px" } });
    const start = left(0) + STATION.w / 2;
    const end = left(beat.stations.length - 1) + STATION.w / 2;
    lines.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${rect.w}" height="${rect.h}" overflow="visible">` +
      `<g opacity="0.5">${stripe(start, end, y, frame, glow, 8)}</g>${stripe(segment.from, segment.to, y, frame, glow, 8)}` +
      `<rect x="${segment.from}" y="${y + 8}" width="${segment.to - segment.from}" height="3" fill="${color}"/>` +
      // The flash of a payoff: the whole beam lights in the colour of success and fades.
      (flash > 0 ? `<defs><filter id="flash" filterUnits="userSpaceOnUse" x="-40" y="${y - 60}" width="${rect.w + 80}" height="120"><feGaussianBlur stdDeviation="12"/></filter></defs>` +
        `<rect x="${start}" y="${y - 14}" width="${end - start}" height="28" fill="var(--ok)" filter="url(#flash)" opacity="${flash.toFixed(3)}"/>` +
        `<rect x="${start}" y="${y - 4}" width="${end - start}" height="8" fill="var(--ok)" opacity="${flash.toFixed(3)}"/>` : "") + "</svg>";
    const stations = beat.stations.map((station, i) => {
      const on = flash > 0 || i === hop || i === hop + 1;
      const border = flash > 0 ? `color-mix(in srgb, var(--ok) ${Math.round(100 * flash)}%, ${i === hop || i === hop + 1 ? color : "var(--muted)"})` : on ? color : "var(--muted)";
      return h("div", { class: "rail-station", style: { ...box({ x: left(i), y: (rect.h - STATION.h) / 2, w: STATION.w, h: STATION.h }), "border-color": border }, "data-critical": true, "data-secondary": true, "data-fit": true },
        h("div", { class: "rail-face", style: { opacity: on ? "1" : "0.5" } },
          h("div", { class: "station-title", style: { color: on ? color : "var(--text)" } }, station.title),
          h("div", { class: "station-sub" }, station.sub)));
    });
    // The pulses run over the beam, below the station boxes.
    const over = h("div", { class: "beam", style: { position: "absolute", left: "0px", top: "0px" } });
    over.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${rect.w}" height="${rect.h}" overflow="visible">${pulses}</svg>`;
    return [lines, ...stations, over];
  },
};

/** The rows of the `bm-rows` beat of this scene, with the frames at which they appear. */
function wirePlan(ctx) {
  const beat = ctx.scene.resolved.find((entry) => entry.do === "bm-rows");
  if (!beat) throw new Error(`scene ${ctx.scene.id} has no bm-rows beat`);
  const trace = ctx.shot(beat.ref.shot).trace;
  return { plan: rowPlan(beat, monitorFrames(trace, beat.ref.call)), trace, ref: beat.ref };
}

/**
 * The beam below the station heads of the wire view. Every monitor row sends one pulse from the c64bridge column to the
 * emulator, at the frame at which the row appears. Fields: `from`, `to` (video x of the pulse), `y`.
 */
const wireBeam = {
  name: "wire-beam",
  slot: "overlay",
  render(ctx, beat, t) {
    const rect = { x: 48, y: beat.y - 20, w: 1824, h: 40 };
    const pulses = wirePlan(ctx).plan.map((row) => pulseMarkup(beat.from - rect.x, beat.to - rect.x, 20, (ctx.frame - row.at) / HOP_FRAMES, "var(--bm)", 0.8)).join("");
    const strip = beamStrip(ctx, rect, { share: easeOut(progress(t, 0, 30)), height: 4, halo: 0 });
    if (!strip) return undefined;
    const over = h("div", { class: "beam", style: { ...box(rect) } });
    over.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${rect.w}" height="${rect.h}" overflow="visible">${pulses}</svg>`;
    return [strip, over];
  },
};

const FIELDS = [["STX", 0, 1], ["API version", 1, 2], ["body length", 2, 6], ["request id", 6, 10], ["command", 10, 11]];
const BODY_SHOWN = 6;

/**
 * One binary monitor frame per pause of the rows, as annotated hex from the recorded bytes, with the time from the
 * request to its response.
 */
const bmHex = {
  name: "bm-hex",
  slot: "tech",
  render(ctx) {
    const { plan, trace, ref } = wirePlan(ctx);
    const row = plan.filter((entry) => entry.paused && entry.at <= ctx.frame).at(-1);
    if (!row) return undefined;
    const { frame } = row;
    const answer = monitorFrames(trace, ref.call).find((other) => other.dir === "s2c" && other.conn === frame.conn && other.reqId === frame.reqId);
    const time = (seq) => trace.find((record) => record.seq === seq)?.t;
    if (!answer || time(answer.seq) === undefined) throw new Error(`trace seq ${frame.seq}: the frame has no recorded response`);
    const latency = time(answer.seq) - time(frame.seq);
    const bytes = (from, to) => [...frame.bytes.subarray(from, to)].map(hex).join(" ");
    const body = frame.bytes.subarray(11, Math.min(frame.known, 11 + BODY_SHOWN));
    const rest = frame.len - body.length;
    const line = (name, value, note, hl) => h("div", { class: `field${hl ? " hl" : ""}` }, h("span", { class: "field-name" }, name), h("span", { class: "field-bytes" }, value), note ? h("span", { class: "field-note" }, note) : undefined);
    return h("div", { class: "bm-frame mono", "data-fit": true, "data-critical": true, "data-seq": frame.seq, style: { opacity: String(progress(ctx.frame - row.at, 0, 8)) } },
      FIELDS.map(([name, from, to]) => line(name, bytes(from, to), name === "command" ? frame.name : undefined, name === "command")),
      line("body", [...body].map(hex).join(" "), rest > 0 ? `+${rest}` : undefined),
      line("response after", `${latency.toFixed(1)} ms`));
  },
};

/** An illustrative Ultimate REST route list replaces the VICE monitor rows for the hardware caption. */
const restInset = {
  name: "rest-inset",
  slot: "bm",
  render(ctx, beat, t) {
    const routes = ["POST /v1/runners:run_prg", "PUT /v1/machine:writemem", "GET /v1/machine:readmem"];
    return h("div", { class: "rest-inset panel", "data-critical": true, "data-fit": true,
      style: { "box-sizing": "border-box", width: "100%", height: "100%", padding: "28px 20px", background: "var(--panel)", border: "2px solid var(--bm)", opacity: String(progress(t, 0, 10)) } },
    h("div", { style: { color: "var(--bm)", "font-size": "28px", "font-weight": "700", "margin-bottom": "28px" } }, "Ultimate REST example"),
    routes.map((route, i) => h("div", { class: "mono", style: { "font-size": "19px", "line-height": "2.4", opacity: String(progress(t, i * 10, 8)) } }, route)),
    h("div", { style: { color: "var(--muted)", "font-size": "20px", "margin-top": "28px" } }, "VICE trace shown at right"));
  },
};

/**
 * One line of facts whose numbers count up and land on a beat of the music. Fields: `items` [{ fact, label }], `land`
 * (the scene frame near which they arrive).
 */
const tally = {
  name: "tally",
  slot: "tech",
  render(ctx, beat) {
    const land = Math.round(ctx.beat(beat.land));
    const start = land - 30;
    if (ctx.frame < start) return h("div", { class: "tally", style: { visibility: "hidden" } }, " ");
    const share = easeOut(progress(ctx.frame, start, 30));
    return h("div", { class: `tally${beat.side ? " side" : ""}${ctx.frame >= land ? " landed" : ""}`, "data-critical": true, "data-fit": true, style: { opacity: String(progress(ctx.frame, start, 8)) } },
      beat.items.map((item, i) => {
        const value = ctx.facts[item.fact];
        if (typeof value !== "number") throw new Error(`facts.json has no number ${item.fact}`);
        return [i ? h("span", { class: "muted" }, " · ") : undefined, h("span", { class: "tally-number" }, Math.round(share * value)), ` ${item.label}`];
      }));
  },
};

/**
 * The diagram as S02 left it, which fades out over `fade` frames; the view of the scene then fades in over `in` frames
 * (web/app.js). Fields: `step`, `fade`, `in`.
 */
const diagramHold = {
  name: "diagram-hold",
  slot: "overlay",
  render(ctx, beat, t) {
    const opacity = 1 - progress(t, 0, beat.fade);
    if (opacity <= 0) return undefined;
    const holder = h("div", { class: "diagram-hold", style: { opacity: String(opacity) } });
    holder.innerHTML = architectureFrame(ctx.scene.start + ctx.frame, { step: beat.step, glow: glowOf(ctx), data: { tools: ctx.facts.tools } });
    return holder;
  },
};

/** A scene that another work package fills: its chapter name and the beam. Field: `text`. */
const placeholder = {
  name: "placeholder",
  slot: "overlay",
  render(ctx, beat) {
    return [
      h("div", { class: "placeholder-title", "data-critical": true, "data-fit": true }, beat.text),
      accentBeam(ctx, { x: 0, y: 620, w: 1920, h: 160 }, accentOf(ctx.scene.chapter)),
    ];
  },
};

export default [rail, wireBeam, bmHex, restInset, tally, diagramHold, placeholder];
