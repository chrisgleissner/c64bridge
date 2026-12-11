// VICE 3.10 binary monitor protocol: statements of data/vice/vice-binary-monitor-spec.md that an emulator run shows
// (framing, byte order, boolean fields, ID resolution, item sizes, frame-granular command handling, keyboard feed, condition
// text, flag pseudo-registers, joyport, integer resource values, short bodies, CPU history). Each check drives x64sc (and, for
// machine dependence, xplus4 and xcbm2) over the binary monitor with a raw client (../vice.mjs).
// Nothing here uses a device. MON-141 is verdicted only by the CPU-history check on a build without the feature, which
// needs that build in VICE_NO_HISTORY_BINARY (VICE 3.10 configured with --disable-cpuhistory, see the registry note of
// MON-141); without it MON-141 stays "not-checked" in the ledger row and the run records "not run".
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { cpuHistoryChecks, joyportDriven, joyportIdle, KBD_SETTLE_JIFFIES, runUntilJiffies, screenText, stopsAtFrameStart } from "../viceLogic.mjs";
import { Monitor, delay, frame, name, startPlain, startSession, freePort, text, u16, u32 } from "../vice.mjs";

const BIN = (n) => `/usr/local/bin/${n}`;
// One PAL frame: 63 cycles per line x 312 lines at 985248 Hz.
const FRAME_MS = (63 * 312) / 985248 * 1000;
const hex = (b) => Buffer.from(b).toString("hex");
// The CPU loop used by the checkpoint and the CIA steps: lda $C0F0 / jmp $C000 (the jmp is at $C003).
const LOOP = `* = $c000
 lda $c0f0
 jmp $c000
`;
const SEI_LOOP = [0x78, 0x4c, 0x01, 0xc0]; // sei / jmp $c001

