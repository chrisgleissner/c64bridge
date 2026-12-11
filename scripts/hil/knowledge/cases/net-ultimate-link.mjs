// A call between two Ultimates (data/ultimate/networking.md "Recipe: modem link between programs"): the device of the run
// listens through the modem emulation (ACIA at $DE00, port 3000); the other bench device (U64 and C64U) dials it with
// ATDT<ip>:3000, and a UCI TCP socket of the other device connects to the same port. Both devices run the terminal program
// of net-modem-commands.mjs. The configuration of the other device is changed through this case and written back, and its
// snapshot is compared before and after.
import { HOSTS, assemble, ultimateBackend } from "../device.mjs";
import { BASIC_STUB } from "../device.mjs";
import { ascii, parseSlot, uciProgram } from "../uci-asm.mjs";
import { termProgram, rxText } from "./net-modem-commands.mjs";

/** Differences between two configuration snapshots as "category/item: before -> after". */
export function snapshotDiff(before, after) {
  const out = [];
  for (const cat of new Set([...Object.keys(before), ...Object.keys(after)])) {
    for (const item of new Set([...Object.keys(before[cat] ?? {}), ...Object.keys(after[cat] ?? {})])) {
      const a = JSON.stringify(before[cat]?.[item]), b = JSON.stringify(after[cat]?.[item]);
      if (a !== b) out.push(`${cat}/${item}: ${a} -> ${b}`);
    }
  }
  return out;
}

