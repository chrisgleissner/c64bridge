// The rules for calling a SIDWave game build: the walkthrough program of the sid-music skill runs on a 6502 emulator with a
// model of the raster register, and the calls of the player are counted.
import assert from "#test/assert";
import { Cpu6502 } from "6502-toolkit";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";
import { FRAMES_PER_SECOND, gameCallRules, otherStandard } from "../../src/tools/sidwaveCallRules.js";
import { read } from "./soundOracles.mjs";

const skill = read(".github/skills/sid-music/SKILL.md");
const MACHINES = {
  PAL: { lines: 312, cycles: 63, flag: 1, hz: 985_248 },
  NTSC: { lines: 263, cycles: 65, flag: 0, hz: 1_022_727 },
};

/** The program of the walkthrough, with a counter in place of the player. */
function walkthroughProgram() {
  const [, listing] = /## Walkthrough: game developer[\s\S]*?```asm\n([\s\S]*?)```/.exec(skill);
  assert.match(listing, /\.include "/);
  return listing.replace(/^.*\.include ".*$/m, `
sidwave_fx_coin = 0
* = $8000
sidwave_init: rts
sidwave_play: inc $c000
         bne done
         inc $c001
done:    rts
sidwave_sfx: rts
`);
}

/** Runs the program for `frames` video frames and returns the play calls per second. */
function callRate({ lines, cycles, flag, hz }, frames) {
  const mem = new Uint8Array(65536);
  const prg = assemblyToPrgDetailed(walkthroughProgram()).prg;
  const load = prg[0] | (prg[1] << 8);
  mem.set(prg.subarray(2), load);
  mem[0x02a6] = flag;
  mem[0xdc00] = 0x7f; // fire not pressed
  const cpu = new Cpu6502(mem);
  cpu.pc = load;
  const end = frames * lines * cycles;
  while (cpu.cycles < end) {
    mem[0xd012] = Math.floor(cpu.cycles / cycles) % lines & 0xff;
    cpu.step();
  }
  return (mem[0xc000] | (mem[0xc001] << 8)) / (cpu.cycles / hz);
}

knowledgeTest(["SWV-299"], "the walkthrough program calls play at the rate of a PAL score on PAL and on NTSC", () => {
  for (const [name, machine] of Object.entries(MACHINES)) {
    const rate = callRate(machine, 512);
    assert.ok(Math.abs(rate / FRAMES_PER_SECOND.PAL - 1) < 0.005, `${name}: ${rate} calls a second`);
  }
  // one call a frame on the other standard
  assert.equal(Math.round((FRAMES_PER_SECOND.NTSC / FRAMES_PER_SECOND.PAL - 1) * 100), 19);
  assert.equal(Math.round((FRAMES_PER_SECOND.PAL / FRAMES_PER_SECOND.NTSC - 1) * 100), -16);
  assert.match(skill, /on NTSC a PAL score then runs 19 % fast, on PAL an NTSC score 16 % slow/);
});

knowledgeTest(["SWV-299"], "the steps in the call rules keep the tempo within half a percent on the other standard", () => {
  for (const system of ["PAL", "NTSC"]) {
    const { other, step, extra } = otherStandard(system);
    const rate = FRAMES_PER_SECOND[other] * ((extra ? 1 : 0) + step / 256);
    assert.ok(Math.abs(rate / FRAMES_PER_SECOND[system] - 1) < 0.005, `${system} on ${other}: ${rate}`);
    const [tempo] = gameCallRules({ system, playCallsPerFrame: 1 });
    assert.match(tempo, new RegExp(`right on ${system} only.*On ${other}.*add ${step} to a byte`));
  }
  assert.match(gameCallRules({ system: "PAL", playCallsPerFrame: 1 })[0], /19% too fast.*only on carry/);
  assert.match(gameCallRules({ system: "NTSC", playCallsPerFrame: 1 })[0], /16% too slow.*again on carry/);
});