export default {
  assertions: ["A:MON-001", "A:MON-004", "A:MON-007", "A:MON-008", "A:MON-011", "A:MON-012", "A:MON-013", "A:MON-015", "A:MON-028", "A:MON-060",
    "A:MON-064", "A:MON-083", "A:MON-084", "A:MON-110", "A:MON-131", "A:MON-134", "A:MON-141"],
  targets: ["vice"],
  description: "VICE 3.10 binary monitor: framing, byte order, booleans, ID resolution, item sizes, frame-granular handling, keyboard feed, conditions, joyport, integer resources, stale-buffer Resource Get, CPU history",
  timeoutMs: 600000,
  async run(ctx) {
    const chk = (ids, key, ok, detail) => ctx.check(key, ok, detail, ids);

    // ---------------------------------------------------------------- session with the CPU running at full speed
    const s = await startSession();
    try {
      await s.waitReady();
      const m = s.m;
      ctx.observe("viceInfoBody", hex((await s.call(0x85)).body));
      const regs = await s.registerList();
      const reg = (n) => regs.items.find((r) => r.name === n).id;

      // MON-001: -binarymonitor enables the monitor server.
      chk("MON-001", "resource BinaryMonitorServer is 1 in an emulator started with -binarymonitor", (await s.resource("BinaryMonitorServer")) === 1, String(await s.resource("BinaryMonitorServer")));
      {
        const port = await freePort();
        const plain = startPlain(["-binarymonitoraddress", `127.0.0.1:${port}`, "-warp"]);
        let refused = 0, connected = 0;
        try {
          await delay(2500);
          for (let i = 0; i < 6 && plain.alive(); i++) {
            const ok = await new Promise((resolve) => { const c = net.connect(port, "127.0.0.1", () => { c.destroy(); resolve(true); }); c.once("error", () => resolve(false)); });
            if (ok) connected++; else refused++;
            await delay(500);
          }
          const alive = plain.alive();
          ctx.observe("noBinarymonitorOption", { refused, connected, alive });
          chk("MON-001", "without -binarymonitor, a running emulator does not accept connections on -binarymonitoraddress", alive && refused === 6 && connected === 0, JSON.stringify({ alive, refused, connected }));
        } finally { await plain.stop(); }
      }

      // MON-004: no terminator; the length field bounds a packet.
      {
        const mark = m.mark();
        m.socket.write(Buffer.concat([frame(0x81, [], { id: 0x1001 }), frame(0x81, [], { id: 0x1002 })]));
        await m.waitFor((f) => f.id === 0x1002, 5000, mark);
        const two = m.frames.slice(mark).filter((f) => f.type === 0x81).map((f) => f.id);
        const mark2 = m.mark();
        const split = frame(0x81, [], { id: 0x1003 });
        m.socket.write(split.subarray(0, 5));
        await delay(200);
        m.socket.write(split.subarray(5));
        await m.waitFor((f) => f.id === 0x1003, 5000, mark2);
        const one = m.frames.slice(mark2).filter((f) => f.type === 0x81).map((f) => f.id);
        // A body made of a complete Ping frame (STX, a newline, a NUL): parsed by length, it is data, not a command.
        const inner = frame(0x81, [], { id: 0x1005 });
        const data = [...inner, 0x0a, 0x00];
        const mark3 = m.mark();
        const set = await m.call(0x02, [0, ...u16(0x4000), ...u16(0x4000 + data.length - 1), 0, ...u16(0), ...data], {});
        await delay(500);
        const stray = m.frames.slice(mark3).filter((f) => f.id === 0x1005).length;
        const back = [...(await s.peek(0x4000, data.length))];
        ctx.observe("framing", { two, one, setErr: set.err, stray, back: hex(back) });
        chk("MON-004", "two frames in one TCP write are answered separately, in order", two.join() === [0x1001, 0x1002].join(), two.join());
        chk("MON-004", "a frame split over two TCP writes is answered once", one.join() === [0x1003].join(), one.join());
        chk("MON-004", "a body that contains STX, a newline and a NUL is taken by its length: stored as data, no command inside it is run", set.err === 0 && stray === 0 && hex(back) === hex(data), JSON.stringify({ err: set.err, stray, back: hex(back) }));
      }

      // MON-007: little-endian integers in commands and in the response header.
      {
        await s.poke(0x1234, [0x11]);
        await s.poke(0x3412, [0x22]);
        const a = (await s.peek(0x1234, 1))[0], b = (await s.peek(0x3412, 1))[0];
        const big = await s.call(0x01, [0, ...u16(0x4000), ...u16(0x4000 + 299), 0, ...u16(0)]);
        const lenBytes = [...big.header.subarray(2, 6)];
        const idCheck = await m.call(0x81, [], { id: 0x01020304 });
        ctx.observe("littleEndian", { a, b, lenBytes: hex(lenBytes), idBytes: hex(idCheck.header.subarray(8, 12)) });
        chk("MON-007", "an address written as u16 little-endian reaches that address ($1234 and $3412 hold their own bytes)", a === 0x11 && b === 0x22, `${a} ${b}`);
        chk("MON-007", "the response header holds the body length (302) and the request ID as little-endian u32", hex(lenBytes) === "2e010000" && hex(idCheck.header.subarray(8, 12)) === "04030201", `${hex(lenBytes)} ${hex(idCheck.header.subarray(8, 12))}`);
      }

      // MON-134 and MON-131 need the resource commands; done here, before the CPU programs.
      {
        const full = await m.call(0x51, name("JAMAction"));
        const mark = m.mark();
        const id = m.send(0x51, [9]);
        await m.waitFor((f) => f.id === id && f.type === 0x51, 3000, mark).catch(() => undefined);
        await delay(300);
        const answers = m.frames.slice(mark).filter((f) => f.id === id).map((f) => ({ type: f.type, err: f.err, body: hex(f.body) }));
        ctx.observe("shortResourceGet", { full: hex(full.body), answers });
        chk("MON-134", "a Resource Get whose body is shorter than the name length gets 0x80, then a second answer for the name left in the buffer by the previous command", answers.length === 2 && answers[0].type === 0 && answers[0].err === 0x80 && answers[1].type === 0x51 && answers[1].err === 0 && answers[1].body === hex(full.body), JSON.stringify(answers));
        // Another previous command gives another name: Resource Get for a name that does not exist leaves that name behind.
        await m.call(0x51, name("Speed"));
        const mark2 = m.mark();
        const id2 = m.send(0x51, [5]);
        await delay(500);
        const answers2 = m.frames.slice(mark2).filter((f) => f.id === id2).map((f) => ({ type: f.type, err: f.err, body: hex(f.body) }));
        ctx.observe("shortResourceGetSpeed", answers2);
        chk("MON-134", "the stale name follows the previous command (Speed)", answers2.length === 2 && answers2[1].type === 0x51 && answers2[1].body === hex((await m.call(0x51, name("Speed"))).body), JSON.stringify(answers2));

        const speed = async (len, bytes) => { const r = await m.call(0x52, [1, ...name("Speed"), len, ...bytes]); return { err: r.err, value: await s.resource("Speed") }; };
        const results = { one: await speed(1, [0xff]), oneHigh: await speed(1, [0x80]), two: await speed(2, [0xff, 0xff]), twoHigh: await speed(2, [0x00, 0x80]), four: await speed(4, [0xff, 0xff, 0xff, 0xff]), fourSmall: await speed(4, [0x10, 0, 0, 0]) };
        await speed(4, [100, 0, 0, 0]);
        ctx.observe("integerResource", results);
        chk("MON-131", "an integer value of 1 byte is zero-extended (0xff is 255, 0x80 is 128)", results.one.value === 255 && results.oneHigh.value === 128 && results.one.err === 0, JSON.stringify([results.one, results.oneHigh]));
        chk("MON-131", "an integer value of 2 bytes is zero-extended (0xffff is 65535, 0x8000 is 32768)", results.two.value === 65535 && results.twoHigh.value === 32768 && results.two.err === 0, JSON.stringify([results.two, results.twoHigh]));
        chk("MON-131", "an integer value of 4 bytes is a signed 32-bit number (0xffffffff is -1)", results.four.value === -1 && results.four.err === 0, JSON.stringify(results.four));
      }

      // MON-064, MON-013: register and bank lists.
      {
        const names = regs.items.map((r) => r.name);
        const info = (await m.call(0x31, [0])).body;
        chk("MON-064", "neither Registers Available nor Registers Get lists a flag pseudo-register (N V B D I Z C)", !names.some((n) => ["N", "V", "B", "D", "I", "Z", "C", "-"].includes(n)) && info.readUInt16LE(0) === names.length, `${names.join(",")} / ${info.readUInt16LE(0)}`);
        const banks = await s.bankList();
        chk("MON-013", "every item of Registers Available and Banks Available carries its own size, and the sizes add up to the body", regs.end === regs.length && banks.end === banks.length && regs.items.every((r) => r.size === 3 + r.name.length) && banks.items.every((b) => b.size === 3 + b.name.length), `${regs.end}/${regs.length} ${banks.end}/${banks.length}`);
        // A larger item size is skipped: Registers Set accepts an item of 4 bytes with an extra byte and applies the register.
        const set = await m.call(0x32, [0, ...u16(2), 4, reg("A"), 0x42, 0x00, 0xee, 3, reg("X"), 0x43, 0x00]);
        const values = await s.regValues();
        ctx.observe("itemSize", { setErr: set.err, a: values[reg("A")], x: values[reg("X")] });
        chk("MON-013", "Registers Set with an item of size 4 (one extra byte) applies it and the next item is read at the right place", set.err === 0 && values[reg("A")] === 0x42 && values[reg("X")] === 0x43, JSON.stringify({ err: set.err, a: values[reg("A")], x: values[reg("X")] }));
        // MON-012: register and bank IDs resolved by name work.
        await m.call(0x32, [0, ...u16(1), 3, reg("Y"), 0x5a, 0]);
        chk("MON-012", "the ID that Registers Available gives for Y sets and reads Y", (await s.regValues())[reg("Y")] === 0x5a, "");
        const bank = (n) => banks.items.find((b) => b.name === n).id;
        await m.call(0x02, [...[0, ...u16(0xa000), ...u16(0xa000), 0, ...u16(bank("ram"))], 0xa5]);
        const ramByte = (await m.call(0x01, [0, ...u16(0xa000), ...u16(0xa000), 0, ...u16(bank("ram"))])).body[2];
        const romByte = (await m.call(0x01, [0, ...u16(0xa000), ...u16(0xa000), 0, ...u16(bank("rom"))])).body[2];
        ctx.observe("banksByName", { ram: ramByte, rom: romByte });
        chk("MON-012", "the bank IDs that Banks Available gives for ram and rom read RAM ($A5 written) and the BASIC ROM at $A000 (the cold-start vector low byte $94)", ramByte === 0xa5 && romByte === 0x94, `${ramByte} ${romByte}`);
      }

      // MON-110: Joyport Set drives only the I/O simulation device (ID 37).
      {
        await s.poke(0xc000, SEI_LOOP);
        await s.setReg(reg("PC"), 0xc000);
        await s.runFor(200);
        await s.poke(0xdc02, [0, 0]); // both CIA 1 ports as inputs: the joystick lines are readable
        const read = async () => ({ dc00: (await s.peek(0xdc00, 1))[0], dc01: (await s.peek(0xdc01, 1))[0] });
        const out = {};
        for (const dev of [0, 1, 37]) {
          await s.setResource("JoyPort1Device", dev);
          await s.setResource("JoyPort2Device", dev);
          await m.call(0xa2, [...u16(0), ...u16(0x01)]);   // control port 1: up
          await m.call(0xa2, [...u16(1), ...u16(0x02)]);   // control port 2: down
          out[dev] = await read();
          await m.call(0xa2, [...u16(0), ...u16(0)]);
          await m.call(0xa2, [...u16(1), ...u16(0)]);
        }
        ctx.observe("joyport", out);
        chk("MON-110", "with joyport device 0 (none) or 1 (joystick) in the port, Joyport Set changes neither $DC00 nor $DC01", joyportIdle(out[0], out[1]), JSON.stringify(out));
        chk("MON-110", "with device ID 37 in both ports, Joyport Set drives the lines of control port 1 ($DC01 bits 0-4) and control port 2 ($DC00 bits 0-4) to the value sent (1 and 2)", joyportDriven(out[37]).port1 === 0x01 && joyportDriven(out[37]).port2 === 0x02, JSON.stringify(out[37]));
        await s.setResource("JoyPort1Device", 9);
        await s.setResource("JoyPort2Device", 1);
      }

      // MON-008, MON-060: checkpoints on the running loop (jmp at $C003).
      {
        const { prg } = await ctx.assemble(LOOP);
        await s.poke(0xc0f0, [0x41]);
        await s.load(prg, 0xc000);
        const info = (b) => ({ cn: b.readUInt32LE(0), stop: b[9], en: b[10], op: b[11], ce: b[21], length: b.length });
        const wait = async (ms) => { const mark = m.mark(); await s.resume(); await delay(ms); return m.frames.slice(mark).some((f) => f.type === 0x62); };
        const stopped = async () => { const mark = m.mark(); await s.resume(); return m.waitFor((f) => f.type === 0x62, 4000, mark).then(() => true, () => false); };
        const created = await m.call(0x12, [...u16(0xc003), ...u16(0xc003), 0x02, 0x80, 0x04, 0x00]);
        const cp = info(created.body);
        ctx.observe("checkpointBooleans", { created: cp });
        chk("MON-008", "a Checkpoint Set with stop byte 0x02 and enabled byte 0x80 is created stopping and enabled", cp.stop === 1 && cp.en === 1, JSON.stringify(cp));
        chk("MON-008", "that checkpoint stops the CPU when the loop reaches $C003", await stopped(), "");
        const results = {};
        for (const [label, enable, expectStop] of [["0x00", 0x00, false], ["0x01", 0x01, true], ["0x00 again", 0x00, false], ["0x02", 0x02, true], ["0x00 third", 0x00, false], ["0xff", 0xff, true]]) {
          await m.call(0x15, [...u32(cp.cn), enable]);
          const now = info((await m.call(0x11, u32(cp.cn))).body);
          const didStop = expectStop ? await stopped() : await wait(400);
          results[label] = { en: now.en, stopped: didStop };
          chk("MON-008", `Checkpoint Toggle with ${label}: enabled byte ${expectStop ? 1 : 0} and the loop ${expectStop ? "stops" : "does not stop"}`, now.en === (expectStop ? 1 : 0) && didStop === expectStop, JSON.stringify(results[label]));
          if (!expectStop) await s.call(0x81); // a ping stops the CPU again
        }
        ctx.observe("toggleResults", results);
        const disabled = info((await m.call(0x12, [...u16(0xc003), ...u16(0xc003), 0x00, 0x00, 0x04, 0x00])).body);
        chk("MON-008", "stop byte 0x00 and enabled byte 0x00 read back as 0 (false)", disabled.stop === 0 && disabled.en === 0, JSON.stringify(disabled));
        await m.call(0x13, u32(disabled.cn));
        await m.call(0x13, u32(cp.cn));

        // MON-060: the condition text has no terminator; the checkpoint reports a condition but not its text.
        const c2 = info((await m.call(0x12, [...u16(0xc003), ...u16(0xc003), 0x01, 0x01, 0x04, 0x00])).body);
        const expr = "A==$42";
        const set = await m.call(0x22, [...u32(c2.cn), expr.length, ...text(expr)]);
        const after = info((await m.call(0x11, u32(c2.cn))).body);
        const list = await m.call(0x14);
        const neverStopped = !(await wait(500));
        await s.call(0x81);
        await s.poke(0xc0f0, [0x42]);
        const stoppedNow = await stopped();
        ctx.observe("condition", { setErr: set.err, before: c2, after, listBody: list.body.length, neverStopped, stoppedNow });
        chk("MON-060", "Condition Set with the text A==$42 and a length that does not include a terminator is accepted and the checkpoint reports a condition", set.err === 0 && c2.ce === 0 && after.ce === 1, JSON.stringify({ err: set.err, before: c2.ce, after: after.ce }));
        chk("MON-060", "the condition is applied (no stop while A is $41, a stop once A is $42)", neverStopped && stoppedNow, JSON.stringify({ neverStopped, stoppedNow }));
        chk("MON-060", "the condition text is not returned: Checkpoint Get answers the same 23 bytes before and after, and Checkpoint List holds only 23-byte infos", c2.length === 23 && after.length === 23, JSON.stringify({ before: c2.length, after: after.length }));
        await m.call(0x13, u32(c2.cn));
      }

      // MON-083, MON-084 (partial free, one frame at a time), MON-028 (first ten characters at once): the CPU sits in a SEI loop so that the KERNAL does not consume the keyboard buffer.
      {
        await s.poke(0xc000, SEI_LOOP);
        await s.setReg(reg("PC"), 0xc000);
        await s.poke(0xc6, [0]);
        await s.runFor(300);
        const kbuf = async () => ({ count: (await s.peek(0xc6, 1))[0], text: Buffer.from(await s.peek(0x277, 10)).toString("latin1") });
        const clear = async () => { await s.poke(0xc6, [0]); };
        // MON-083: a NUL ends the text.
        const r83 = await m.call(0x72, [5, 0x41, 0x42, 0x00, 0x43, 0x44]);
        const k83 = await kbuf();
        await clear();
        await s.runFor(300);
        const k83after = await kbuf();
        ctx.observe("kbdNul", { err: r83.err, k83, k83after });
        chk("MON-083", "a Keyboard Feed of AB NUL CD with length 5 stores only AB (count 2) and CD is never typed", r83.err === 0 && k83.count === 2 && k83.text.startsWith("AB") && k83after.count === 0, JSON.stringify({ k83, k83after }));
        // MON-028: ten characters at once while the CPU is stopped, the rest later.
        const feed = "ABCDEFGHIJKLMNOPQRSTUVWXYabcdefghijklmnopqrstuvwxy0123456789";
        await m.call(0x72, [feed.length, ...text(feed)]);
        const first = await kbuf();
        await s.runFor(300);
        const later = await kbuf();
        await clear();
        await s.runFor(300);
        const next = await kbuf();
        ctx.observe("kbdTen", { first, later, next });
        chk("MON-028", "a 60-character feed while the CPU is stopped puts the first ten characters into $0277 with count $C6 = 10 during the command", first.count === 10 && first.text === feed.slice(0, 10), JSON.stringify(first));
        chk("MON-028", "the buffer is unchanged after the CPU has run (the KERNAL does not consume in the SEI loop)", later.count === 10 && later.text === feed.slice(0, 10), JSON.stringify(later));
        chk("MON-028", "after the count is cleared and the CPU has run, the next ten characters follow", next.count === 10 && next.text === feed.slice(10, 20), JSON.stringify(next));
        // MON-084: not one by one.
        await s.poke(0xc6, [9]);
        await s.runFor(400);
        const nine = await kbuf();
        await clear();
        await s.runFor(300);
        const ten = await kbuf();
        ctx.observe("kbdPartial", { nine, ten });
        chk("MON-084", "with 9 characters still in the KERNAL buffer, no character is moved from the queue (the count stays 9) after several frames", nine.count === 9, JSON.stringify(nine));
        chk("MON-084", "when the KERNAL buffer is empty, the next 10 characters are moved at once", ten.count === 10 && ten.text === feed.slice(20, 30), JSON.stringify(ten));
        await clear();
        await s.runFor(300);
        await clear();
        await s.runFor(300);
      }
      // MON-028: nothing is written before the KERNAL has run its start-up cycles; the text is typed later.
      {
        await m.call(0xcc, [0x01]); // power cycle: the clock restarts
        const feedReset = await m.call(0x72, [3, 0x41, 0x42, 0x43]);
        const count = (await s.peek(0xc6, 1))[0], buf = hex(await s.peek(0x277, 10));
        // The text is typed when the KERNAL has run its start-up cycles (kbdbuf.c:370-400): run to a stated jiffy count, then read the screen once.
        const abc = Buffer.from([1, 2, 3]);
        const settle = await runUntilJiffies({ step: () => s.runFor(200), read: () => s.peek(0xa0, 3) });
        const screen = await s.peek(0x0400, 1000);
        const typedAbc = screen.includes(abc);
        ctx.observe("kbdBeforeInit", { err: feedReset.err, count, buf, jiffies: settle.jiffies, settleTarget: KBD_SETTLE_JIFFIES, rounds: settle.rounds, ...(typedAbc ? {} : { screen: screenText(screen) }) });
        chk("MON-028", `a feed right after a power cycle writes nothing into the KERNAL buffer (count 0, buffer empty) and the text is on the screen once the jiffy clock has reached ${KBD_SETTLE_JIFFIES} (3 s after the KERNAL start)`, feedReset.err === 0 && count === 0 && buf === "00000000000000000000" && settle.reached && typedAbc, JSON.stringify({ count, buf, settle }));
        // Typed only after the CPU runs: the editor runs at READY.; the text is not on the screen while the CPU is stopped.
        await s.call(0x81);
        await m.call(0x72, [3, 0x58, 0x59, 0x5a]);
        const stoppedScreen = await s.peek(0x0400, 1000);
        const stoppedCount = (await s.peek(0xc6, 1))[0];
        const xyz = Buffer.from([0x18, 0x19, 0x1a]);
        let typed = false;
        for (let i = 0; i < 20 && !typed; i++) { await s.runFor(200); typed = (await s.peek(0x0400, 1000)).includes(xyz); }
        chk("MON-028", "text fed while the CPU is stopped is in the KERNAL buffer (count 3) but not on the screen, and is on the screen after the CPU has run", stoppedCount === 3 && !stoppedScreen.includes(xyz) && typed, JSON.stringify({ stoppedCount, typed }));
      }
    } finally { await s.close(); }

    // ---------------------------------------------------------------- MON-084: the queue of 16384 characters, with the KERNAL buffer drained by a program
    {
      const q = await startSession();
      try {
        await q.waitReady();
        const m = q.m;
        const collector = `* = $c100
 sei
loop: jsr $ffe4
 cmp #0
 beq loop
 ldy #0
 sta ($fb),y
 inc $fb
 bne loop
 inc $fc
 jmp loop
`;
        const { prg } = await ctx.assemble(collector);
        await q.load(prg, 0xc100);
        await q.poke(0x4000, new Uint8Array(0x4300)); // clear $4000-$72FF and, below, the area after the data
        await q.poke(0x7300, new Uint8Array(0x0d00));
        await q.poke(0xfb, [0, 0x40]);
        // The program is not started yet: it would drain the buffer while it is filled. A SEI loop holds the CPU.
        await q.poke(0xc000, SEI_LOOP);
        await q.setReg(3, 0xc000);
        await q.runFor(200);
        const chunk = (k, n) => { let t = ""; for (let i = 0; i < n; i++) t += String.fromCharCode(0x41 + ((k * 7 + i) % 26)); return t; };
        // Model of the documented behaviour: the first ten characters of the first feed go to the KERNAL buffer, the rest of a
        // feed into the queue when queue + feed <= 16384, otherwise the feed is dropped.
        let accepted = "", pending = 0, firstFeed = true;
        const errs = [];
        const feedText = async (t) => {
          const r = await m.call(0x72, [t.length, ...text(t)]);
          errs.push(r.err);
          if (firstFeed) { firstFeed = false; accepted += t; pending += t.length - 10; return; }
          if (pending + t.length <= 16384) { pending += t.length; accepted += t; }
        };
        for (let k = 0; k < 64; k++) await feedText(chunk(k, 255));
        const pendingBefore = pending;
        await feedText(chunk(64, 74));          // fills the queue exactly
        const exactFits = pending;
        await feedText(chunk(65, 1));            // one character too many
        await feedText(chunk(66, 255));          // far too many
        ctx.observe("queueFeed", { pendingBefore, exactFits, accepted: accepted.length, errs: [...new Set(errs)] });
        // Run the collector until it has stored everything that was accepted.
        await q.setReg(3, 0xc100);
        const end = Date.now() + 120000;
        const want = accepted.length;
        for (;;) {
          await q.runFor(500);
          const stored = ((await q.peek(0xfc, 1))[0] - 0x40) * 256 + (await q.peek(0xfb, 1))[0];
          if (stored >= want || Date.now() > end) { ctx.observe("collected", { stored }); break; }
        }
        await q.runFor(1500);
        const after = Buffer.from(await q.peek(0x4000, want + 256));
        const textOut = after.subarray(0, want).toString("latin1");
        const extra = after.subarray(want).every((b) => b === 0);
        ctx.observe("queueResult", { want, equal: textOut === accepted, extraZero: extra });
        chk("MON-084", "every Keyboard Feed is answered with success (error 0), also the ones that do not fit the queue", errs.every((e) => e === 0), JSON.stringify([...new Set(errs)]));
        chk("MON-084", "feeds up to a queue of exactly 16384 characters (after ten went to the KERNAL buffer) are accepted: all 16394 characters come out in order (a program in the C64 reads them with GETIN)", want === 16394 && textOut === accepted, `want ${want}`);
        chk("MON-084", "a feed that does not fit (one character, then 255) is dropped: nothing follows the accepted characters", extra, "");
      } finally { await q.close(); }
    }

    // ---------------------------------------------------------------- MON-084: the keyboard buffer feature disabled (a PET with an unknown KERNAL ROM) and enabled
    {
      const zero = path.join(ctx.workDir, "zero-4k.bin");
      fs.writeFileSync(zero, Buffer.alloc(4096));
      const off = await startSession({ binary: BIN("xpet"), extraArgs: ["-kernal", zero], drive: false });
      const on = await startSession({ binary: BIN("xpet"), drive: false });
      try {
        await delay(2500);
        await on.runFor(500);
        const rOff = await off.call(0x72, [2, 0x41, 0x42]);
        const rOn = await on.call(0x72, [2, 0x41, 0x42]);
        const offBuf = hex(await off.peek(0x26f, 10)), offCount = (await off.peek(0x9e, 1))[0];
        const onBuf = hex(await on.peek(0x26f, 2)), onCount = (await on.peek(0x9e, 1))[0];
        ctx.observe("petKbd", { rOff: rOff.err, rOn: rOn.err, offBuf, offCount, onBuf, onCount });
        chk("MON-084", "on a PET whose KERNAL ROM VICE does not know (keyboard buffer feature off), Keyboard Feed answers success and writes nothing; on a PET with a known ROM the same feed fills the buffer (AB, count 2)", rOff.err === 0 && rOff.type === 0x72 && offCount === 0 && rOn.err === 0 && onBuf === "4142" && onCount === 2, JSON.stringify({ offBuf, offCount, onBuf, onCount }));
      } finally { await off.close(); await on.close(); }
    }

    // ---------------------------------------------------------------- MON-011 and MON-012 on other machines
    {
      const tables = {};
      for (const [label, bin] of [["x64sc", "x64sc"], ["xplus4", "xplus4"], ["xcbm2", "xcbm2"]]) {
        const t = await startSession({ binary: BIN(bin), drive: false });
        try {
          const rl = await t.registerList(), bl = await t.bankList();
          const pc = rl.items.find((r) => r.name === "PC").id;
          const set = await t.setReg(rl.items.find((r) => r.name === "A").id, 0x5c);
          const a = (await t.regValues())[rl.items.find((r) => r.name === "A").id];
          const io = bl.items.find((b) => b.name === "io")?.id;
          const def = bl.items.find((b) => b.name === "default")?.id;
          tables[label] = { pc, io, default: def, banks: bl.items.length, aOk: set.err === 0 && a === 0x5c };
        } finally { await t.close(); }
      }
      ctx.observe("machines", tables);
      chk("MON-011", "bank IDs differ between machines: the io bank is 3 on x64sc and 6 on xplus4, the default bank is 0 on x64sc and 17 on xcbm2", tables.x64sc.io === 3 && tables.xplus4.io === 6 && tables.x64sc.default === 0 && tables.xcbm2.default === 17, JSON.stringify(tables));
      chk("MON-012", "on each of the three machines the ID that Registers Available gives for A sets and reads A", Object.values(tables).every((t) => t.aOk), JSON.stringify(tables));
    }

    // ---------------------------------------------------------------- MON-015: frame-granular command handling, real-time speed
    {
      const r = await startSession({ warp: false, extraArgs: ["-pal"] });
      try {
        await r.waitReady(60000);
        const rl = await r.registerList();
        const lin = rl.items.find((x) => x.name === "LIN").id, cyc = rl.items.find((x) => x.name === "CYC").id;
        const stops = [], waits = [];
        for (let i = 0; i < 60; i++) {
          await r.resume();
          await delay(37 + ((i * 13) % 23));
          const t = performance.now();
          await r.call(0x81);
          waits.push(performance.now() - t);
          const v = await r.regValues();
          stops.push({ line: v[lin], cycle: v[cyc] });
        }
        const lines = [...new Set(stops.map((x) => x.line))];
        const maxCycle = Math.max(...stops.map((x) => x.cycle));
        waits.sort((a, b) => a - b);
        ctx.observe("commandStops", { lines, maxCycle, waitMs: { min: waits[0], median: waits[30], max: waits[59] }, frameMs: FRAME_MS });
        // The commands arrive at arbitrary points of a frame (the pauses differ and are not a multiple of the frame time). A
        // monitor that looked at its socket after every instruction would stop the CPU at any of the 312 raster lines; one that
        // looks once per frame stops it at the same place of every frame.
        chk("MON-015", "60 commands sent while the machine runs at 1x at different times all stop the CPU on the same raster line (line 0, within the first 8 cycles: the longest 6510 instruction is 7 cycles, so the stop is the end of the instruction that was running at the frame boundary)", stopsAtFrameStart(stops), JSON.stringify({ lines, maxCycle }));
      } finally { await r.close(); }
    }

    // ---------------------------------------------------------------- MON-141: CPU history in this build, and in a build without the feature
    {
      const h = await startSession();
      let withHistory;
      try {
        const r = await h.call(0x86, [0, ...u32(1)]);
        withHistory = { type: r.type, err: r.err };
        ctx.observe("cpuHistoryBuild", { ...withHistory, length: r.body.length });
      } finally { await h.close(); }
      let noHistory = null;
      const noHistoryBinary = process.env.VICE_NO_HISTORY_BINARY;
      if (noHistoryBinary && fs.existsSync(noHistoryBinary)) {
        const n = await startSession({ binary: noHistoryBinary, headless: true });
        try {
          const first = await n.call(0x86, [0, ...u32(1)]);
          const second = await n.call(0x86, [0, ...u32(0)]);
          const shortBody = await n.call(0x86, [0, 0, 0, 0]);
          const ping = await n.call(0x81);
          noHistory = { first: first.err, second: second.err, shortBody: shortBody.err, ping: ping.err };
          ctx.observe("cpuHistoryNoFeature", { binary: path.basename(noHistoryBinary), sha256: createHash("sha256").update(fs.readFileSync(noHistoryBinary)).digest("hex"), ...noHistory });
        } finally { await n.close(); }
      } else ctx.observe("cpuHistoryNoFeature", "VICE_NO_HISTORY_BINARY not set: not run, MON-141 not checked");
      for (const c of cpuHistoryChecks({ withHistory, noHistory })) ctx.check(c.key, c.ok, c.detail, c.ids);
    }
  },
};
