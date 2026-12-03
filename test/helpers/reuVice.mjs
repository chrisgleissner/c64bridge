// Runs a short REU program in VICE x64sc and reads the result from the REU image that VICE writes on exit.
// Used by test/knowledge/reuVice.test.mjs. No display is needed: x64sc runs with -console.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";

export const VICE_BINARY = process.env.VICE_BINARY || "/usr/local/bin/x64sc";
export const RESULT_OFFSET = 0x1f000; // inside the smallest REU (128 KB), away from every experiment

export function viceAvailable() {
  const found = spawnSync(VICE_BINARY, ["-help"], { encoding: "utf8", timeout: 20_000 });
  return !found.error && found.status === 0;
}

const hex = (n) => `$${n.toString(16).padStart(2, "0")}`;

/**
 * steps: [{ cmd, c64, reu, len, ctrl }] executed in order with $DF09 = 0.
 * data: bytes copied to $C000 before the first step.
 * reuSeed: [{ at, bytes }] written into the REU image before the start.
 * The register values $DF00-$DF0A read after the last step are returned in `registers`
 * ($DF00 is read first and is therefore the status before it is cleared).
 */
export function runReuProgram(spec) {
  return runBatch([spec])[0];
}

/** Runs several programs under one acquisition of the shared VICE lock. */
export function runBatch(specs) {
  const prepared = specs.map(prepare);
  try {
    const script = prepared.map((p) => p.args.map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(" ")).map((a) => `${JSON.stringify(VICE_BINARY)} ${a} </dev/null >/dev/null 2>&1`).join("; ");
    const run = process.env.C64_KNOWLEDGE_VICE_LOCK_HELD === "1" ? spawnSync("sh", ["-c", script], { encoding: "utf8", timeout: 600_000, stdio: ["ignore", "pipe", "pipe"] }) : spawnSync("flock", ["/tmp/c64bridge-knowledge-vice.lock", "sh", "-c", script], { encoding: "utf8", timeout: 1_200_000, stdio: ["ignore", "pipe", "pipe"] });
    if (run.error) throw run.error;
    return prepared.map((p) => {
      const out = fs.readFileSync(p.imagePath);
      if (out.length !== p.size) throw new Error(`REU image size changed: ${out.length}`);
      return { image: out, registers: [...out.subarray(RESULT_OFFSET, RESULT_OFFSET + 11)] };
    });
  } finally {
    for (const p of prepared) fs.rmSync(p.dir, { recursive: true, force: true });
  }
}

function prepare({ sizeKb, steps, data = [], reuSeed = [] }) {
  const rows = steps.map((s) => {
    const reu = s.reu ?? 0;
    const len = s.len ?? 1;
    const c64 = s.c64 ?? 0xc000;
    return [c64 & 255, c64 >> 8, reu & 255, (reu >> 8) & 255, (reu >> 16) & 255, len & 255, len >> 8, s.ctrl ?? 0, s.cmd]
      .map(hex).join(",");
  });
  const source = `* = $0801
         .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00
start    sei
         ldx #0
cpdata   lda data,x
         sta $c000,x
         inx
         cpx #${Math.max(data.length, 1)}
         bne cpdata
         ldy #0
next     ldx #0
rowcp    lda steps,y
         sta row,x
         iny
         inx
         cpx #9
         bne rowcp
         lda row
         sta $df02
         lda row+1
         sta $df03
         lda row+2
         sta $df04
         lda row+3
         sta $df05
         lda row+4
         sta $df06
         lda row+5
         sta $df07
         lda row+6
         sta $df08
         lda #0
         sta $df09
         lda row+7
         sta $df0a
         lda row+8
         sta $df01
         nop
         nop
         cpy #${steps.length * 9}
         bne next
         ldx #0
capture  lda $df00,x
         sta $c100,x
         inx
         cpx #11
         bne capture
         lda #$00
         sta $df02
         lda #$c1
         sta $df03
         lda #$00
         sta $df04
         lda #$f0
         sta $df05
         lda #$01
         sta $df06
         lda #11
         sta $df07
         lda #0
         sta $df08
         sta $df0a
         lda #$90
         sta $df01
halt     jmp halt
row      .byte 0,0,0,0,0,0,0,0,0
data     .byte ${(data.length ? data : [0]).map(hex).join(",")}
steps    .byte ${rows.join(",\n         .byte ")}
`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-reu-vice-"));
  const prg = path.join(dir, "reu.prg");
  fs.writeFileSync(prg, assemblyToPrgDetailed(source).prg);
  const image = Buffer.alloc(sizeKb * 1024);
  for (const seed of reuSeed) Buffer.from(seed.bytes).copy(image, seed.at);
  const imagePath = path.join(dir, "reu.img");
  fs.writeFileSync(imagePath, image);
  const args = ["-console", "-warp", "+sound", "-default", "-reu", "-reusize", String(sizeKb), "-reuimage", imagePath, "-reuimagerw",
    "-limitcycles", "6000000", "-autostart", prg];
  return { dir, imagePath, size: image.length, args };
}
