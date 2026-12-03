#!/usr/bin/env node
// Regenerates firmware-facts-<rev>.json from a local GideonZ/1541ultimate clone:
//   node test/fixtures/knowledge/ultimate-a/extract-firmware-facts.mjs <clone> [rev ...]
// Default revisions: 8094c1661e492b82603607576c771bbf354ca039 (source code 1541U) and v3.15a (1541U-3.15a).
// The extract is committed; tests read the JSON, so CI needs no clone. Each fact records its file and line.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const [clone, ...revs] = process.argv.slice(2);
if (!clone) {
  console.error("usage: extract-firmware-facts.mjs <1541ultimate clone> [rev ...]");
  process.exit(2);
}
const show = (rev, file) => execFileSync("git", ["-C", clone, "show", `${rev}:${file}`], { encoding: "utf8", maxBuffer: 64 << 20 });
const strings = (s) => [...s.matchAll(/"([^"]*)"/g)].map((m) => m[1]);

function lineOf(text, re) {
  const lines = text.split("\n");
  const i = lines.findIndex((l) => re.test(l));
  if (i < 0) throw new Error(`pattern ${re} not found`);
  return { line: i + 1, text: lines[i] };
}

function extract(rev) {
  const commit = execFileSync("git", ["-C", clone, "rev-parse", `${rev}^{commit}`], { encoding: "utf8" }).trim();
  const cfgPath = "software/u64/u64_config.cc";
  const cfg = show(rev, cfgPath);
  const list = (name) => {
    const { line, text } = lineOf(cfg, new RegExp(`^static const (?:char \\*|uint8_t )${name}\\[\\]`));
    const body = text.slice(text.indexOf("{"));
    return { file: cfgPath, line, values: name.endsWith("regvalues") ? [...body.matchAll(/0x([0-9A-Fa-f]{2})/g)].map((m) => parseInt(m[1], 16)) : strings(body) };
  };
  const sysMode = lineOf(cfg, /"System Mode"/);
  const sysDefault = Number(/,\s*(\d+)\s*\}\s*,?\s*$/.exec(sysMode.text)[1]);

  const ctPath = "software/u64/color_timings.cc";
  const ct = show(rev, ctPath);
  const entries = {};
  ct.split("\n").forEach((l, i) => {
    const m = /^const t_video_color_timing (c_\w+)\s*=\s*\{([^}]*)\}/.exec(l);
    if (!m) return;
    const fields = m[2].split(",").map((s) => s.trim());
    entries[m[1]] = { line: i + 1, flags: fields[5].split("|").map((s) => s.trim()).filter(Boolean), last: Number(fields[6]) };
  });
  const order = [...ct.matchAll(/^\s*&(c_\w+),/gm)].map((m) => m[1]);

  const hPath = "software/system/u64.h";
  const h = show(rev, hPath);
  const fmt = Object.fromEntries([...h.matchAll(/^#define (VIDEO_FMT_\w+)\s+0x([0-9A-Fa-f]+)/gm)].map((m) => [m[1], parseInt(m[2], 16)]));

  const smpPath = "fpga/io/sampler/vhdl_source/sampler2.vhd";
  const smp = show(rev, smpPath);
  const fractions = [...smp.matchAll(/when\s+([\d_]+)\s*=>\s*return \(numerator => (\d+), denominator => (\d+)\)/g)]
    .map((m) => ({ clockHz: Number(m[1].replaceAll("_", "")), numerator: Number(m[2]), denominator: Number(m[3]) }));
  const clockComments = [...smp.matchAll(/^\s*--\s*(Ultimate[^\n]*?) running(?: at)? ([\d.]+) MHz/gm)].map((m) => ({ product: m[1].trim(), mhz: Number(m[2]) }));

  // Public U2-family top levels that instantiate the sampler, with the clock they pass to slot_server_v4 (= sampler2).
  const tops = {};
  for (const name of ["u2p_riscv", "u2p_riscv_lattice", "ultimate_riscv_700a", "ultimate_mb_700a"]) {
    const p = `fpga/fpga_top/ultimate_fpga/vhdl_source/${name}.vhd`;
    const t = show(rev, p);
    const clk = lineOf(t, /g_clock_freq\s*=>\s*[\d_]+/);
    const samp = lineOf(t, /g_sampler\s*=>/);
    tops[name] = { file: p, clockHz: Number(/=>\s*([\d_]+)/.exec(clk.text)[1].replaceAll("_", "")), clockLine: clk.line, sampler: /=>\s*(.+?),?\s*$/.exec(samp.text)[1], samplerLine: samp.line };
  }
  return {
    revision: commit,
    ref: rev,
    cpuSpeeds: { u64: list("speeds_u64"), u64ii: list("speeds_u64ii") },
    turboControl: list("speed_regs"),
    turboRegValues: list("speedregs_regvalues"),
    systemMode: { ...list("color_sel"), defaultIndex: sysDefault, itemLine: sysMode.line },
    colorTimings: { file: ctPath, entries, order },
    videoFmt: { file: hPath, values: fmt },
    sampler: { file: smpPath, fractions, clockComments, u2Tops: tops },
  };
}

for (const rev of revs.length ? revs : ["8094c1661e492b82603607576c771bbf354ca039", "v3.15a"]) {
  const facts = extract(rev);
  const out = path.join(here, `firmware-facts-${rev.startsWith("v") ? rev : rev.slice(0, 8)}.json`);
  fs.writeFileSync(out, JSON.stringify(facts, null, 2) + "\n");
  console.log(`wrote ${path.relative(process.cwd(), out)}`);
}
