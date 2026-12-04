// Shared helpers for the gamedev knowledge tests (techniques, toolchain): Markdown code blocks,
// 64tass assembly, and a CPU run on the 6502-toolkit emulator. Not a test file.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Cpu6502 } from "6502-toolkit/cpu6502";
import { VICE_DRIVE_ARGS, haveTool, knowledgeVicePolicy, viceAvailability, viceCommand } from "../helpers/knowledgeVice.mjs";

export { haveTool };

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const readDoc = (name) => fs.readFileSync(path.join(repoRoot, "data", "gamedev", name), "utf8");

/** Fenced code blocks of a Markdown text, in order, with the 1-based line of the opening fence. */
export function codeBlocks(markdown) {
  const out = [];
  const lines = markdown.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].startsWith("```")) continue;
    const start = i;
    const body = [];
    for (i += 1; i < lines.length && !lines[i].startsWith("```"); i += 1) body.push(lines[i]);
    out.push({ line: start + 1, lang: lines[start].slice(3).trim(), text: body.join("\n") });
  }
  return out;
}

/** The one code block that contains `needle`. */
export function blockWith(markdown, needle) {
  const found = codeBlocks(markdown).filter((b) => b.text.includes(needle));
  if (found.length !== 1) throw new Error(`expected one code block containing ${JSON.stringify(needle)}, found ${found.length}`);
  return found[0].text;
}

export const have64tass = haveTool("64tass");

/** Skips the test, or fails it under KNOWLEDGE_VICE=1 (the knowledge-vice job image has 64tass 1.60; the PR build job sets only CI=1 and its image has no 64tass). */
export function skipOrFail64tass(t, reason) {
  if (knowledgeVicePolicy() === "require") throw new Error(`KNOWLEDGE_VICE=1 but ${reason}`);
  return t.skip(reason);
}

/** Assembles source text with 64tass (--cbm-prg); returns { prg, labels: Map name -> address, load }. */
export function assemble64tass(source, extraArgs = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gdev-"));
  try {
    fs.writeFileSync(path.join(dir, "a.asm"), source);
    execFileSync("64tass", ["-q", "--cbm-prg", "-l", path.join(dir, "a.lab"), "-o", path.join(dir, "a.prg"), path.join(dir, "a.asm"), ...extraArgs], { stdio: "pipe" });
    const prg = new Uint8Array(fs.readFileSync(path.join(dir, "a.prg")));
    const labels = new Map();
    for (const line of fs.readFileSync(path.join(dir, "a.lab"), "utf8").split("\n")) {
      const m = /^(\S+)\s*=\s*\$([0-9a-fA-F]+)/.exec(line);
      if (m) labels.set(m[1], parseInt(m[2], 16));
    }
    return { prg, labels, load: prg[0] | (prg[1] << 8) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** A 64 KB RAM image with the PRG loaded at its own load address, and a CPU over it. */
export function cpuWithPrg(prg, hooks) {
  const mem = new Uint8Array(65536);
  const load = prg[0] | (prg[1] << 8);
  mem.set(prg.subarray(2), load);
  return new Cpu6502(mem, hooks);
}

/**
 * Runs x64sc on a PRG loaded at `load`, started with `g <start>`, until the CPU reaches the label `done`;
 * then returns the bytes of each requested memory range. Wrapped in flock so auditors do not run two VICE
 * instances at once. The result is read from a file that a monitor checkpoint command writes.
 */
export async function runVice({ prg, load = 0x0810, start = 0x0810, done, ranges, args = [], timeoutMs = 60000 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gdevvice-"));
  try {
    fs.writeFileSync(path.join(dir, "p.prg"), prg);
    const lines = [`save "${path.join(dir, "started.bin")}" 0 0 1`, `load "${path.join(dir, "p.prg")}" 0`, `break ${done.toString(16)}`];
    const outs = ranges.map((r, i) => path.join(dir, `r${i}.bin`));
    // One checkpoint per range at the same address: each checkpoint carries one command.
    ranges.forEach((r, i) => {
      if (i > 0) lines.push(`break ${done.toString(16)}`);
      lines.push(`command ${i + 1} "save \\"${outs[i]}\\" 0 ${r.from.toString(16)} ${(r.from + r.length).toString(16)}"`);
    });
    lines.push(`g ${start.toString(16)}`);
    fs.writeFileSync(path.join(dir, "m.mon"), lines.join("\n") + "\n");
    const viceArgs = ["-console", "-sounddev", "dummy", "-warp", "-default", ...VICE_DRIVE_ARGS, "-initbreak", "ready", "-moncommands", path.join(dir, "m.mon"), ...args];
    const vice = viceAvailability();
    if (!vice.ok) throw new Error(`VICE is not available: ${vice.reason}`);
    const launch = viceCommand(vice, viceArgs);
    const child = spawn(launch.command, launch.args, { stdio: ["ignore", "ignore", "ignore"], detached: true, env: launch.env });
    const killGroup = () => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ } };
    // The lock can be held by another run for a long time: the time limit starts when VICE has begun.
    const lockDeadline = Date.now() + 20 * 60 * 1000;
    while (!fs.existsSync(path.join(dir, "started.bin")) && Date.now() < lockDeadline) await new Promise((r) => setTimeout(r, 200));
    const deadline = Date.now() + timeoutMs;
    // The checkpoint at `done` fires again after every instruction of the `jmp done` loop, so VICE truncates and
    // rewrites each result file continuously, and a read can see an empty or partial file. The data is final once
    // `done` is reached. When every file has its full size, the process group is stopped (SIGSTOP) so that no write
    // is in progress (VICE saves one byte more than `length`: the end address is inclusive), the files are read, and VICE is resumed if a file turned out short.
    let result = null;
    const sizeOk = () => outs.every((f, i) => { try { return fs.statSync(f).size >= ranges[i].length + 2; } catch { return false; } });
    while (Date.now() < deadline && !result) {
      if (sizeOk()) {
        try { process.kill(-child.pid, "SIGSTOP"); } catch { /* already gone */ }
        try {
          const reads = outs.map((f) => new Uint8Array(fs.readFileSync(f)));
          if (reads.every((b, i) => b.length >= ranges[i].length + 2)) result = reads.map((b, i) => b.subarray(2, 2 + ranges[i].length));
        } catch { /* file missing: retry */ }
        if (!result) { try { process.kill(-child.pid, "SIGCONT"); } catch { /* already gone */ } }
      }
      if (!result) await new Promise((r) => setTimeout(r, 50));
    }
    killGroup();
    if (!result) throw new Error("VICE did not reach the done label within the time limit");
    return result;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
