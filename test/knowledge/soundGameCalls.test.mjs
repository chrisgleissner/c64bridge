// The rules for calling a SIDSource game build: the walkthrough program of the sid-music skill runs on a 6502 emulator with a
// model of the raster register, and the calls of the player are counted.
import test from "#test/runner";
import assert from "#test/assert";
import { Cpu6502 } from "6502-toolkit";
import { compileSidSource } from "sidsource";
import { parseSidSource } from "sidsource/sidsource";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";
import { FRAMES_PER_SECOND, gameCallRules, otherStandard } from "../../src/tools/sidsourceCallRules.js";
import { auditionWrapperSource } from "../../src/tools/sidsourceSfx.js";
import { read } from "./soundOracles.mjs";

const gameBuild = (example) => compileSidSource(parseSidSource(read(`data/sound/examples/${example}.yaml`)), { target: "game", origin: 0x3000, measure: false });

/** A game build in the memory of a 6502 emulator that records the SID writes. */
function player(build) {
  const mem = new Uint8Array(65536);
  mem.set(build.combined, 0x3000);
  mem[1] = 0x37;
  mem[0x02a6] = 1;
  const writes = [];
  const cpu = new Cpu6502(mem, { write: (address, value) => { if (address >= 0xd400 && address < 0xd419) writes.push(`${address}=${value}`); } });
  const { init, play, stop } = build.contract.entryPoints;
  return {
    cpu, init, play, stop,
    /** The SID writes of `count` play calls, one string per call; a corrupted song can keep the player in a loop. */
    calls(count) {
      return Array.from({ length: count }, () => {
        writes.length = 0;
        try {
          cpu.call(play, {}, 50_000);
        } catch {
          return "hang";
        }
        return writes.join(" ");
      });
    },
  };
}

const skill = read(".github/skills/sid-music/SKILL.md") + read("data/sound/music-jobs.md");
const MACHINES = {
  PAL: { lines: 312, cycles: 63, flag: 1, hz: 985_248 },
  NTSC: { lines: 263, cycles: 65, flag: 0, hz: 1_022_727 },
};

