// Drawn explanations for the toolbox stations that no recording shows. Each one draws what the tool's operations do,
// as flat diagrams: no screen, device output or result is imitated. `t` is the frame of the station's visit.
import { easeInOut, progress, seededRandom } from "../lib/ease.js";

export const DEMO_SIZE = Object.freeze({ w: 600, h: 320 });

const text = (x, y, value, { size = 22, fill = "var(--text)", anchor = "middle", mono = true, weight = 500 } = {}) =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" text-anchor="${anchor}" font-weight="${weight}"${mono ? ' font-family="JetBrains Mono, monospace"' : ""}>${value}</text>`;
const rect = (x, y, w, height, { fill = "var(--bg)", stroke = "none", width = 3, r = 6, opacity = 1 } = {}) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${height}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${width}" opacity="${opacity}"/>`;
const mix = (a, b, p) => a + (b - a) * p;
const ramp = (t, start, frames = 12) => easeInOut(progress(t, start, frames));
/** The last of `steps` ([frame, label]) that has begun. */
const stepAt = (steps, t) => steps.findLast(([from]) => t >= from)?.[1];
/** The operation that the drawing shows now, on a plate at its foot. */
function operation(steps, t, accent) {
  const label = stepAt(steps, t);
  if (!label) return "";
  const w = label.length * 14.4 + 36;
  return rect(300 - w / 2, 278, w, 40, { stroke: accent, r: 20, width: 2 }) + text(300, 306, label, { size: 24 });
}

/** A floppy drive that is switched on, changes its mode, takes a ROM and restarts. */
function drive(t, accent) {
  const on = t >= 28 && !(t >= 158 && t < 182 && Math.floor((t - 158) / 6) % 2 === 0);
  let out = rect(120, 14, 360, 124, { fill: "var(--panel)", stroke: accent, width: 4, r: 10 });
  out += rect(160, 56, 280, 16, { stroke: "var(--muted)", width: 2, r: 3 }) + rect(272, 46, 56, 36, { fill: "var(--muted)", r: 4 });
  out += `<circle cx="164" cy="108" r="11" fill="${on ? "var(--ok)" : "var(--bg)"}" stroke="var(--muted)" stroke-width="2"/>`;
  out += text(448, 117, "drive8", { anchor: "end", size: 24, fill: "var(--muted)" });
  const at = ramp(t, 82, 16) * 2;
  out += rect(132 + at * 118, 162, 100, 42, { fill: accent, r: 21 });
  ["1541", "1571", "1581"].forEach((mode, i) => {
    const chosen = Math.abs(at - i) < 0.5;
    out += rect(132 + i * 118, 162, 100, 42, { fill: "none", stroke: "var(--muted)", width: 2, r: 21 });
    out += text(182 + i * 118, 191, mode, { size: 24, fill: chosen ? "var(--bg)" : "var(--text)", weight: 700 });
  });
  const insert = ramp(t, 115, 28);
  const x = mix(486, 252, insert);
  const y = mix(214, 218, insert);
  out += rect(244, 214, 112, 48, { fill: "none", stroke: "var(--muted)", width: 2, r: 4 });
  if (t >= 105) {
    let chip = "";
    for (let i = 0; i < 6; i += 1) chip += rect(x + 8 + i * 15, y - 6, 7, 52, { fill: "var(--muted)", r: 1 });
    chip += rect(x, y, 96, 40, { fill: "var(--panel)", stroke: accent, r: 4 }) + text(x + 48, y + 28, "ROM", { weight: 700 });
    out += `<g opacity="${ramp(t, 105, 10)}">${chip}</g>`;
  } else out += text(300, 246, "ROM", { fill: "var(--muted)" });
  return out + operation([[24, "power_on"], [76, "set_mode"], [112, "load_rom"], [155, "reset"]], t, accent);
}

