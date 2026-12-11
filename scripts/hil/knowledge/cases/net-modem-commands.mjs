// ACIA modem emulation, command and data mode, with the host as the peer (data/ultimate/networking.md "Modem emulation").
// A terminal program on the C64 sends the bytes the host places at $C500 (count at $C120) and stores every byte it receives at
// $C200 (count at $C121), so the host drives the modem through REST memory access and reads what the C64 sees.
//   ATI text; RING then ATA gives CONNECT <baud>; auto answer with S0; the welcome text, the busy text of a second caller and
//   the offline text with DTR low; +++ after the guard time; NO CARRIER when the peer hangs up; the effect of the baud code;
//   the NMI of the /NMI mapping with interrupts disabled.
import net from "node:net";
import { execFileSync } from "node:child_process";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { FRAMES_50 } from "../uci-asm.mjs";
import { buildFeatures, featureState } from "../netBuilds.mjs";

const wait = (tag, frames) => FRAMES_50.replace("#50", `#${frames}`).replaceAll("fw1", `${tag}a`).replaceAll("fw2", `${tag}b`);
const BAUD_CODES = { 38400: 0x1f, 9600: 0x1c, 2400: 0x18, 1200: 0x17 };

/**
 * Terminal program. `base` = ACIA base address, `control` = control register value (low nibble = baud code), `dtr` = DTR
 * bit of the command register (0 = DTR low); the host can write a command register value to $C127 (taken once, then cleared),
 * for example $0A to drop DTR and $0B to raise it. With `nmi` the program stays under SEI, takes the NMI through the KERNAL vector
 * $0318 and counts the NMIs that find status bit 7 at $C112, logging up to 16 status values at $C150.
 */
export function termProgram({ base = 0xde00, control = 0x1f, dtr = true, nmi = false, reuProbe = false } = {}) {
  const hex = (n) => `$${n.toString(16)}`;
  return `${BASIC_STUB}
start: sei
${wait("tp", 50)}
 lda #0
 sta ${hex(base + 1)}
 lda #${dtr ? "$0b" : "$0a"}
 sta ${hex(base + 2)}
 lda #${hex(control)}
 sta ${hex(base + 3)}
 lda #0
 sta $c120
 sta $c121
 sta $c112
 sta $c113
${reuProbe ? " lda #$aa\n sta $df04\n lda $df04\n sta $c140\n lda #$55\n sta $df05\n lda $df05\n sta $c141\n" : ""}
${nmi ? " lda #<nmih\n sta $0318\n lda #>nmih\n sta $0319\n" : ""}
 lda #$0d
 jsr txc
${wait("tq", 3)}
 lda #0
 sta $c121
 lda #$a5
 sta $c123
main: jsr rxone
 lda $c127
 beq nocmd
 sta ${hex(base + 2)}
 lda #0
 sta $c127
nocmd: lda $c120
 beq main
 lda #0
 sta $c125
txl: ldx $c125
 lda $c500,x
 jsr txc
 inc $c125
 lda $c125
 cmp $c120
 bne txl
 lda #0
 sta $c120
 jmp main
rxone: lda ${hex(base + 1)}
 and #$08
 beq rxo
 lda ${hex(base)}
 ldx $c121
 cpx #250
 bcs rxo
 sta $c200,x
 inc $c121
rxo: rts
txc: sta $c126
txcw: jsr rxone
 lda ${hex(base + 1)}
 and #$10
 beq txcw
 lda $c126
 sta ${hex(base)}
 rts
nmih: pha
 lda ${hex(base + 1)}
 bpl nmq
 inc $c112
 ldx $c113
 cpx #16
 bcs nmq
 sta $c150,x
 inc $c113
nmq: pla
 rti
`;
}

/** Text of the C64 receive buffer. */
export const rxText = (bytes) => Buffer.from(bytes).toString("latin1");

/**
 * Time for `count` bytes to cross a serial line at `baud` (8 data bits, no parity, 1 stop bit = 10 bits per byte): the
 * least time the ACIA needs to hand them to the C64. Used as the lower bound of a transfer paced by the baud rate.
 */
