// ACIA modem (SwiftLink at $DE00) timing and behaviour on the U64 with the host as peer: answering a connection,
// dialling out, one-byte round trips, bulk echo, the interrupt line with the DE00/IRQ mapping, and back-to-back commands.
import net from "node:net";
import { execFileSync } from "node:child_process";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { FRAMES_50 } from "../uci-asm.mjs";
import { median, withinPercent } from "./net-uci-sockets.mjs";

const CONNECTED = 0xfe; // byte the answering program sends once connected (the welcome text is unlikely to contain it)
const hex = (n) => `$${n.toString(16)}`;
const ACIA_INIT = ` lda #0\n sta $de01\n lda #$0b\n sta $de02\n lda #$1f\n sta $de03\n`;
const TX = `tx: pha\ntxw: lda $de01\n and #$10\n beq txw\n pla\n sta $de00\n rts\n`;
const TIMER_START = ` lda #0\n sta $dd0e\n sta $dd0f\n lda #$ff\n sta $dd04\n sta $dd05\n sta $dd06\n sta $dd07\n lda #$51\n sta $dd0f\n lda #$11\n sta $dd0e\n`;
// Stop the timer and store TA lo/hi, TB lo/hi at (ptr),y .. y+3 style absolute address `at`.
const TIMER_STOP = (at) => ` lda #0\n sta $dd0e\n lda $dd04\n sta ${hex(at)}\n lda $dd05\n sta ${hex(at + 1)}\n lda $dd06\n sta ${hex(at + 2)}\n lda $dd07\n sta ${hex(at + 3)}\n`;
const wait = (tag, frames) => FRAMES_50.replace("#50", `#${frames}`).replaceAll("fw1", `${tag}a`).replaceAll("fw2", `${tag}b`);

/** Cycles from the four timer bytes TA lo, TA hi, TB lo, TB hi that TIMER_STOP stores (latch $FFFF, B counts A underflows). */
export function timerCycles(b) {
  const ta = b[0] | (b[1] << 8), tb = b[2] | (b[3] << 8);
  return (65535 - tb) * 65536 + (65535 - ta);
}

/**
 * Program that answers a call: waits for RING (the last letter G), sends ATA, waits for the CONNECT line, sends
 * CONNECTED and then echoes every byte. With `irq` the program runs with interrupts enabled and counts them at
 * $C110/$C111 (the KERNAL vector at $0314), so the host can read the interrupt rate before and after the connection.
 */
export function answerProgram({ irq = false } = {}) {
  return `${BASIC_STUB}
state = $c100
prev = $c101
start: sei
${wait("an", 50)}
${ACIA_INIT}
 lda #0
 sta state
 sta prev
 sta $c102
 sta $c110
 sta $c111
 sta $c103
 sta $c104
${irq ? " lda #<irqh\n sta $0314\n lda #>irqh\n sta $0315\n cli\n" : ""}
main: lda $de01
 and #$08
 beq main
 lda $de00
 ldy $c103
 sta $c300,y
 inc $c103
 ldx state
 beq st0
 cpx #1
 beq st1
 cpx #2
 beq st2
 jsr tx
 jmp main
st0: cmp #$47
 bne main
 jsr ans
 lda #1
 sta state
 jmp main
st1: cmp #$47
 bne s1x
 jsr ans
 jmp main
s1x: ldx prev
 cpx #$43
 bne s1n
 cmp #$54
 bne s1n
 lda #2
 sta state
 jmp main
s1n: sta prev
 jmp main
st2: cmp #$0d
 bne main
 lda #3
 sta state
 sta $c102
 lda #$${CONNECTED.toString(16)}
 jsr tx
 jmp main
ata: .byte $41, $54, $41, $0d
ans: inc $c104
 ldx #0
sl: lda ata,x
 jsr txd
 inx
 cpx #4
 bne sl
 rts
irqh: inc $c110
 bne irq1
 inc $c111
irq1: jmp $ea31
; transmit while discarding what the modem echoes back
txd: sta $c126
txdw: lda $de01
 tay
 and #$08
 beq txdn
 lda $de00
txdn: tya
 and #$10
 beq txdw
 lda $c126
 sta $de00
 rts
${TX}`;
}

/**
 * Program that dials `ip:port`, records the time from the last command character to the CONNECT text (CIA 2, to
 * $C130), the received text ($C200, count at $C121) and, unless `backToBack`, 100 one-byte round trips ($C400, four
 * timer bytes each; $FFFFFFFF = no echo within about 1 s; lost count at $C122). `backToBack` writes the command
 * characters without waiting for the transmit register. Writes $A5 to $C123 when done.
 */
