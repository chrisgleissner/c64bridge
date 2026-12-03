// Runs an assembled C64 program in VICE x64sc without a display and returns a result buffer.
// The program runs after autostart; its last instruction is `jmp finish`. The helper appends `finish`, which stashes
// `resultLength` bytes from `resultAddress` to the REU image; VICE writes the image on exit (-limitcycles).
// Used by the VICE experiments of test/knowledge/*.test.mjs. Same technique as test/helpers/reuVice.mjs.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";

export const VICE_BINARY = process.env.VICE_BINARY || "/usr/local/bin/x64sc";
const RESULT_OFFSET = 0x1f000;

export function viceAvailable() {
  const found = spawnSync(VICE_BINARY, ["-help"], { encoding: "utf8", timeout: 20_000 });
  return !found.error && found.status === 0;
}

/**
 * source: assembly that starts with `* = $0801`, the BASIC stub `.byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00`
 *         and ends its work with `jmp finish`.
 * Returns { result: number[], stderr }.
 */
export function runViceProgram({ source, resultAddress, resultLength, video = "pal", extraArgs = [], limitCycles = 12_000_000, files = {} }) {
  const epilogue = `
finish   sei
         lda #<${resultAddress}
         sta $df02
         lda #>${resultAddress}
         sta $df03
         lda #$00
         sta $df04
         lda #$00
         sta $df05
         lda #$00
         sta $df06
         lda #<${resultLength}
         sta $df07
         lda #>${resultLength}
         sta $df08
         lda #0
         sta $df0a
         lda #$90
         sta $df01
halt     jmp halt
`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-vice-prog-"));
  try {
    // The stash target offset is fixed by the REU registers $DF04-$DF06; set it to RESULT_OFFSET.
    const patched = epilogue
      .replace("lda #$00\n         sta $df04", `lda #$${(RESULT_OFFSET & 255).toString(16).padStart(2, "0")}\n         sta $df04`)
      .replace("lda #$00\n         sta $df05", `lda #$${((RESULT_OFFSET >> 8) & 255).toString(16).padStart(2, "0")}\n         sta $df05`)
      .replace("lda #$00\n         sta $df06", `lda #$${(RESULT_OFFSET >> 16).toString(16).padStart(2, "0")}\n         sta $df06`);
    const prg = path.join(dir, "prog.prg");
    fs.writeFileSync(prg, assemblyToPrgDetailed(source + patched).prg);
    for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), data);
    const image = path.join(dir, "reu.img");
    fs.writeFileSync(image, Buffer.alloc(128 * 1024));
    const args = ["-console", "-warp", "+sound", "-default", `-${video}`, "-reu", "-reusize", "128", "-reuimage", image, "-reuimagerw",
      "-limitcycles", String(limitCycles), ...extraArgs.map((a) => a.replace("{dir}", dir)), "-autostart", prg];
    const lock = process.env.C64BRIDGE_VICE_LOCK_HELD === "1" ? [] : ["flock", "/tmp/c64bridge-knowledge-vice.lock"];
    const run = spawnSync(lock[0] ?? VICE_BINARY, [...lock.slice(1), ...(lock.length ? [VICE_BINARY] : []), ...args], { encoding: "utf8", timeout: 1_500_000, stdio: ["ignore", "pipe", "pipe"], cwd: dir });
    if (run.error) throw run.error;
    const out = fs.readFileSync(image);
    return { result: [...out.subarray(RESULT_OFFSET, RESULT_OFFSET + resultLength)], stderr: run.stderr, stdout: run.stdout };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