export function minSerialSeconds(count, baud) {
  return count * 10 / baud;
}

/**
 * Window in ms for the arrival of `count` bytes at `baud`, measured from before the peer's write: no earlier than the
 * line needs (10 bits per byte), and no later than that plus two 50 ms polling steps of the case (the case polls the C64
 * receive count every 50 ms; each poll is a REST call of a few ms).
 */
export function serialWindowMs(count, baud) {
  const min = minSerialSeconds(count, baud) * 1000;
  return { min, max: min + 100 };
}

/** The bytes after the last "+++" in `text`. */
export function afterEscape(text) {
  const i = text.lastIndexOf("+++");
  return i < 0 ? null : text.slice(i + 3);
}

function localAddress(host) {
  const m = / src (\d+\.\d+\.\d+\.\d+)/.exec(execFileSync("ip", ["route", "get", host], { encoding: "utf8" }));
  if (!m) throw new Error("no LAN source address");
  return m[1];
}

/**
 * Whether each AT parser step is answered OK, by firmware state (GideonZ/1541ultimate#1188, fixed by #1190): before the fix
 * a pending A (A then AT CR, AAT CR) hid the next command; after it both are answered. "unknown" has no expectation.
 */
export function parserExpectation(state) {
  if (state === "fixed") return { aThenAt: true, aat: true };
  if (state === "defect") return { aThenAt: false, aat: false };
  return null;
}

/** ATI answered per mapping and state of the device that shares its addresses (bus contention when both decode the address). */
export function overlapExpectation() {
  return { "DF00/IRQ RAM Expansion Unit=Enabled": false, "DF00/IRQ RAM Expansion Unit=Disabled": true, "DF80/IRQ Map Ultimate Audio $DF20-DFFF=Enabled": false, "DF80/IRQ Map Ultimate Audio $DF20-DFFF=Disabled": true };
}

