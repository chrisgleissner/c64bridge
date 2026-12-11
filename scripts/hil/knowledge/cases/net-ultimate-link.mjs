// A call between two Ultimates (data/ultimate/networking.md "Recipe: modem link between programs"): the device of the run
// listens through the modem emulation (ACIA at $DE00, port 3000); the other bench device (U64 and U2+L) dials it with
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

/**
 * Write the changed items of a device back (last change first), each once more after a failure. Returns the items that
 * could not be restored, as "category/item: reason", so a failed restore is reported and not swallowed.
 */
export async function restoreItems(device, changed) {
  const failed = [];
  for (const c of [...changed].reverse()) {
    let error = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try { await device.configPut(c.cat, c.item, c.value); error = null; break; } catch (e) { error = e; }
    }
    if (error) failed.push(`${c.cat}/${c.item}: ${error?.message ?? error}`);
  }
  return failed;
}

/** Reject when `request()` does not finish within `ms`: a health probe must not wait for a device that stopped answering. */
export async function answersWithin(request, ms = 5000) {
  let timer;
  try {
    await Promise.race([request(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms); })]);
    return true;
  } catch { return false; } finally { clearTimeout(timer); }
}

export default {
  assertions: ["A:NET-140", "A:NET-101"],
  // The C64U is not a target: as listener it stopped answering twice (2026-12-11 18:44 and 21:34 UTC, during the hang-up) and
  // needed a power cycle each time. The U2+L listens and the U64 dials (the U2+L as a peer of another target gets HTTP 500 on run_prg: the runner does not prepare the C64U slot for it).
  targets: ["u2"],
  description: "ACIA modem call between the U64 and the U2+L: the U2+L listens, the U64 dials with ATDT or a UCI TCP socket",
  timeoutMs: 300000,
  async run(ctx) {
    const other = "u64"; // the U2+L listens (the U2+L is only usable as the target: the runner prepares the C64U slot for it)
    const peer = await ultimateBackend(other);
    const peerChanged = [];
    const peerSet = async (cat, item, value) => { peerChanged.push({ cat, item, value: await peer.configGet(cat, item) }); await peer.configPut(cat, item, value); };
    const peerBefore = await peer.snapshot();
    const term = (dev, run, name) => ({
      async start(opts) {
        await dev.writemem(0xc123, [0]); // a flag left by the previous program would let the case send before the new program cleared its buffers
        try { await run(termProgram(opts)); } catch (e) { throw new Error(`starting the terminal program on the ${name}: ${e?.message ?? e}`); }
        const end = Date.now() + 30000;
        await ctx.sleep(2500);
        while (Date.now() < end && (await dev.readmem(0xc123, 1))[0] !== 0xa5) await ctx.sleep(500);
        this.ready = (await dev.readmem(0xc123, 1))[0] === 0xa5;
        // The modem of firmware without PR #1190 keeps an A or a partial command pending: a lone CR clears it before the first AT command.
        await this.send("\r");
        await ctx.sleep(500);
        await dev.writemem(0xc121, [0]);
      },
      async send(text) {
        await dev.writemem(0xc500, [...Buffer.from(text, "latin1")]);
        await dev.writemem(0xc120, [text.length]);
        for (let i = 0; i < 100 && (await dev.readmem(0xc120, 1))[0] !== 0; i++) await ctx.sleep(100);
      },
      async rx() { const n = (await dev.readmem(0xc121, 1))[0]; return n ? rxText(await dev.readmem(0xc200, n)) : ""; },
      clear: () => dev.writemem(0xc121, [0]),
    });
    const L = term(ctx, (src) => ctx.runPrg(src), ctx.target);
    const D = term(peer, async (src) => peer.runPrg((await assemble(src)).prg), other);
    const until = async (pred, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await pred()) return true; await ctx.sleep(200); } return false; };
    const healthy = async (phase) => {
      const ok = (await answersWithin(() => ctx.rest("GET", "/v1/info"))) && (await answersWithin(() => peer.rest("GET", "/v1/info")));
      ctx.check(`both devices answer /v1/info within 5 s before the phase: ${phase}`, ok, "a device did not answer; the case stops here");
      if (!ok) throw new Error(`a device stopped answering before: ${phase}`);
    };
    let hungUp = false, stopped = null;
    const restoreFailures = [];
    try {
      const modemItems = Object.keys(peerBefore["Modem Settings"] ?? {});
      const own = {};
      for (const item of modemItems) own[item] = await ctx.configGet("Modem Settings", item);
      ctx.observe("modemSettingsBefore", { [ctx.target]: own, [other]: Object.fromEntries(modemItems.map((i) => [i, peerBefore["Modem Settings"][i]?.current ?? peerBefore["Modem Settings"][i]])) });
      ctx.observe("mappingBefore", { [ctx.target]: await ctx.configGet("Modem Settings", "ACIA (6551) Mapping"), [other]: await peer.configGet("Modem Settings", "ACIA (6551) Mapping") });
      await ctx.configSet("Modem Settings", "ACIA (6551) Mapping", "DE00/IRQ");
      await peerSet("Modem Settings", "ACIA (6551) Mapping", "DE00/IRQ");
      await ctx.sleep(3000);
      await healthy("terminal programs");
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
      if (!(rang && lConnected && dConnected && gotPing && gotPong)) throw new Error("the first call failed; the case stops here and hangs up");
      // Hang up from the dialer: +++ after the guard time, then ATH.
      await ctx.sleep(1300);
      await D.send("+++");
      await ctx.sleep(1800);
      await D.send("ATH\r");
      const noCarrier = await until(async () => /NO CARRIER/.test(await L.rx()), 5000);
      ctx.check("after +++ and ATH at the dialer the listener receives NO CARRIER", noCarrier, JSON.stringify(await L.rx()), ["NET-140", "NET-101"]);
      hungUp = true;
      // A UCI TCP socket of the other device connects to the modem port.
      await healthy("UCI socket call");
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
    } catch (e) {
      stopped = e;
    } finally {
      if (!hungUp) {
        // The case stopped inside a call: hang up from the dialer so that no connection is open while the configuration changes.
        try { await ctx.sleep(1300); await D.send("+++"); await ctx.sleep(1800); await D.send("ATH\r"); await ctx.sleep(1000); } catch { /* the device may be gone */ }
      }
      restoreFailures.push(...await restoreItems(peer, peerChanged));
      await peer.reset().catch((e) => restoreFailures.push(`reset: ${e?.message ?? e}`));
    }
    ctx.observe("stopped", stopped ? String(stopped.message ?? stopped) : null);
    ctx.check(`the ${other} configuration items this case changed were written back`, restoreFailures.length === 0, restoreFailures.join("; "));
    let diff = ["snapshot unavailable"];
    try { diff = snapshotDiff(peerBefore, await peer.snapshot()); } catch (e) { diff = [`snapshot failed: ${e?.message ?? e}`]; }
    ctx.observe("peerSnapshotDiff", diff);
    ctx.check(`the configuration of the ${other} is back to its snapshot (diff empty)`, diff.length === 0, diff.join("; "));
    if (stopped) throw stopped;
  },
};