export function dialProgram(ip, port, { backToBack = false, drain = true } = {}) {
  const cmd = [...Buffer.from(`ATDT${ip}:${port}\r`, "latin1")];
  return `${BASIC_STUB}
prev = $c101
idx = $c121
lost = $c122
start: sei
${wait("dl", 50)}
${ACIA_INIT}
 lda #0
 sta prev
 sta idx
 sta lost
 sta $c123
 sta $c127
${drain ? `resend: ldx #0
cl: stx $c125
${backToBack ? "" : wait("cp", 1)}
cw: lda $de01
 tay
 and #$08
 beq cn
 lda $de00
 ldx idx
 sta $c200,x
 inc idx
cn: tya
 and #$10
 beq cw
 ldx $c125
 lda dial,x
 sta $de00
 ldx $c125
 inx
 cpx #${cmd.length}
 bne cl
` : `resend: ldx #0
cl: lda dial,x
 jsr tx
 inx
 cpx #${cmd.length}
 bne cl
`}
${TIMER_START}
rx: lda $de01
 and #$08
 bne rxg
 lda $dd07
 cmp #$f0
 bcs rx
 inc $c127
 lda $c127
 cmp #5
 bcs rxgiveup
 jmp resend
rxgiveup: jmp fin
rxg: lda $de00
 ldy idx
 sta $c200,y
 inc idx
 ldx prev
 cpx #$43
 bne rn
 cmp #$54
 bne rn
 lda #1
 sta $c124
${TIMER_STOP(0xc130)}
 jmp gotconnect
rn: sta prev
 jmp rx
gotconnect:
 ; the rest of the CONNECT line, then the round trips
 ldx #0
gc: lda $de01
 and #$08
 bne gcr
 inx
 bne gc
 jmp gcd
gcr: lda $de00
 ldy idx
 sta $c200,y
 inc idx
 ldx #0
 jmp gc
gcd:
${backToBack ? "" : `
 ldy #0
 sty $fb
 lda #$c4
 sta $fc
pp: ${wait("pw", 3)}
${TIMER_START}
 lda #$78
 jsr tx
ppw: lda $de01
 and #$08
 bne ppg
 lda $dd07
 cmp #$f0
 bcs ppw
 inc lost
 lda #$ff
 ldy #0
 sta ($fb),y
 iny
 sta ($fb),y
 iny
 sta ($fb),y
 iny
 sta ($fb),y
 jmp ppn
ppg: lda $de00
 lda #0
 sta $dd0e
 ldy #0
 lda $dd04
 sta ($fb),y
 iny
 lda $dd05
 sta ($fb),y
 iny
 lda $dd06
 sta ($fb),y
 iny
 lda $dd07
 sta ($fb),y
ppn: clc
 lda $fb
 adc #4
 sta $fb
 bcc pp2
 inc $fc
pp2: lda $fc
 cmp #$c5
 bcc ppj
 lda $fb
 cmp #$90
 bcc ppj
 jmp ppe
ppj: jmp pp
ppe:
`}
 lda #$a5
 sta $c123
fin: jmp fin
dial: .byte ${cmd.map((b) => `$${b.toString(16)}`).join(", ")}
${TX}`;
}

/**
 * A call is answered at the first RING (within 20 percent of `first` ms: the 2026-12-10 runs took 28 to 33 ms by default
 * and 19 to 23 ms tuned, a spread of about 10 percent) or, when the first ATA is ignored, at the next RING 2.5 to 3.6 s
 * after the connect (3,025 to 3,027 ms measured).
 */
export function answerWindowOk(times, first) {
  return times.every((t) => withinPercent(t, first, 20) || (t > 2500 && t < 3600));
}

/**
 * Bulk echo of 8 KiB: every transfer intact and under `limitSeconds`. The times are heavy-tailed because the 20 ms loop
 * moves a few dozen bytes per turn: 30 transfers took 2.3 to 7.7 s by default and 2.3 to 4.2 s tuned. The limits are 1.5
 * times the largest of those (12 s, 6.5 s), so none of the 30 transfers would have failed.
 */
export function bulkOk(runs, limitSeconds) {
  return runs.length > 0 && runs.every((b) => b.intact && b.seconds < limitSeconds);
}

/** Decode the ping-pong table of the dial program: four timer bytes per round trip, all $FF for no echo; times in ms. */
export function decodePings(table, hz) {
  const pings = [];
  for (let i = 0; i + 4 <= table.length; i += 4) {
    const b = table.slice(i, i + 4);
    pings.push(b.every((x) => x === 255) ? null : timerCycles(b) / hz * 1000);
  }
  return pings;
}