/** A printer whose head writes a line of text, then a bitmap, then characters of its own. */
function printer(t, accent) {
  const paper = "var(--text)";
  const ink = "var(--bg)";
  let out = rect(110, 4, 380, 222, { fill: paper, r: 4 });
  for (let y = 18; y < 220; y += 22) out += `<circle cx="124" cy="${y}" r="4" fill="${ink}"/><circle cx="476" cy="${y}" r="4" fill="${ink}"/>`;
  const line = "HELLO FROM THE C64";
  const typed = Math.round(progress(t, 20, 45) * line.length);
  out += text(150, 44, line.slice(0, typed), { anchor: "start", size: 28, fill: ink, weight: 700 });
  const picture = [
    "..####....####..", ".######..######.", "################", "################", ".##############.", "...##########...", ".....######.....", ".......##.......",
  ];
  const rows = Math.floor(progress(t, 75, 45) * picture.length);
  picture.slice(0, rows).forEach((row, j) => {
    for (const run of row.matchAll(/#+/g)) out += rect(220 + run.index * 10, 62 + j * 10, run[0].length * 10, 10, { fill: ink, r: 0 });
  });
  const glyph = ["...##...", "..####..", ".##..##.", "##.##.##", "##.##.##", ".##..##.", "..####..", "...##..."];
  const printed = Math.floor(progress(t, 135, 40) * 9);
  for (let k = 0; k < printed; k += 1) {
    glyph.forEach((row, j) => {
      for (const run of row.matchAll(/#+/g)) out += rect(154 + k * 34 + run.index * 3.5, 162 + j * 4.5, run[0].length * 3.5, 4.5, { fill: ink, r: 0 });
    });
  }
  // The head stands under the line it writes.
  let head;
  if (t < 70) head = { x: 150 + progress(t, 20, 45) * 300, y: 52 };
  else if (t < 128) head = { x: 220 + ((t % 16) / 16) * 160, y: 62 + Math.max(0, rows) * 10 };
  else head = { x: 154 + progress(t, 135, 40) * 290, y: 202 };
  out += rect(head.x - 16, head.y, 32, 14, { fill: accent, stroke: ink, width: 2, r: 3 });
  out += rect(70, 222, 460, 44, { fill: "var(--panel)", stroke: accent, width: 4, r: 10 });
  out += rect(104, 230, 392, 8, { fill: ink, r: 3 });
  out += `<circle cx="500" cy="252" r="6" fill="var(--ok)"/>`;
  return out + operation([[16, "print_text"], [72, "print_bitmap"], [128, "define_chars"]], t, accent);
}

/** Three streams from the Ultimate to a computer on the network, started one after the other and then stopped. */
function stream(t, accent) {
  const node = (x, title, sub) => rect(x, 14, 150, 246, { fill: "var(--panel)", stroke: accent, width: 4, r: 10 })
    + text(x + 80, 130, title, { mono: false, size: 24, weight: 700 }) + text(x + 80, 162, sub, { mono: false, size: 24, weight: 700 });
  let out = node(4, "C64", "Ultimate") + node(446, "Your", "computer");
  const stop = 164;
  [["video", 24], ["audio", 54], ["debug", 84]].forEach(([name, start], i) => {
    const y = 66 + i * 78;
    const running = t >= start && t < stop;
    out += `<path d="M162 ${y}H436" stroke="var(--muted)" stroke-width="2" stroke-dasharray="4 8"/>`;
    out += text(300, y - 18, name, { size: 24, fill: running ? "var(--text)" : "var(--muted)", weight: 700 });
    // A packet leaves every 12 frames and takes 36 to arrive.
    for (let sent = start; sent < Math.min(stop, t + 1); sent += 12) {
      const p = (t - sent) / 36;
      if (p >= 0 && p <= 1) out += rect(164 + p * 250, y - 10, 22, 20, { fill: accent, r: 3 });
    }
    const receiving = t >= start + 36 && t < stop + 36;
    out += `<circle cx="446" cy="${y}" r="8" fill="${receiving ? "var(--ok)" : "var(--bg)"}" stroke="var(--muted)" stroke-width="2"/>`;
  });
  return out + operation([[20, "start  (UDP)"], [stop, "stop"]], t, accent);
}

/** Settings of the device change and are then saved to its flash memory. */
function config(t, accent) {
  let out = rect(4, 10, 394, 250, { fill: "var(--panel)", stroke: accent, width: 4, r: 10 });
  out += text(24, 48, "Device settings", { anchor: "start", mono: false, size: 26, weight: 700 });
  const choice = (y, label, before, after, at) => {
    const changed = t >= at;
    return text(24, y, label, { anchor: "start", mono: false, size: 24, fill: "var(--muted)" })
      + rect(256, y - 30, 120, 42, { fill: changed ? accent : "var(--bg)", stroke: "var(--muted)", width: 2 })
      + text(316, y - 1, changed ? after : before, { size: 24, fill: changed ? "var(--bg)" : "var(--text)", weight: 700 });
  };
  out += choice(104, "Drive type", "1541", "1581", 30);
  out += choice(166, "Video system", "PAL", "NTSC", 66);
  const level = mix(0.3, 0.8, ramp(t, 70, 22));
  out += text(24, 228, "Volume", { anchor: "start", mono: false, size: 24, fill: "var(--muted)" });
  out += rect(180, 216, 196, 8, { fill: "var(--bg)", r: 4 }) + rect(180, 216, 196 * level, 8, { fill: accent, r: 4 });
  out += `<circle cx="${180 + 196 * level}" cy="220" r="13" fill="var(--text)"/>`;
  const saved = t >= 152;
  for (let i = 0; i < 5; i += 1) out += rect(462, 78 + i * 28, 130, 10, { fill: "var(--muted)", r: 2 });
  out += rect(478, 62, 98, 154, { fill: saved ? "var(--ok)" : "var(--panel)", stroke: accent, width: 4 });
  out += text(527, 147, "flash", { size: 24, fill: saved ? "var(--bg)" : "var(--text)", weight: 700 });
  if (saved) out += text(527, 248, "saved", { mono: false, size: 26, fill: "var(--ok)", weight: 700 });
  // The three values travel into the flash.
  if (t >= 112 && t < 156) {
    for (let i = 0; i < 3; i += 1) {
      const p = ramp(t, 112 + i * 6, 28);
      if (p > 0 && p < 1) out += rect(mix(300, 506, p), mix(74 + i * 62, 130, p), 42, 24, { fill: accent, stroke: "var(--text)", width: 2 });
    }
  }
  return out + operation([[26, "set"], [62, "batch_update"], [108, "save_flash"]], t, accent);
}

const CELLS = Object.freeze({ across: 7, down: 5, size: 30 });

/** The state of a drawn machine at `moment`: one colour index for every cell. */
function state(moment) {
  const random = seededRandom(`vice ${moment}`);
  return Array.from({ length: CELLS.across * CELLS.down }, () => [6, 14, 3, 13, 7, 11][Math.floor(random() * 6)]);
}

function cells(values, x, y, size) {
  return values.map((colour, i) => rect(x + (i % CELLS.across) * size, y + Math.floor(i / CELLS.across) * size, size - 4, size - 4, { fill: `var(--ui-${colour})`, r: 2 })).join("");
}

/** The running machine is saved to a snapshot, runs on, and gets the saved state back. */
function snapshot(t, accent) {
  const SAVE = 40;
  const RESTORE = 128;
  const BACK = RESTORE + 30;
  const saved = state(Math.floor(SAVE / 8));
  const restored = t >= BACK && t < BACK + 24;
  const now = restored ? saved : state(Math.floor((t >= BACK ? t - BACK - 24 + SAVE : t) / 8));
  let out = rect(4, 40, 250, 222, { fill: "var(--panel)", stroke: restored ? "var(--ok)" : accent, width: 4, r: 10 });
  out += text(129, 26, "VICE machine", { mono: false, size: 26, weight: 700 });
  out += cells(now, 24, 76, CELLS.size);
  out += rect(346, 40, 250, 222, { fill: "none", stroke: t >= SAVE + 28 ? accent : "var(--muted)", width: 4, r: 10 });
  out += text(471, 26, "Snapshot", { mono: false, size: 26, weight: 700 });
  if (t >= SAVE + 28) out += cells(saved, 366, 76, CELLS.size);
  else out += text(471, 160, "empty", { mono: false, size: 24, fill: "var(--muted)" });
  const flight = (from, to, p) => `<g opacity="0.9">${cells(saved, mix(from, to, p), 76, CELLS.size)}</g>`;
  if (t >= SAVE && t < SAVE + 28) out += flight(24, 366, ramp(t, SAVE, 28));
  if (t >= RESTORE && t < BACK) out += flight(366, 24, ramp(t, RESTORE, 30));
  const direction = t >= RESTORE ? "M324 150H276M292 134L276 150L292 166" : "M276 150H324M308 134L324 150L308 166";
  if (t >= SAVE) out += `<path d="${direction}" fill="none" stroke="var(--text)" stroke-width="5"/>`;
  if (restored) out += text(129, 250, "same state", { mono: false, size: 22, fill: "var(--ok)", weight: 700 });
  return out + operation([[SAVE - 4, "snapshot_save"], [RESTORE - 4, "snapshot_restore"]], t, accent);
}

export const DEMOS = Object.freeze({ drive, printer, stream, config, snapshot });

/** The drawing `kind` at frame `t` of its station's visit, as SVG markup. */
export function demoMarkup(kind, t, accent) {
  const draw = DEMOS[kind];
  if (!draw) throw new Error(`there is no demonstration ${kind}`);
  const { w, h } = DEMO_SIZE;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 -2 ${w} ${h + 4}">${draw(t, accent)}</svg>`;
}
