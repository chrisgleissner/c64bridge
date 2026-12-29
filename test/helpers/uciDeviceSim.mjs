// A small model of the Ultimate Command Interface (registers $DF1C-$DF1F) and of its network target,
// used to run test/fixtures/gd2/ultimate/uci-leaderboard.asm on the 6502 interpreter that ships with
// sidsource (loaded by file path: it is not an exported entry point; test use only).
// Time is the cycle count of the interpreter at 985,248 Hz. The jiffy clock ($A0-$A2) advances
// every 16,421 cycles, but only while the I flag is clear, as the KERNAL IRQ would.
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { handleLeaderboardRequest, newLeaderboardState } from "../../src/testing/leaderboardServer.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const { Cpu6502 } = await import(pathToFileURL(path.join(root, "node_modules/sidsource/dist/sidSourceEmulator.js")).href);

export const CYCLES_PER_SECOND = 985_248;
const CYCLES_PER_JIFFY = 16_421;
const ascii = (text) => [...text].map((ch) => ch.charCodeAt(0));
const text = (bytes) => String.fromCharCode(...bytes);

/**
 * options:
 *   uci (default true): $DF1D identifies the interface
 *   initial: { blocks: [[...], ...] } leaves the interface in data-more/data-last with those blocks;
 *            { busyMs } leaves it busy for that long, then idle (ABORT is ignored while busy)
 *   open: { handle, delayMs, fail: "11,ERROR ON CONNECT: 113", never: true }
 *   emptyReads: READ_SOCKET answers "02,NO DATA: 11" this many times first
 *   reply: { payload?: string, blocks?: number } overrides what the server would answer (payload is sent as is)
 *   poison: byte written over $C100-$C1FF before the run
 */