/**
 * Ping-pong of one dialled connection: 100 round trips, none lost, at least 95 under 30 ms (a single 126 ms and a
 * single 189 ms outlier occurred in over 1,000 round trips, so one slow echo in 100 does not fail the check).
 */
export function pingRunOk(pings, lost) {
  const ok = pings.filter((x) => x !== null);
  return pings.length === 100 && lost === 0 && ok.length === 100 && ok.filter((x) => x < 30).length >= 95;
}

/**
 * Medians of all round trips of the runs of one setting lie in [lo, hi] ms. The phase of the firmware's 20 ms (or 10 ms)
 * loop against the program's frame wait moves the run medians: 5.5 to 14.1 ms by default and 5.0 to 8.1 ms tuned in
 * eight runs; the pooled bounds are about 1.15 times those ends (default 5 to 16, tuned 4.3 to 9.3).
 */
export function pooledMedianIn(runs, lo, hi) {
  const m = median(runs.flat().filter((x) => x !== null));
  return m >= lo && m <= hi;
}

/** Characters of the echo before the CONNECT text (the text begins with the echo, then CR, then CONNECT). */
export function echoLength(text) {
  return text.indexOf("CONNECT") - 1;
}

/** Length of the first command line of `text`, including its CR. */
export function commandLength(text) {
  return text.indexOf("\r") + 1;
}

function localAddress(host) {
  const m = / src (\d+\.\d+\.\d+\.\d+)/.exec(execFileSync("ip", ["route", "get", host], { encoding: "utf8" }));
  if (!m) throw new Error("no LAN source address");
  return m[1];
}