export default {
  assertions: ["A:NET-140", "A:NET-101"],
  targets: ["u64", "c64u"],
  description: "ACIA modem call between the U64 and the C64U: the device of the run listens, the other dials with ATDT or a UCI TCP socket",
  timeoutMs: 300000,
  async run(ctx) {
    const other = ctx.target === "u64" ? "c64u" : "u64";
    const peer = await ultimateBackend(other);
    const peerChanged = [];
    const peerSet = async (cat, item, value) => { peerChanged.push({ cat, item, value: await peer.configGet(cat, item) }); await peer.configPut(cat, item, value); };
    const peerBefore = await peer.snapshot();
    const term = (dev, run) => ({
      async start(opts) {
        await dev.writemem(0xc123, [0]); // a flag left by the previous program would let the case send before the new program cleared its buffers
        await run(termProgram(opts));
        const end = Date.now() + 30000;
        await ctx.sleep(2500);
        while (Date.now() < end && (await dev.readmem(0xc123, 1))[0] !== 0xa5) await ctx.sleep(500);
        this.ready = (await dev.readmem(0xc123, 1))[0] === 0xa5;
      },
      async send(text) {
        await dev.writemem(0xc500, [...Buffer.from(text, "latin1")]);
        await dev.writemem(0xc120, [text.length]);
        for (let i = 0; i < 100 && (await dev.readmem(0xc120, 1))[0] !== 0; i++) await ctx.sleep(100);
      },
      async rx() { const n = (await dev.readmem(0xc121, 1))[0]; return n ? rxText(await dev.readmem(0xc200, n)) : ""; },
      clear: () => dev.writemem(0xc121, [0]),
    });
    const L = term(ctx, (src) => ctx.runPrg(src));
    const D = term(peer, async (src) => peer.runPrg((await assemble(src)).prg));
    const until = async (pred, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await pred()) return true; await ctx.sleep(200); } return false; };
    let restored = false;
    try {
      ctx.observe("mappingBefore", { [ctx.target]: await ctx.configGet("Modem Settings", "ACIA (6551) Mapping"), [other]: await peer.configGet("Modem Settings", "ACIA (6551) Mapping") });
      await ctx.configSet("Modem Settings", "ACIA (6551) Mapping", "DE00/IRQ");
      await peerSet("Modem Settings", "ACIA (6551) Mapping", "DE00/IRQ");
      await ctx.sleep(3000);
      await L.start({});
      await D.start({});
      // The other device dials the listener.
      await D.send(`ATDT${HOSTS[ctx.target]}:3000\r`);
      const rang = await until(async () => /RING/.test(await L.rx()), 8000);
      await L.send("ATA\r");
      const lConnected = await until(async () => /CONNECT 38400/.test(await L.rx()), 5000);
      const dConnected = await until(async () => /CONNECT/.test(await D.rx()), 5000);
      const state = async (dev) => Buffer.from(await dev.readmem(0xc110, 24)).toString("hex");
      const programState = { listener: await state(ctx), dialer: await state(peer) };
      const beforeClear = { listener: await L.rx(), dialer: await D.rx() };
      await L.clear(); await D.clear();
      await D.send("ping");
      const gotPing = await until(async () => (await L.rx()).endsWith("ping"), 4000);
      await L.send("pong");
      const gotPong = await until(async () => (await D.rx()).endsWith("pong"), 4000);
      ctx.observe("dial", { programState, beforeClear, listenerReady: L.ready, dialerReady: D.ready, rang, lConnected, dConnected, gotPing, gotPong, listenerRx: await L.rx(), dialerRx: await D.rx() });
      ctx.check(`the ${other} dials ATDT<ip>:3000: the ${ctx.target} receives RING and, after ATA, CONNECT 38400, the dialer receives CONNECT, and text crosses in both directions`, rang && lConnected && dConnected && gotPing && gotPong, JSON.stringify({ rang, lConnected, dConnected, gotPing, gotPong }), ["NET-140", "NET-101"]);
      // Hang up from the dialer: +++ after the guard time, then ATH.
      await ctx.sleep(1300);
      await D.send("+++");
      await ctx.sleep(1800);
      await D.send("ATH\r");
      const noCarrier = await until(async () => /NO CARRIER/.test(await L.rx()), 5000);
      ctx.check("after +++ and ATH at the dialer the listener receives NO CARRIER", noCarrier, JSON.stringify(await L.rx()), ["NET-140", "NET-101"]);
      // A UCI TCP socket of the other device connects to the modem port.
      await L.start({});
      const open = [3, 7, 3000 & 255, 3000 >> 8, ...ascii(HOSTS[ctx.target]), 0];
      await peer.runPrg((await assemble(uciProgram([{ bytes: open, after: " lda $c010\n sta cmd1+2\n sta cmd2+2" }, { bytes: [3, 0x11, 0, ...ascii("uci-socket")], after: " ldx #50\nuw: ldy #0\nuv: dey\n bne uv\n dex\n bne uw" }, { bytes: [3, 9, 0] }], { stub: BASIC_STUB }))).prg);
      const ringed = await until(async () => /RING/.test(await L.rx()), 8000);
      await L.send("ATA\r");
      const connected = await until(async () => /CONNECT/.test(await L.rx()), 5000);
      const sent = await until(async () => /uci-socket/.test(await L.rx()), 6000);
      const slots = await peer.readmem(0xc000, 128 * 3);
      const open0 = parseSlot(slots.subarray(0, 128)).status;
      ctx.observe("uciSocket", { ringed, connected, sent, openStatus: open0, listenerRx: await L.rx() });
      ctx.check(`a UCI TCP socket of the ${other} connected to the modem port of the ${ctx.target} gives RING, ATA gives CONNECT, and the written text arrives in the C64 receive buffer`, open0 === "00,OK" && ringed && connected && sent, JSON.stringify({ open0, ringed, connected, sent }), ["NET-140", "NET-101"]);
    } finally {
      for (const c of peerChanged.reverse()) await peer.configPut(c.cat, c.item, c.value).catch(() => {});
      await peer.reset().catch(() => {});
      restored = true;
    }
    const after = await peer.snapshot();
    const diff = snapshotDiff(peerBefore, after);
    ctx.observe("peerSnapshotDiff", diff);
    ctx.check(`the configuration of the ${other} is back to its snapshot (diff empty)`, restored && diff.length === 0, diff.join("; "));
  },
};