/** The program of the walkthrough, with a counter in place of the player. */
function walkthroughProgram() {
  const [, listing] = /## Walkthrough: game developer[\s\S]*?```asm\n([\s\S]*?)```/.exec(skill);
  assert.match(listing, /\.include "/);
  return listing.replace(/^.*\.include ".*$/m, `
sidsource_fx_coin = 0
* = $8000
sidsource_init: rts
sidsource_play: inc $c000
         bne done
         inc $c001
done:    rts
sidsource_sfx: rts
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

/**
 * Runs `entry` once and lets one play call interrupt it before instruction `at`, with the registers saved as an interrupt
 * handler does. Returns the SID writes of the following play calls and the number of instructions of the entry.
 */
function interrupted(build, entry, at) {
  const machine = player(build);
  const { cpu } = machine;
  cpu.call(machine.init, { a: 0, x: 0 });
  machine.calls(20);
  const back = 0xcff0;
  const jump = (address) => { cpu.push((back - 1) >> 8); cpu.push((back - 1) & 0xff); cpu.pc = address; };
  // A corrupted song can keep the player in a loop.
  const run = (each) => { for (const limit = cpu.steps + 100_000; cpu.pc !== back && cpu.steps < limit;) { each(); cpu.step(); } };
  if (at === "before") cpu.call(machine.play);
  Object.assign(cpu, { a: 1, x: 0, y: 0, sp: 0xff });
  jump(machine[entry]);
  let count = 0;
  run(() => {
    if (count === at) {
      const saved = { a: cpu.a, x: cpu.x, y: cpu.y, pc: cpu.pc, sp: cpu.sp };
      const flags = cpu.status();
      jump(machine.play);
      run(() => {});
      Object.assign(cpu, saved);
      cpu.setStatus(flags);
    }
    count += 1;
  });
  if (at === "after") cpu.call(machine.play);
  return { count, writes: machine.calls(40).slice(5, 35).join("\n") };
}

knowledgeTest(["SWV-300"], "a play call inside init can corrupt the new song; before or after init, as with SEI, it cannot", () => {
  const build = gameBuild("game_songs");
  const late = (entry) => { const { count } = interrupted(build, entry, "none"); return Array.from({ length: Math.min(60, count) }, (_, i) => count - 1 - i); };
  const allowed = (entry) => [interrupted(build, entry, "before").writes, interrupted(build, entry, "after").writes];
  const init = allowed("init");
  assert.ok(late("init").some((at) => !init.includes(interrupted(build, "init", at).writes)), "no position inside init changed the song");
  const stop = allowed("stop");
  for (const at of late("stop")) assert.ok(stop.includes(interrupted(build, "stop", at).writes), `play before instruction ${at} of stop changed the state`);
  assert.match(skill, /Wrap `init` in `SEI`\/`CLI` always, also for a song change/);
  assert.ok(gameCallRules(build.contract).some((rule) => /^Interrupts: sei before init and cli after it, also for a song change/.test(rule)));
});

knowledgeTest(["SWV-301"], "one play call with the decimal flag set can also change the calls after it", () => {
  const build = gameBuild("arp_ballad");
  const written = (decimalAt) => {
    const machine = player(build);
    machine.cpu.call(machine.init, { a: 0, x: 0 });
    return Array.from({ length: 120 }, (_, i) => {
      machine.cpu.d = i === decimalAt ? 1 : 0;
      return machine.calls(1)[0];
    });
  };
  const reference = written(-1);
  // A few calls do no addition that D changes for good (2 of the first 60), so most of the sampled calls must show it.
  const lasting = [0, 10, 20, 30, 40, 50].filter((at) => written(at).some((value, i) => i > at + 1 && value !== reference[i]));
  assert.ok(lasting.length >= 4, `D set changed later calls only at ${lasting}`);
  assert.match(build.contract.flags, /decimal flags are never changed/);
  assert.ok(gameCallRules(build.contract).some((rule) => /^Decimal mode: cld before every call/.test(rule)));
});

knowledgeTest(["SWV-302"], "with two calls a frame the first call leaves a state that the second one changes", () => {
  const build = gameBuild("drum_and_bass");
  assert.equal(build.contract.playCallsPerFrame, 2);
  const machine = player(build);
  machine.cpu.call(machine.init, { a: 0, x: 0 });
  const registers = () => machine.cpu.mem.slice(0xd400, 0xd419).join();
  let changed = 0;
  for (let frame = 0; frame < 200; frame += 1) {
    machine.calls(1);
    const first = registers();
    machine.calls(1);
    if (registers() !== first) changed += 1;
  }
  assert.ok(changed > 100, `${changed} of 200 frames`);
  assert.match(skill, /for 2 calls use two raster lines 156 apart on PAL/);
  assert.ok(gameCallRules(build.contract).some((rule) => /^Spacing: space 2 calls evenly over the frame, one every 156 raster lines on PAL/.test(rule)));
  assert.ok(!gameCallRules(gameBuild("fuer_elise").contract).some((rule) => /^Spacing/.test(rule)));
});

knowledgeTest(["SWV-303"], "play after stop continues the song and turns the volume on again; after init it plays from the start", () => {
  const build = gameBuild("acid_line");
  const machine = player(build);
  const volume = () => machine.cpu.mem[0xd418] & 15;
  machine.cpu.call(machine.init, { a: 0, x: 0 });
  const start = machine.calls(50).join("\n");
  machine.calls(250);
  assert.ok(volume() > 0);
  machine.cpu.call(machine.stop);
  assert.equal(volume(), 0);
  machine.calls(20);
  assert.equal(volume(), 0, "the volume does not come back at once, so a short test does not show it");
  machine.calls(980);
  assert.ok(volume() > 0, "the song is silent after stop: remove the rule");
  machine.cpu.call(machine.stop);
  machine.cpu.call(machine.init, { a: 0, x: 0 });
  assert.equal(machine.calls(50).join("\n"), start);
  const rule = /After `stop` do not call `play` until the next `init`/;
  assert.match(skill, rule);
  assert.match(read("data/gamedev/techniques.md"), rule);
  assert.ok(gameCallRules(build.contract).some((text) => /^Stop: after stop do not call play until the next init\./.test(text)));
});

/** Runs the audition wrapper with a stub player and returns the cycles at which it called play. */
function auditionCalls({ lines, cycles, hz, flag }, playCallsPerSecond) {
  const mem = new Uint8Array(65536);
  const at = [];
  let started = null;
  let latch = 0xffff;
  let seen = 0;
  const cpu = new Cpu6502(mem, {
    read(address) {
      if (address === 0xd012) return Math.floor(cpu.cycles / cycles) % lines & 0xff;
      if (address === 0xdc0d) { // timer A of CIA 1: the flag is set at each underflow and cleared by the read
        const underflows = started === null ? 0 : Math.floor((cpu.cycles - started) / (latch + 1));
        const set = underflows > seen;
        seen = underflows;
        return set ? 1 : 0;
      }
      return undefined;
    },
    write(address, value) {
      if (address === 0xdc04) latch = (latch & 0xff00) | value;
      if (address === 0xdc05) latch = (latch & 0xff) | (value << 8);
      if (address === 0xdc0e && value & 1) { started = cpu.cycles; seen = 0; }
    },
  });
  const source = auditionWrapperSource({ init: 0x0900, play: 0x0910, sfx: 0x0920, clock: flag ? 0 : 1, effect: 0, voice: undefined, playCallsPerSecond, nonce: 7 });
  const prg = assemblyToPrgDetailed(source).prg;
  mem.set(prg.subarray(2), 0x0801);
  mem[0x0900] = mem[0x0910] = 0x60;
  mem.set([0x18, 0x60], 0x0920);
  cpu.pc = 0x080d;
  while (cpu.cycles < hz) {
    if (cpu.pc === 0x0910) at.push(cpu.cycles);
    cpu.step();
  }
  return { at, accepted: mem[0x02f0] };
}

test("audition_sfx spaces the play calls evenly and at the rate of the score on both standards", () => {
  for (const [name, machine] of Object.entries(MACHINES)) {
    for (const score of ["PAL", "NTSC"]) {
      for (const playCalls of [1, 2, 4]) {
        const rate = FRAMES_PER_SECOND[score] * playCalls;
        const { at, accepted } = auditionCalls(machine, rate);
        const label = `${score} score, ${playCalls} calls a frame, ${name} machine`;
        assert.ok(Math.abs(at.length - rate) <= 2, `${label}: ${at.length} calls in a second`);
        const ideal = machine.hz / rate;
        const gaps = at.slice(1).map((cycle, i) => cycle - at[i]);
        assert.ok(gaps.every((gap) => Math.abs(gap - ideal) < 100), `${label}: gaps of ${Math.min(...gaps)} to ${Math.max(...gaps)} cycles, not ${Math.round(ideal)}`);
        assert.equal(accepted, 1);
      }
    }
  }
});