export default {
  assertions: ["A:NET-014", "A:NET-015", "A:NET-090", "A:NET-091", "A:NET-098"],
  targets: ["u64"],
  description: "ACIA modem with the host as peer: answer and dial timing, round trips, bulk echo, interrupt line, back-to-back commands",
  timeoutMs: 540000,
  async run(ctx) {
    const hostIp = localAddress(HOSTS.u64);
    const info = async () => (await ctx.rest("GET", "/v1/info", { timeoutMs: 5000 })).status === 200;
    ctx.check("device answers before the case", await info(), "no /v1/info");
    await ctx.configSet("Modem Settings", "ACIA (6551) Mapping", "DE00/IRQ");
    await ctx.sleep(3000);
    const set = async (tuned) => {
      await ctx.configSet("Modem Settings", "Loop Delay", tuned ? 1 : 2);
      await ctx.configSet("Modem Settings", "Set Socket Opt TCP_NODELAY", tuned ? "Enabled" : "Disabled");
      await ctx.sleep(3000);
    };
    // Restart the modem layer: a hung-up call from an earlier program left the next program's dial unanswered.
    const restartModem = async () => {
      await ctx.configSet("Modem Settings", "ACIA (6551) Mapping", "Off");
      await ctx.sleep(1500);
      await ctx.configSet("Modem Settings", "ACIA (6551) Mapping", "DE00/IRQ");
      await ctx.sleep(3000);
    };
    const mem = async (a, n) => [...(await ctx.readmem(a, n))];
    const sockets = new Set();
    const hr = () => Number(process.hrtime.bigint()) / 1e6;
    /** A connected socket to the modem listener with a byte queue. */
    const connect = (port, host) => new Promise((resolve, reject) => {
      const t0 = hr();
      const socket = net.createConnection({ host, port });
      socket.setNoDelay(true);
      sockets.add(socket);
      const q = { socket, bytes: [], waiters: [], t0, tConnected: null };
      socket.on("data", (d) => { q.bytes.push(...d); for (const w of q.waiters.splice(0)) w(); });
      socket.on("error", (e) => reject(e));
      socket.on("close", () => { sockets.delete(socket); for (const w of q.waiters.splice(0)) w(); });
      socket.once("connect", () => { q.tConnected = hr(); resolve(q); });
    });
    /** Wait until `pred(bytes)` holds; returns the time in ms or throws after timeoutMs. */
    const until = (q, pred, timeoutMs) => new Promise((resolve, reject) => {
      const end = hr() + timeoutMs;
      const check = () => {
        if (pred(q.bytes)) return resolve(hr());
        if (hr() > end) return reject(new Error(`timeout; got ${Buffer.from(q.bytes).toString("latin1").slice(-80)}`));
        q.waiters.push(check);
        setTimeout(check, 50);
      };
      check();
    });
    const results = {};
    try {
      for (const tuned of [false, true]) {
        await set(tuned);
        const name = tuned ? "tuned" : "default";
        const answered = [], rings = [], roundTrips = [], bulk = [];
        for (let k = 0; k < 5; k++) {
          ctx.check("device answers before the trial", await info(), "no /v1/info");
          await ctx.runPrg(answerProgram());
          await ctx.sleep(2500);
          const q = await connect(3000, HOSTS.u64);
          let tDone;
          try { tDone = await until(q, (b) => b.includes(CONNECTED), 15000); } catch (e) {
            ctx.observe("answerDebug", { state: await mem(0xc100, 4), rx: Buffer.from(await mem(0xc300, 64)).toString("latin1"), status: await mem(0xde01, 1), err: String(e) });
            throw e;
          }
          answered.push(tDone - q.t0);
          rings.push((await mem(0xc104, 1))[0]);
          if (k < 3) {
            const base = q.bytes.indexOf(CONNECTED) + 1;
            for (let i = 0; i < 50; i++) {
              const t = hr();
              q.socket.write(Buffer.from([0x30 + (i % 10)]));
              await until(q, (b) => b.length >= base + i + 1, 3000);
              roundTrips.push(hr() - t);
            }
            const payload = Buffer.alloc(8192);
            for (let i = 0; i < payload.length; i++) payload[i] = (i * 7 + 3) & 255;
            const have = q.bytes.length;
            const t = hr();
            q.socket.write(payload);
            const tEnd = await until(q, (b) => b.length >= have + payload.length, 30000);
            const got = Buffer.from(q.bytes.slice(have, have + payload.length));
            bulk.push({ seconds: (tEnd - t) / 1000, intact: got.equals(payload) });
          }
          q.socket.destroy();
          await ctx.sleep(4000);
        }
        results[name] = { answered, roundTrips, bulk };
        ctx.observe(`answer-${name}`, { rings, answeredMs: answered, rtMedian: median(roundTrips), rtMin: Math.min(...roundTrips), rtMax: Math.max(...roundTrips), bulk });
      }
    } finally { for (const s of sockets) s.destroy(); }
    ctx.check("device answers after the answer trials", await info(), "no /v1/info");
    // Round trips: the medians of 100 echoes were 19.99 to 20.00 ms by default and 9.94 to 10.00 ms tuned in six runs,
    // so 15 percent (about 30 times the spread) leaves room for a busier LAN. The answer window and the 8 KiB limits are
    // in answerWindowOk and bulkOk.
    for (const [name, rt, first, limit] of [["default", 20, 30, 12], ["tuned", 10, 21, 6.5]]) {
      const r = results[name];
      const ok = answerWindowOk(r.answered, first) && withinPercent(median(r.roundTrips), rt, 15) && bulkOk(r.bulk, limit);
      const detail = JSON.stringify({ answered: r.answered, rt: median(r.roundTrips), bulk: r.bulk });
      ctx.check(`${name} settings: the call is answered at the first or the next RING, the one-byte round trip is about ${rt} ms, 8 KiB come back intact in under ${limit} s`, ok, detail, ["NET-014", "NET-090"]);
    }

    // Dialling out.
    const dialResults = {};
    for (const [name, tuned, backToBack, runs] of [["default", false, false, 5], ["tuned", true, false, 3], ["b2b", false, true, 1], ["nodrain", false, false, 1]]) {
      await set(tuned);
      await restartModem();
      dialResults[name] = [];
      for (let k = 0; k < runs; k++) {
        ctx.check("device answers before the trial", await info(), "no /v1/info");
        const server = net.createServer((sock) => { sockets.add(sock); sock.setNoDelay(true); sock.on("error", () => {}); sock.on("close", () => sockets.delete(sock)); sock.on("data", (d) => sock.write(d)); });
        await new Promise((resolve) => server.listen(0, hostIp, resolve));
        try {
          await ctx.runPrg(dialProgram(hostIp, server.address().port, { backToBack, drain: name !== "nodrain" }));
          let finished = true;
          try { await ctx.waitByte(0xc123, (b) => b === 0xa5, { firstDelayMs: 2500, timeoutMs: backToBack ? 15000 : 60000, intervalMs: 500 }); } catch (e) { ctx.observe(`dialDebug-${name}`, { idx: await mem(0xc121, 1), text: Buffer.from(await mem(0xc200, 40)).toString("latin1"), c125: await mem(0xc125, 1), c123: await mem(0xc123, 1) }); if (!backToBack) throw e; finished = false; }
          const cycles = timerCycles(await mem(0xc130, 4));
          const n = (await mem(0xc121, 1))[0];
          const text = Buffer.from(await mem(0xc200, n)).toString("latin1");
          const lost = (await mem(0xc122, 1))[0];
          const table = await mem(0xc400, 400);
          // The back-to-back run has no ping-pong: its table is the previous run's, so it is not decoded.
          const pings = backToBack ? [] : decodePings(table, 985248);
          dialResults[name].push({ retries: (await mem(0xc127, 1))[0], finished, connectMs: cycles / 985248 * 1000, text, lost, pings });
        } finally { for (const s of sockets) s.destroy(); server.close(); }
      }
      ctx.observe(`dial-${name}`, dialResults[name].map((r) => {
        const ok = r.pings.filter((x) => x !== null);
        return { redials: r.retries, connectMs: r.connectMs, text: r.text, lost: r.lost, median: ok.length ? median(ok) : null, min: ok.length ? Math.min(...ok) : null, max: ok.length ? Math.max(...ok) : null };
      }));
    }
    ctx.check("device answers after the dial trials", await info(), "no /v1/info");
    const allDial = ["default", "tuned"].flatMap((n) => dialResults[n]);
    // CONNECT came 5.1 to 6.0 ms after the last command character in 8 runs (medians of the runs 5.3 to 5.5 ms); 15 percent around 5.5 ms.
    ctx.check("CONNECT arrives about 5.5 ms after the dial command", allDial.every((r) => r.finished) && withinPercent(median(allDial.map((r) => r.connectMs)), 5.5, 15), JSON.stringify(allDial.map((r) => r.connectMs)), "NET-015");
    const runsOf = (name) => dialResults[name].filter((r) => r.finished);
    ctx.check("C64-timed ping-pong over a dialled connection: 0 of 100 lost, at least 95 of 100 under 30 ms, pooled median 5 to 16 ms by default and 4.3 to 9.3 ms tuned",
      allDial.every((r) => pingRunOk(r.pings, r.lost)) && pooledMedianIn(runsOf("default").map((r) => r.pings), 5, 16) && pooledMedianIn(runsOf("tuned").map((r) => r.pings), 4.3, 9.3),
      JSON.stringify({ lost: allDial.map((r) => r.lost), default: runsOf("default").map((r) => median(r.pings)), tuned: runsOf("tuned").map((r) => median(r.pings)) }), "NET-091");
    // Echo of the command: complete when the program reads while it sends (one character per frame, or as fast as the
    // transmit register allows); only the last characters (2 to 5 in the runs; limit 8) when it does not read while sending.
    const [paced, fast, deaf] = [dialResults.default[0], dialResults.b2b[0], dialResults.nodrain[0]];
    ctx.check("the command echo is complete for a program that reads while it sends and at most 8 characters for one that does not; CONNECT follows in every case",
      [paced, fast, deaf].every((r) => r.text.includes("CONNECT")) && echoLength(paced.text) === commandLength(paced.text) && echoLength(fast.text) === commandLength(fast.text) && echoLength(deaf.text) <= 8, JSON.stringify({ paced: paced.text, fast: fast.text, deaf: deaf.text }), "NET-098");

    // Interrupt rate with the DE00/IRQ mapping and interrupts enabled.
    await set(false);
    await restartModem();
    await ctx.runPrg(answerProgram({ irq: true }));
    await ctx.sleep(2500);
    ctx.observe("irqStart", await mem(0xc100, 4));
    const count = async () => { const b = await mem(0xc110, 2); return b[0] | (b[1] << 8); };
    const rate = async (ms) => { const t0 = hr(), c0 = await count(); await ctx.sleep(ms); const c1 = await count(); return ((c1 - c0 + 65536) & 65535) / ((hr() - t0) / 1000); };
    const before = await rate(1500);
    const q = await connect(3000, HOSTS.u64);
    try {
      // NET-095 is not verified: the interrupt rate is only recorded. In 2 of 3 trials it stayed at the KERNAL's 60 per second;
      // in one the C64 took interrupts continuously (60,977 counted) and lost most of the modem text.
      let answeredCall = true;
      try { await until(q, (b) => b.includes(CONNECTED), 15000); } catch (e) {
        answeredCall = false;
        ctx.observe("irqDebug", { state: await mem(0xc100, 4), rx: Buffer.from(await mem(0xc300, 64)).toString("latin1"), count: await count() });
      }
      if (answeredCall) {
        await ctx.sleep(500);
        const after = await rate(1000);
        ctx.observe("irq", { before, after });
      }
    } finally { q.socket.destroy(); }
    ctx.check("device answers after the interrupt trial", await info(), "no /v1/info");
  },
};