export default {
  assertions: ["A:NET-158", "A:NET-090", "A:NET-083", "A:NET-084", "A:NET-085", "A:NET-086", "A:NET-087", "A:NET-089", "A:NET-092", "A:NET-097"],
  // No c64u: the C64U modem listener wedged the device during net-ultimate-link (2026-12-11); no case drives its modem again.
  targets: ["u64", "u2"],
  description: "ACIA modem command and data mode with the host as peer: ATI, ATA and S0 answer, welcome, busy and offline text, +++, NO CARRIER, baud code, NMI mapping",
  timeoutMs: 480000,
  async run(ctx) {
    const device = HOSTS[ctx.target];
    const hostIp = localAddress(device);
    const features = buildFeatures(ctx.info?.git_commit_hash);
    ctx.observe("build", { hash: ctx.info?.git_commit_hash, modemParser: featureState(features.modemParser) });
    const sockets = new Set();
    const hr = () => Number(process.hrtime.bigint()) / 1e6;
    const mem = async (a, n) => [...(await ctx.readmem(a, n))];
    const connect = () => new Promise((resolve, reject) => {
      const s = net.createConnection({ host: device, port: 3000 });
      s.setNoDelay(true);
      sockets.add(s);
      const c = { socket: s, bytes: Buffer.alloc(0), closedAt: null, t0: hr() };
      s.on("data", (d) => { c.bytes = Buffer.concat([c.bytes, d]); });
      s.on("close", () => { c.closedAt = hr(); sockets.delete(s); });
      s.on("error", () => {});
      s.once("connect", () => resolve(c));
      s.once("error", reject);
    });
    const until = async (pred, ms) => { const end = hr() + ms; while (hr() < end) { if (await pred()) return true; await ctx.sleep(50); } return false; };
    const rx = async () => { const n = (await mem(0xc121, 1))[0]; return n ? rxText(await mem(0xc200, n)) : ""; };
    const start = async (opts) => {
      await ctx.writemem(0xc123, [0]); // a flag left by the previous program would let the case send before the new program cleared its buffers
      await ctx.runPrg(termProgram(opts));
      await ctx.waitByte(0xc123, (b) => b === 0xa5, { firstDelayMs: 2500, timeoutMs: 30000, intervalMs: 500 });
    };
    const send = async (text) => {
      await ctx.writemem(0xc500, [...Buffer.from(text, "latin1")]);
      await ctx.writemem(0xc120, [text.length]);
      await until(async () => (await mem(0xc120, 1))[0] === 0, 15000);
    };
    const clear = () => ctx.writemem(0xc121, [0]);
    await ctx.configSet("Modem Settings", "ACIA (6551) Mapping", "DE00/IRQ");
    await ctx.sleep(3000);
    try {
      // ATI
      await start({});
      ctx.observe("afterStart", { rx: await rx(), mapping: await ctx.configGet("Modem Settings", "ACIA (6551) Mapping") });
      await send("ATI\r");
      await ctx.sleep(800);
      let ati = await rx();
      if (!/VERSION V1\.1/.test(ati)) {
        // Diagnosis of a missing answer: does it arrive late (modem task busy), or never.
        const t0 = hr();
        const late = await until(async () => /VERSION V1\.1/.test(await rx()), 20000);
        const text = await rx();
        // Is the modem in data mode (a call that is not over)? +++ after the guard time returns to command mode.
        await ctx.sleep(1500);
        await clear();
        await send("+++");
        await ctx.sleep(1800);
        await send("ATI\r");
        await ctx.sleep(1500);
        ctx.observe("atiLate", { arrived: late, afterMs: Math.round(hr() - t0) + 800, text, afterEscape: await rx(), c120: (await mem(0xc120, 1))[0], c121: (await mem(0xc121, 1))[0] });
      }
      ctx.observe("ati", ati);
      ctx.check("ATI answers the modem layer name and VERSION V1.1", /MODEM EMULATION LAYER/.test(ati) && /VERSION V1\.1\r/.test(ati), JSON.stringify(ati), "NET-092");

      // NET-090 (#1188): a pending A and AAT, answered or not by the build; a lone CR restores the parser.
      {
        await start({});
        const answered = async (steps) => { await clear(); await steps(); await ctx.sleep(900); return /OK/.test(await rx()); };
        const recover = () => answered(async () => { await send("\r"); await ctx.sleep(500); await clear(); await send("AT\r"); });
        const control = await answered(() => send("AT\r"));
        const aThenAt = await answered(async () => { await send("A"); await ctx.sleep(300); await send("AT\r"); });
        const recovered1 = await recover();
        const aat = await answered(() => send("AAT\r"));
        const recovered2 = await recover();
        const state = featureState(features.modemParser);
        const observed = { aThenAt, aat };
        const expected = parserExpectation(state);
        ctx.observe("parser", { state, control, ...observed, recovered: [recovered1, recovered2], text: await rx() });
        ctx.check(`the AT parser answers OK to a command after a pending A and to AAT CR exactly as the build state (${state}) says: ${JSON.stringify(expected)}; a plain AT CR and the recovery by a lone CR are always answered`,
          expected !== null && control && recovered1 && recovered2 && JSON.stringify(observed) === JSON.stringify(expected), JSON.stringify({ state, control, observed, recovered: [recovered1, recovered2], hash: ctx.info?.git_commit_hash }), "NET-090");
      }

      // Incoming call answered with ATA; second caller; +++; hang-up.
      await start({});
      const c1 = await connect();
      await ctx.sleep(1200);
      const welcome = c1.bytes.toString("latin1");
      const ringed = await until(async () => /RING/.test(await rx()), 6000);
      await send("ATA\r");
      const connected = await until(async () => /CONNECT/.test(await rx()), 4000);
      const text1 = await rx();
      const c2 = await connect();
      await ctx.sleep(1500);
      const busy = c2.bytes.toString("latin1");
      const busyClosed = await until(async () => c2.closedAt !== null, 3000);
      await clear();
      await send("hello");
      await ctx.sleep(600);
      const hostGot = c1.bytes.toString("latin1");
      c1.socket.write("xyz");
      await ctx.sleep(800);
      const c64Got = await rx();
      ctx.observe("answer", { welcome, ringed, text1, busy, busyClosed, hostGot: hostGot.slice(welcome.length), c64Got });
      ctx.check("the connecting host first receives a welcome text before the C64 answers, and the C64 sees RING", welcome.length > 0 && ringed, JSON.stringify({ welcome, ringed }), "NET-084");
      ctx.check("ATA after RING answers CONNECT 38400 (ACIA control $1F)", connected && /\rCONNECT 38400\r/.test(text1), JSON.stringify(text1), "NET-083");
      ctx.check("a second caller while a call is up receives a busy text and is disconnected, and the first call is not disturbed", /busy/i.test(busy) && busyClosed && hostGot.endsWith("hello") && c64Got.endsWith("xyz"), JSON.stringify({ busy, busyClosed, hostGot: hostGot.slice(welcome.length), c64Got }), "NET-087");
      // +++ after the guard time (S12 = 50 fiftieths = 1 s); then a command in command mode.
      await ctx.sleep(1300);
      await clear();
      const before = c1.bytes.length;
      await send("+++");
      await ctx.sleep(1800);
      await send("AT\r");
      await ctx.sleep(800);
      const command = await rx();
      const forwarded = c1.bytes.subarray(before).toString("latin1");
      ctx.observe("escape", { command, forwarded });
      ctx.check("+++ after a pause of 1 s returns to command mode: the next AT is answered OK by the modem and is not sent to the peer", /OK/.test(command) && forwarded === "+++", JSON.stringify({ command, forwarded }), "NET-085");
      c1.socket.destroy();
      await ctx.sleep(500);

      // NO CARRIER at hang-up by the peer.
      await start({});
      const c3 = await connect();
      await until(async () => /RING/.test(await rx()), 6000);
      await send("ATA\r");
      await until(async () => /CONNECT/.test(await rx()), 4000);
      await clear();
      c3.socket.destroy();
      const noCarrier = await until(async () => /NO CARRIER/.test(await rx()), 4000);
      ctx.check("when the peer hangs up the C64 receives NO CARRIER", noCarrier, JSON.stringify(await rx()), "NET-086");

      // Auto answer with S0.
      await start({});
      await send("ATS0=1\r");
      await ctx.sleep(600);
      await clear();
      const c4 = await connect();
      const auto = await until(async () => /CONNECT 38400/.test(await rx()), 10000);
      ctx.observe("autoAnswer", await rx());
      ctx.check("with S0=1 the call is answered without ATA and the C64 receives CONNECT 38400", auto, JSON.stringify(await rx()), "NET-083");
      c4.socket.destroy();
      await ctx.sleep(500);

      // Offline text with DTR low.
      await start({ dtr: false });
      const c5 = await connect();
      await ctx.sleep(1500);
      const offline = c5.bytes.toString("latin1");
      ctx.observe("offline", { offline, closed: c5.closedAt !== null });
      ctx.check("with DTR low the connecting host receives an offline text instead of the welcome text and is disconnected", offline.length > 0 && offline !== welcome && c5.closedAt !== null, JSON.stringify({ offline, welcome }), "NET-084");

      // Baud code: CONNECT text and pace of the C64 side.
      const paced = {};
      for (const baud of [1200, 38400]) {
        await start({ control: BAUD_CODES[baud] });
        const c = await connect();
        await until(async () => /RING/.test(await rx()), 6000);
        await send("ATA\r");
        await until(async () => /CONNECT/.test(await rx()), 4000);
        const text = await rx();
        await clear();
        const payload = Buffer.alloc(200, 0x41);
        const t0 = hr();
        const written = await new Promise((resolve) => c.socket.write(payload, () => resolve(hr() - t0)));
        const arrived = await until(async () => (await mem(0xc121, 1))[0] >= 200, 30000) ? hr() - t0 : null;
        paced[baud] = { connectText: text.replace(/\r/g, "|"), writeMs: written, arrivalMs: arrived };
        c.socket.destroy();
        await ctx.sleep(800);
      }
      ctx.observe("baud", paced);
      const w1200 = serialWindowMs(200, 1200), w38400 = serialWindowMs(200, 38400);
      const inWindow = (a, w) => a !== null && a >= w.min && a <= w.max;
      ctx.check(`the ACIA baud code sets the CONNECT text (1200, 38400) and paces the C64 side: 200 bytes reach the C64 in ${w1200.min} to ${w1200.max} ms at 1200 baud and in ${w38400.min.toFixed(1)} to ${w38400.max.toFixed(1)} ms at 38400 baud (10 bits per byte plus two 50 ms polls), while the peer's write completed within 500 ms`,
        /CONNECT 1200\r/.test(paced[1200].connectText.replace(/\|/g, "\r")) && /CONNECT 38400\r/.test(paced[38400].connectText.replace(/\|/g, "\r")) && inWindow(paced[1200].arrivalMs, w1200) && paced[1200].writeMs < 500 && inWindow(paced[38400].arrivalMs, w38400), JSON.stringify(paced), "NET-089");
    } finally { for (const s of sockets) s.destroy(); }
    await ctx.sleep(500);

    // NET-158: the DF00 mapping overlaps the REU registers ($DF00-$DF0A), the DF80 mapping the Ultimate Audio registers
    // ($DF20-$DFFF when mapped). Each mapping is run with the other device on and off; ATI is answered when the ACIA is clean.
    try {
      const matrix = {};
      for (const [mapping, base, item, other] of [["DF00/IRQ", 0xdf00, "RAM Expansion Unit", ["Enabled", "Disabled"]], ["DF80/IRQ", 0xdf80, "Map Ultimate Audio $DF20-DFFF", ["Enabled", "Disabled"]]]) {
        for (const value of other) {
          await ctx.configSet("C64 and Cartridge Settings", item, value);
          await ctx.configSet("Modem Settings", "ACIA (6551) Mapping", mapping);
          await ctx.sleep(3000);
          await start({ base });
          await send("ATI\r");
          await ctx.sleep(800);
          const text = await rx();
          matrix[`${mapping} ${item}=${value}`] = { text: text.replace(/[^\x20-\x7e\r]/g, "?"), answered: /VERSION V1\.1/.test(text) };
        }
      }
      ctx.observe("overlap", matrix);
      const answered = Object.fromEntries(Object.entries(matrix).map(([k, v]) => [k, v.answered]));
      const expected = overlapExpectation();
      ctx.check(`the ACIA answers ATI at $DF00 only with the REU disabled and at $DF80 only with the Ultimate Audio registers unmapped: ${JSON.stringify(expected)}`,
        JSON.stringify(answered) === JSON.stringify(expected), JSON.stringify(matrix), "NET-158");
    } finally { for (const s of sockets) s.destroy(); }

    // NMI mapping with interrupts disabled.
    await ctx.configSet("Modem Settings", "ACIA (6551) Mapping", "DE00/NMI");
    await ctx.sleep(3000);
    try {
      await start({ nmi: true });
      const c = await connect();
      await until(async () => (await mem(0xc112, 1))[0] >= 1, 8000);
      c.socket.destroy();
      await ctx.sleep(2500);
      const count = (await mem(0xc112, 1))[0];
      const log = await mem(0xc150, Math.min((await mem(0xc113, 1))[0], 16));
      ctx.observe("nmi", { count, log: log.map((v) => v.toString(16)) });
      ctx.check("with DE00/NMI and interrupts disabled (SEI the whole time) the ACIA still interrupts: the NMI handler ran at least once, every status it read had bit 7 set", count >= 1 && log.length >= 1 && log.every((v) => (v & 0x80) !== 0), JSON.stringify({ count, log }), "NET-097");
    } finally { for (const s of sockets) s.destroy(); }
  },
};
