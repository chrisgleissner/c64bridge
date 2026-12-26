// VICE 3.11 runs ten SIDs: -sidextra 9 with -sid2address to -sid10address, and the tenth SID is audible.
import assert from "#test/assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assemblyToPrg } from "../../src/tools/translation/assembler.js";
import { viceCommand, viceKnowledgeTest } from "../helpers/knowledgeVice.mjs";

const ADDRESSES = Array.from({ length: 10 }, (_, i) => 0xd400 + i * 0x20);

// A sawtooth on the SID at $D520 only, then volume 0 on the SID at $D400. Without a tenth chip $D520 is a mirror
// of $D400, so the last write silences the tone.
const PROGRAM = `
*=$0801
.byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00
  sei
  lda #$00
  sta $d520
  lda #$1c
  sta $d521
  lda #$00
  sta $d525
  lda #$f0
  sta $d526
  lda #$0f
  sta $d538
  lda #$21
  sta $d524
  lda #$00
  sta $d418
loop:
  jmp loop
`;

/** Root mean square of the last second of the 48 kHz mono recording of 8 million cycles with `sids` SIDs. */
function record(vice, directory, sids) {
  const prg = path.join(directory, "tenth.prg");
  const wav = path.join(directory, `${sids}.wav`);
  fs.writeFileSync(prg, assemblyToPrg(PROGRAM));
  const extra = ADDRESSES.slice(1, sids).flatMap((address, i) => [`-sid${i + 2}address`, `0x${address.toString(16)}`]);
  const { command, args, env } = viceCommand(vice, [
    "-default", "-console", "-sound", "-sounddev", "wav", "-soundarg", wav, "-soundrate", "48000", "-soundoutput", "1",
    "-sidextra", String(sids - 1), ...extra,
    "+autostart-warp", "-autostartprgmode", "1", "-autostart", prg, "-limitcycles", "8000000",
  ], { timeoutSec: 120 });
  const run = spawnSync(command, args, { env, encoding: "utf8" });
  assert.ok(fs.existsSync(wav), `${sids} SIDs: no recording (status ${run.status}) ${run.stdout?.slice(-500)}`);
  const samples = fs.readFileSync(wav).subarray(44);
  let sum = 0;
  const count = Math.min(48_000, Math.floor(samples.length / 2));
  const first = Math.floor(samples.length / 2) - count;
  const values = Array.from({ length: count }, (_, i) => samples.readInt16LE((first + i) * 2));
  const mean = values.reduce((total, value) => total + value, 0) / count;
  for (const value of values) sum += (value - mean) ** 2;
  return Math.sqrt(sum / count);
}

viceKnowledgeTest(["ULT-127", "SWV-274"], "x64sc plays the tenth SID at $D520 with -sidextra 9 and -sid2address to -sid10address", { display: true }, (t, vice) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-ten-sid-"));
  try {
    const ten = record(vice, directory, 10);
    const nine = record(vice, directory, 9);
    t.diagnostic(`RMS with ten SIDs ${ten.toFixed(1)}, with nine ${nine.toFixed(1)}`);
    assert.ok(ten > 300, `the tenth SID is silent: RMS ${ten}`);
    assert.ok(nine < ten / 20, `without a tenth SID $D520 is a mirror of $D400 with volume 0: RMS ${nine}`);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