export function runUciFixture(built, options = {}) {
  const symbols = Object.fromEntries(built.symbols);
  const mem = new Uint8Array(0x10000);
  const load = built.prg[0] | (built.prg[1] << 8);
  mem.set(built.prg.subarray(2), load);
  if (options.poison !== undefined) mem.fill(options.poison, 0xc100, 0xc200);
  for (const [address, bytes] of Object.entries(options.patch ?? {})) mem.set(bytes, Number(address));

  const events = [];
  const violations = [];
  const commands = [];
  const writes = [];
  const server = newLeaderboardState();
  let cpu;
  let irqCycles = 0;
  let lastCycles = 0;

  // Interface state: idle | busy | last | more.
  const dev = { state: "idle", blocks: [], status: [], cmd: [], doneAt: 0, then: "last", abortIgnoredUntil: 0, emptyReads: options.emptyReads ?? 0 };
  const settle = () => {
    if (dev.state === "busy" && cpu.cycles >= dev.doneAt) dev.state = dev.then;
  };
  const stateBits = () => ({ idle: 0x00, busy: 0x10, last: 0x20, more: 0x30 })[dev.state];

  if (options.initial?.blocks) {
    dev.blocks = options.initial.blocks.map((block) => [...block]);
    dev.state = dev.blocks.length > 1 ? "more" : "last";
  } else if (options.initial?.busyMs) {
    dev.state = "busy";
    dev.then = "idle";
    dev.doneAt = (options.initial.busyMs / 1000) * CYCLES_PER_SECOND;
    dev.abortIgnoredUntil = dev.doneAt;
  }

  const network = (cmd) => {
    const [target, command] = cmd;
    if (target !== 3) return { status: "21,UNKNOWN COMMAND" };
    if (command === 0x07) {
      const open = options.open ?? {};
      commands.push({ kind: "open", port: cmd[2] | (cmd[3] << 8), host: text(cmd.slice(4)) });
      if (open.never) return { never: true };
      if (open.fail) return { status: open.fail, delayMs: open.delayMs ?? 0 };
      return { blocks: [[open.handle ?? 5]], status: "00,OK", delayMs: open.delayMs ?? 0 };
    }
    if (command === 0x11) {
      writes.push({ handle: cmd[2], data: text(cmd.slice(3)) });
      commands.push({ kind: "write", handle: cmd[2] });
      return { blocks: [[cmd.length - 3, 0]], status: "00,OK" };
    }
    if (command === 0x10) {
      commands.push({ kind: "read", handle: cmd[2], length: cmd[3] | (cmd[4] << 8) });
      if (dev.emptyReads > 0) {
        dev.emptyReads -= 1;
        return { status: "02,NO DATA: 11", delayMs: 40 };
      }
      const request = writes.at(-1)?.data.replace(/\n$/, "") ?? "";
      const payload = ascii(options.reply?.payload ?? `${handleLeaderboardRequest(server, request)}\n`);
      const framed = [payload.length & 0xff, payload.length >> 8, ...payload];
      const parts = options.reply?.blocks ?? 1;
      const size = Math.ceil(framed.length / parts);
      const blocks = Array.from({ length: parts }, (_, index) => framed.slice(index * size, (index + 1) * size));
      return { blocks, status: "00,OK" };
    }
    if (command === 0x09) {
      commands.push({ kind: "close", handle: cmd[2] });
      return { status: "00,OK" };
    }
    return { status: "21,UNKNOWN COMMAND" };
  };

  const hooks = {
    read(address) {
      if (address >= 0xa0 && address <= 0xa2) {
        const jiffies = Math.floor(irqCycles / CYCLES_PER_JIFFY);
        return (jiffies >> (8 * (2 - (address - 0xa0)))) & 0xff;
      }
      if (address === 0xdf1d) return options.uci === false ? 0xff : 0xc9;
      if (options.uci === false || address < 0xdf1c || address > 0xdf1f) return undefined;
      settle();
      if (address === 0xdf1c) {
        // Data is available in data-last and data-more; the status string only with the last block.
        return (dev.state === "busy" ? 1 : 0) | stateBits() | (dev.status.length && dev.state === "last" ? 0x40 : 0) | (dev.blocks[0]?.length && (dev.state === "last" || dev.state === "more") ? 0x80 : 0);
      }
      if (address === 0xdf1e) return dev.state === "busy" || !dev.blocks[0]?.length ? 0 : dev.blocks[0].shift();
      return dev.state !== "last" || !dev.status.length ? 0 : dev.status.shift();
    },
    write(address, value) {
      if (options.uci === false || address < 0xdf1c || address > 0xdf1f) return;
      settle();
      if (address === 0xdf1d) {
        if (dev.state !== "idle") violations.push(`command byte written in state ${dev.state}`);
        else dev.cmd.push(value);
        return;
      }
      if (address !== 0xdf1c) return;
      if (value === 0x01) {
        if (dev.state !== "idle") {
          violations.push(`PUSH_CMD in state ${dev.state}`);
          return;
        }
        events.push("push");
        const answer = network([...dev.cmd]);
        dev.cmd = [];
        dev.blocks = (answer.blocks ?? []).map((block) => [...block]);
        dev.status = ascii(answer.status ?? "");
        dev.state = "busy";
        dev.then = dev.blocks.length > 1 ? "more" : "last";
        dev.doneAt = answer.never ? Infinity : cpu.cycles + ((answer.delayMs ?? 1) / 1000) * CYCLES_PER_SECOND;
      } else if (value === 0x02) {
        events.push("ack");
        if (dev.state === "last") {
          dev.state = "idle";
          dev.blocks = [];
          dev.status = [];
        } else if (dev.state === "more") {
          // The interface fetches the next block: busy for 1 ms, then data-more or data-last.
          dev.blocks.shift();
          dev.state = "busy";
          dev.then = dev.blocks.length > 1 ? "more" : "last";
          dev.doneAt = cpu.cycles + CYCLES_PER_SECOND / 1000;
        }
      } else if (value === 0x04) {
        events.push("abort");
        if (cpu.cycles >= dev.abortIgnoredUntil) {
          dev.state = "idle";
          dev.blocks = [];
          dev.status = [];
          dev.cmd = [];
        }
      } else if (value === 0x08) {
        events.push("clear");
      }
    },
  };

  cpu = new Cpu6502(mem, hooks);
  cpu.sp = 0xff;
  cpu.i = 0;
  cpu.pc = symbols.main;
  const maxSteps = options.maxSteps ?? 12_000_000;
  let steps = 0;
  while (cpu.pc !== symbols.hang) {
    cpu.step();
    if (!cpu.i) irqCycles += cpu.cycles - lastCycles;
    lastCycles = cpu.cycles;
    steps += 1;
    if (steps > maxSteps) throw new Error(`the fixture did not finish within ${maxSteps} instructions (pc=$${cpu.pc.toString(16)}, jiffies=${Math.floor(irqCycles / CYCLES_PER_JIFFY)})`);
  }
  const result = {
    resCode: mem[symbols.res_code],
    resLen: mem[symbols.res_len],
    resText: text(mem.subarray(symbols.res_text, symbols.res_text + mem[symbols.res_len])),
    screen: mem.subarray(0x0400 + 12 * 40, 0x0400 + 12 * 40 + 40),
    elapsedSeconds: cpu.cycles / CYCLES_PER_SECOND,
    jiffies: Math.floor(irqCycles / CYCLES_PER_JIFFY),
    events,
    violations,
    commands,
    writes,
    mem,
  };
  return result;
}
