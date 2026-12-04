#!/usr/bin/env node
// Extracts VIC-II and CIA facts from VICE 3.10 source into vice-3.10-vic-cia.json (an oracle for data/graphics/vic-spec.md,
// data/io/cia-spec.md and data/graphics/petscii-style-guide.md). Nothing is copied except numbers and names.
//   src/vicii/vicii-mem.c           unused_bits_in_registers[]  (bits that read as 1)
//   src/c64/c64.h                   cycles per second / line / frame per video standard
//   src/viciisc/vicii-chip-model.c  per-cycle tables of the cycle-exact VIC-II (x64sc): accesses, BA, internal operations
//   src/vicii/vicii-color.c         luminance levels of a Colodore table that is not compiled into 3.10 (no longer used; see extract-vice-palette.mjs)
//   src/cia.h                       control register bit definitions
// Usage: node extract-vice-vic.mjs [--vice-src /path/to/vice-3.10]   (writes next to this script)
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const src = arg("--vice-src", "/home/chris/dev/c64/vice-src/vice-3.10");
const read = (p) => fs.readFileSync(path.join(src, p), "utf8");
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

// ---- unused bits ----
const mem = read("src/vicii/vicii-mem.c");
const block = /unused_bits_in_registers\[0x40\]\s*=\s*\{([\s\S]*?)\};/.exec(mem)[1];
const unused = [...block.matchAll(/0x([0-9a-f]{2})\s*\/\*\s*\$D0([0-9A-F]{2})\s*\*\//gi)].map((m) => ({ reg: parseInt(m[2], 16), mask: parseInt(m[1], 16) }));
if (unused.length !== 64 || unused.some((u, i) => u.reg !== i)) throw new Error("unused_bits_in_registers: expected 64 ordered entries");

// ---- machine timing ----
const c64h = read("src/c64/c64.h");
const num = (name) => Number(new RegExp(`#define\\s+${name}\\s+(\\d+)`).exec(c64h)[1]);
const timing = {};
for (const [std, key] of [["PAL", "PAL"], ["NTSC", "NTSC"], ["NTSCOLD", "NTSCOLD"]]) {
  timing[std] = { cyclesPerSecond: num(`C64_${key}_CYCLES_PER_SEC`), cyclesPerLine: num(`C64_${key}_CYCLES_PER_LINE`), linesPerFrame: num(`C64_${key}_SCREEN_LINES`) };
}

// ---- cycle tables ----
const chip = read("src/viciisc/vicii-chip-model.c");
const FETCH = { 0x100: "p", 0x200: "s0", 0x300: "s1", 0x400: "s2", 0x500: "r", 0x600: "g", 0x700: "c", 0x800: "i" };
const FLAGS = { UpdateMcBase: 0x1, ChkSprExp: 0x2, ChkSprDma: 0x4, ChkSprDisp: 0x8, ChkSprCrunch: 0x10, ChkBrdL1: 0x20, ChkBrdL0: 0x40, ChkBrdR0: 0x80, ChkBrdR1: 0x100, UpdateVc: 0x200, UpdateRc: 0x400 };
function parseTable(name) {
  const body = new RegExp(`cycle_tab_${name}\\[\\]\\s*=\\s*\\{([\\s\\S]*?)\\n\\};`).exec(chip)[1];
  const cycles = [];
  const splitTop = (t) => { const out = []; let depth = 0, cur = ""; for (const ch of t) { if (ch === "(") depth++; if (ch === ")") depth--; if (ch === "," && depth === 0) { out.push(cur.trim()); cur = ""; } else cur += ch; } out.push(cur.trim()); return out; };
  for (const row of body.matchAll(/\{([^{}]*)\}/g)) {
    const cols = splitTop(row[1]);
    if (cols.length !== 6) throw new Error("bad row " + row[1]);
    const [pc, xpos, , fetch, ba, flags] = cols;
    const pm = /^Phi([12])\((\d+)\)$/.exec(pc);
    const f = fetch;
    let access = "";
    let sprite = null;
    const mm = /^(SprPtr|SprDma0|SprDma1|SprDma2)\((\d)\)$/.exec(f);
    if (mm) { access = { SprPtr: "p", SprDma0: "s0", SprDma1: "s1", SprDma2: "s2" }[mm[1]]; sprite = Number(mm[2]); }
    else access = { Refresh: "r", FetchG: "g", FetchC: "c", Idle: "i", None: "" }[f];
    if (access === undefined) throw new Error("unknown fetch " + f);
    const baSprites = [];
    let baFetch = false;
    for (const part of ba.split("|")) {
      const q = part.trim();
      if (q === "BaFetch") baFetch = true;
      else { const s2 = /^BaSpr[123]\(([\d,\s]+)\)$/.exec(q); if (s2) baSprites.push(...s2[1].split(",").map(Number)); else if (q !== "None") throw new Error("unknown ba " + q); }
    }
    const flagNames = flags === "None" ? [] : flags.split("|").map((x) => x.trim());
    for (const fl of flagNames) if (!(fl in FLAGS)) throw new Error("unknown flag " + fl);
    cycles.push({ cycle: Number(pm[2]), phase: Number(pm[1]), xpos: parseInt(xpos, 16), access, sprite, baFetch, baSprites, flags: flagNames });
  }
  return cycles;
}
const tables = { pal: parseTable("pal"), ntsc: parseTable("ntsc"), ntscold: parseTable("ntsc_old") };
const models = {};
const chipNoComments = chip.replace(/\/\*[\s\S]*?\*\//g, "");
for (const m of chipNoComments.matchAll(/chip_model_(\w+)\s*=\s*\{\s*"([^"]+)",\s*(\d+),\s*(cycle_tab_\w+),\s*(\d+),/g)) models[m[2]] = { cyclesPerLine: Number(m[3]), table: m[4].replace("cycle_tab_", ""), rasterLines: Number(m[5]) };
for (const [k, t] of Object.entries(tables)) if (t.length !== 2 * (k === "pal" ? 63 : k === "ntsc" ? 65 : 64)) throw new Error(`${k}: ${t.length} entries`);

// ---- luminance (Colodore) ----
const colorSrc = read("src/vicii/vicii-color.c");
const lum = {};
const codolor = /#if defined \(COLODORE_COLORS\)([\s\S]*?)#endif/.exec(colorSrc)[1];
for (const m of codolor.matchAll(/#define LUM([NO])(\d)\s+([\d.]+)f/g)) (lum[m[1]] ??= {})[m[2]] = Number(m[3]);
const newTable = /static video_cbm_color_t vicii_colors\[VICII_NUM_COLORS\]\s*=\s*\{([\s\S]*?)\};/.exec(colorSrc)[1];
const oldTable = /static video_cbm_color_t vicii_colors_old\[VICII_NUM_COLORS\]\s*=\s*\{([\s\S]*?)\};/.exec(colorSrc)[1];
const levels = (t, kind) => [...t.matchAll(/\{\s*LUM([NO])(\d),[^"]*"([^"]+)"/g)].map((m, i) => ({ colour: i, name: m[3], level: Number(m[2]) }));
const luminance = { newChips: levels(newTable), oldChips: levels(oldTable), valuesNew: lum.N, valuesOld: lum.O };

// ---- CIA bits ----
const ciah = read("src/cia.h");
const def = (n) => Number(new RegExp(`#\\s*define\\s+${n}\\s+(0x[0-9a-fA-F]+)`).exec(ciah)?.[1] ?? NaN);
const cia = { CRA_INMODE_CNT: def("CIA_CRA_INMODE_CNT"), CRB_ALARM_ALARM: def("CIA_CRB_ALARM_ALARM"), CR_START: def("CIA_CR_START"), CR_PBON: def("CIA_CR_PBON"), CR_OUTMODE_TOGGLE: def("CIA_CR_OUTMODE_TOGGLE"), CR_RUNMODE_ONE_SHOT: def("CIA_CR_RUNMODE_ONE_SHOT"), CR_FORCE_LOAD: def("CIA_CR_FORCE_LOAD"), CRA_SPMODE_OUT: def("CIA_CRA_SPMODE_OUT"), CRA_TODIN_50HZ: def("CIA_CRA_TODIN_50HZ"), CRB_INMODE_PHI2: def("CIA_CRB_INMODE_PHI2"), CRB_INMODE_CNT: def("CIA_CRB_INMODE_CNT"), CRB_INMODE_TA: def("CIA_CRB_INMODE_TA"), CRB_INMODE_TA_CNT: def("CIA_CRB_INMODE_TA_CNT") };

const out = {
  schema: 1,
  generator: "test/fixtures/knowledge/vic-io/extract-vice-vic.mjs",
  source: "VICE 3.10 (registered as VICE in doc/knowledge/sources.md)",
  files: Object.fromEntries(["src/vicii/vicii-mem.c", "src/c64/c64.h", "src/viciisc/vicii-chip-model.c", "src/vicii/vicii-color.c", "src/cia.h"].map((f) => [f, sha(read(f))])),
  vicRegisterUnusedMask: unused.map((u) => u.mask),
  machineTiming: timing,
  chipModels: models,
  flagValues: FLAGS,
  cycleTables: tables,
  luminance,
  cia,
};
fs.writeFileSync(path.join(here, "vice-3.10-vic-cia.json"), JSON.stringify(out, null, 1) + "\n");
console.log("wrote vice-3.10-vic-cia.json", Object.keys(models), Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length])));
