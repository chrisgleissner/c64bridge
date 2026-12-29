// Offline emulation of a SIDSOURCE music player, to compare with the RAM of a running machine (doc/sidsource-cookbook.md,
// "Verification on an Ultimate 64"). The player code is loaded into a 64 KB image, its init routine runs once and its play
// routine runs N times on the 6502 emulator of the 6502-toolkit package. "Player state matches" means: after some whole
// number N of play calls, every byte of the player's memory range equals the byte in the machine.
import { Cpu6502 } from '6502-toolkit/cpu6502';

const STOP = Symbol('stop');

/** A 64 KB image with `bytes` at `load` (the I/O area is plain RAM here; the player's SID writes land in it and are not compared). */
export function imageOf(bytes, load) {
  const mem = new Uint8Array(0x10000);
  mem.set(bytes, load);
  mem[1] = 0x37;
  return mem;
}

/**
 * Runs init and then up to `maxCalls` play calls on a copy of `image`. `visit(calls, mem)` is called after init (calls = 0)
 * and after every play call (and the sound effect calls listed in `sfx`, which follow the play call they name); the run
 * stops when it returns true. `beforeWrite(mem, calls)` is called before every store of the emulated code (`mem` is the state
 * after the previous store, `calls` the number of completed play calls); the run stops when it returns true. Returns the
 * number of calls made and the sorted addresses in [from, to) that were written with a different value than they held
 * before (init included).
 */
export function runPlayer({ image, init, initA = 0, initX = 0, play, maxCalls, from, to, visit, sfx = [], beforeWrite }) {
  const mem = Uint8Array.from(image);
  const before = Uint8Array.from(image);
  const changed = new Set();
  let calls = 0;
  const cpu = new Cpu6502(mem, {
    write(address, value) {
      if (beforeWrite?.(mem, calls)) throw STOP;
      if (address >= from && address < to && before[address] !== value) changed.add(address);
    },
  });
  const result = () => ({ calls, changed: [...changed].sort((a, b) => a - b) });
  try {
    cpu.call(init, { a: initA, x: initX });
    if (visit?.(0, mem, changed)) return result();
    while (calls < maxCalls) {
      cpu.call(play);
      calls++;
      // A sound effect started by the program after its play call number `at`: sfx = [{ at, call: address, a: effect }].
      for (const e of sfx) if (e.at === calls) cpu.call(e.call, { a: e.a, x: 0 });
      if (visit?.(calls, mem, changed)) break;
    }
  } catch (e) {
    if (e !== STOP) throw e;
  }
  return result();
}

/** The addresses of [from, to) that the player changes during init and `maxCalls` play calls. */
export function dynamicAddresses(spec, maxCalls) {
  return runPlayer({ ...spec, maxCalls }).changed;
}

/**
 * The number of play calls after which the emulated memory equals `snapshot` (the bytes of [from, to) read from the
 * machine) at every address in `dynamic`, searched from `lowest` to `highest`; null when no number matches. The
 * addresses outside `dynamic` are compared once, at the matching call (`staticEqual`): a byte that the player never
 * changes in the emulation must equal the byte in the machine.
 */
export function matchCalls(spec, snapshot, dynamic, { lowest = 0, highest }) {
  const { from, to } = spec;
  let found = null;
  runPlayer({
    ...spec, maxCalls: highest,
    visit(calls, mem) {
      if (calls < lowest) return false;
      for (const a of dynamic) if (mem[a] !== snapshot[a - from]) return false;
      let staticEqual = true;
      const skip = new Set(dynamic);
      for (let a = from; a < to; a++) if (!skip.has(a) && mem[a] !== snapshot[a - from]) { staticEqual = false; break; }
      found = { calls, staticEqual };
      return true;
    },
  });
  return found;
}

/**
 * Like matchCalls, for a snapshot that the machine took while a play call was running (the DMA read stops the CPU at any
 * instruction): finds the first state between two memory writes of the emulated play calls that equals the snapshot at every
 * address in `dynamic`. `calls` is the number of play calls completed before that state. Returns null when there is none.
 */
export function matchInsideCall(spec, snapshot, dynamic, { lowest = 0, highest }) {
  const { from, to } = spec;
  let found = null;
  const equal = (mem) => { for (const a of dynamic) if (mem[a] !== snapshot[a - from]) return false; return true; };
  runPlayer({
    ...spec, maxCalls: highest,
    beforeWrite(mem, calls) {
      if (calls < lowest || !equal(mem)) return false;
      const skip = new Set(dynamic);
      let staticEqual = true;
      for (let a = from; a < to; a++) if (!skip.has(a) && mem[a] !== snapshot[a - from]) { staticEqual = false; break; }
      found = { calls, staticEqual };
      return true;
    },
  });
  return found;
}

/** How many play call counts 0..highest give a state that equals `snapshot` at every address in `dynamic` (1 when the state identifies the count). */
export function countMatches(spec, snapshot, dynamic, highest) {
  let n = 0;
  runPlayer({
    ...spec, maxCalls: highest,
    visit(calls, mem) { if (dynamic.every((a) => mem[a] === snapshot[a - spec.from])) n++; return false; },
  });
  return n;
}

/** The gate bit of SID voice 3 (`$D412` bit 0, written into the emulated image) after init (index 0) and after each play call. */
export function voice3Gates(spec, maxCalls) {
  const gates = [];
  runPlayer({ ...spec, maxCalls, visit(calls, mem) { gates[calls] = mem[0xd412] & 1; return false; } });
  return Uint8Array.from(gates);
}

/**
 * How long a poll of the voice 3 envelope (`$D41C`) has to run, in play calls, when it starts at some call in [lo, hi]
 * (the start is known only to that interval): the longest time from a start to the end of the first gate-on run of at least
 * `minRun` calls that begins at or after it, with `minRun` calls of margin. null when some start is followed by no such run
 * within `gates` (the voice 3 is then not known to sound).
 */
export function pollCalls(gates, lo, hi, minRun) {
  const runs = [];
  for (let i = 0; i < gates.length;) {
    if (!gates[i]) { i++; continue; }
    let j = i;
    while (j < gates.length && gates[j]) j++;
    if (j < gates.length && j - i >= minRun) runs.push([i, j]);
    i = j;
  }
  if (!runs.length || hi >= gates.length) return null;
  let worst = 0;
  for (let p = lo; p <= hi; p++) {
    const next = runs.find(([a, b]) => b - Math.max(a, p) >= minRun);
    if (!next) return null;
    worst = Math.max(worst, Math.max(next[0], p) + minRun - p);
  }
  return worst + minRun;
}

/** True when the voice 3 gate is never on from call `lo` to the end of `gates`. */
export const voice3Silent = (gates, lo) => !gates.slice(lo).some(Boolean);
