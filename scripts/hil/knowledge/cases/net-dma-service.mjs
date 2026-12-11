// Ultimate DMA Service on TCP port 64 (data/ultimate/networking.md "Port 64"; audit ultimate-b P-NET-1..5):
//   NET-042 FF0E identify reply layout; NET-035 FF05 delay (length 200 = 1.0 s at 200 Hz) before a following FF06;
//   NET-062/NET-067/NET-068 whether an idle connection (3 s, no data) is closed; NET-060/NET-065 whether a second client
//   is served while a first one stays connected and idle; NET-033 FF03 with 12 bytes overruns the 10-byte keyboard buffer.
// NET-064/NET-065 (an idle client is kept open) hold only for builds that contain 1541ultimate commit bb4d0eddc
// (2026-11-06, "Never run a partial socket DMA payload"); the case decides that from the git_commit_hash of /v1/info
// (builds.mjs). Bench U64 ea0ec5432 (master of 2026-11-09) does not contain it and closes an idle client like 3.15a.
// Writes only $C000-$C00F and the keyboard buffer at the BASIC prompt; the runner resets the machine afterwards.
import net from "node:net";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { buildContains } from "../builds.mjs";
import { restClient } from "../device.mjs";

/** The keep-alive commit, and the builds decided in the 1541ultimate clone on 2026-12-04 (fallback without a clone). */
const KEEPALIVE = "bb4d0eddc";
const KNOWN = { ea0ec5432: false, bc1e47f85: true };

const frame = (cmd, payload = [], lengthOverride) => {
  const len = lengthOverride ?? payload.length;
  return Buffer.from([cmd & 255, cmd >> 8, len & 255, len >> 8, ...payload]);
};

/** TCP client that records data and close events with timestamps relative to `t0`. */
function client(host, t0) {
  const s = net.connect({ host, port: 64 });
  const ev = { data: Buffer.alloc(0), closedAt: null, error: null, connectedAt: null };
  s.on("connect", () => { ev.connectedAt = Date.now() - t0; });
  s.on("data", (d) => { ev.data = Buffer.concat([ev.data, d]); });
  s.on("close", () => { ev.closedAt = Date.now() - t0; });
  s.on("error", (e) => { ev.error = `${e.code ?? e.message} at ${Date.now() - t0} ms`; });
  const ready = new Promise((res, rej) => { s.once("connect", res); s.once("error", rej); setTimeout(() => rej(new Error("connect timeout")), 3000).unref(); });
  return { s, ev, ready, send: (b) => new Promise((res) => s.write(b, () => res())), end: () => s.destroy() };
}

/** Factory default of the item "Ultimate DMA Service" by device: Enabled on the U64 (3.15a) and the U2+L, Disabled on the C64U (1.2.1). */
/** Verdict of the service item check: default of the target, both values, port 64 open when Enabled and refused when Disabled. */
export function dmaServiceOk(target, { item, pwItem, open, disabled, blockedWrite, enabled }) {
  return item?.default === DMA_DEFAULT[target] && Boolean(item.values?.includes("Disabled")) && Boolean(item.values?.includes("Enabled"))
    && open === "connected" && disabled !== "connected" && blockedWrite === 0 && enabled === "connected" && pwItem?.default === "";
}

/** Verdict of the password check: a first frame other than FF1F closes and writes nothing, FF1F answers 01 and the next frame acts, the password is cleared. */
export function dmaPasswordOk({ cleared, plainStatus, aClosed, aWrote, reply, bWrote }) {
  return cleared === true && plainStatus === 200 && aClosed === true && aWrote === 0 && reply === "01" && bWrote === 0x78;
}

export const DMA_DEFAULT = { u64: "Enabled", c64u: "Disabled", u2: "Enabled" };

export default {
  // NET-062 (3.15a closes an idle connection after about 1 s) is not listed: no bench device runs the 3.15a release.
  assertions: ["A:NET-001", "A:NET-033", "A:NET-035", "A:NET-042", "A:NET-060", "A:NET-061", "A:NET-065", "A:NET-067", "A:NET-068", "A:NET-072", "A:NET-073", "A:ULT-094"],
  targets: ["u64", "c64u", "u2"],
  description: "Port 64 DMA service: FF0E reply, FF05 delay, idle connection close, second client while one idles, FF03 with 12 bytes",
  timeoutMs: 150000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    const svc = await ctx.configGet("Network Settings", "Ultimate DMA Service");
    const pw = await ctx.configGet("Network Settings", "Network Password");
    ctx.observe("service", { ultimateDmaService: svc, passwordSet: Boolean(pw) });
    if (svc !== "Enabled" || pw) { ctx.check("preconditions", false, "DMA service disabled or password set; not changed by this case"); return; }
    // The C64U firmware source is not public, so its build is not compared with the keep-alive commit.
    const keepAlive = ctx.target === "c64u" ? { contains: null, how: "the C64U firmware source is not public" } : buildContains(ctx.info?.git_commit_hash, KEEPALIVE, { known: KNOWN });
    ctx.observe("keepAliveBuild", keepAlive);
    await ctx.reset();
    await ctx.sleep(2500);
    const peek = async (a) => (await ctx.readmem(a, 1))[0];
    // The write becomes visible between the start of the last read that missed it and the end of the first read
    // that saw it. The device can sample memory anywhere within a REST request, including one delayed by a reconnect.
    const pollValue = async (a, v, maxMs, startedAt = Date.now()) => {
      let lastMissStartedAtMs = 0;
      while (Date.now() - startedAt < maxMs) {
        const readStartedAtMs = Date.now() - startedAt;
        const seen = (await peek(a)) === v;
        const msFromSendToVisible = Date.now() - startedAt;
        if (seen) return { msFromSendToVisible, lastMissStartedAtMs, resolutionMs: msFromSendToVisible - lastMissStartedAtMs };
        lastMissStartedAtMs = readStartedAtMs;
        await ctx.sleep(20);
      }
      return { msFromSendToVisible: null, lastMissStartedAtMs, resolutionMs: null };
    };
    const waitValue = async (a, v, maxMs) => (await pollValue(a, v, maxMs)).msFromSendToVisible;
    await ctx.writemem(0xc000, new Array(16).fill(0));
    let firstWriteVisible = false, ff03Reached = false;

    // NET-042
    {
      const t0 = Date.now();
      const c = client(host, t0); await c.ready;
      await c.send(frame(0xff0e));
      const end = Date.now() + 2000;
      while (Date.now() < end && (c.ev.data.length < 1 || c.ev.data.length < 1 + c.ev.data[0])) await ctx.sleep(20);
      const d = c.ev.data;
      ctx.observe("ff0e", { bytes: d.length, firstByte: d[0], text: d.subarray(1).toString("latin1"), hex: d.subarray(0, 8).toString("hex") });
      ctx.check("FF0E reply = length byte + text (NET-042)", d.length >= 2 && d[0] === d.length - 1, `${d.length} bytes, first ${d[0]}`);
      c.end();
    }
    await ctx.sleep(300);

    // NET-035: FF05 then FF06 in one write, with length 0 (control), length 200 with no payload, or length 200
    // followed by the 200 payload bytes the firmware reads before waiting.
    {
      const maxResolutionMs = 200, minDelayMs = 800, maxDelayMs = 1600;
      const variants = [["len0", [], 0, 0xc004, 0x50], ["len200-nopayload", [], 200, 0xc000, 0x5a], ["len200-200filler", new Array(200).fill(0xee), 200, 0xc005, 0x55]];
      const res = {};
      for (const [name, payload, len, addr, val] of variants) {
        // A time whose resolution is above 200 ms (a delayed REST read, see waitValue) is measured again, at most 3 times.
        for (let attempt = 1; attempt <= 3; attempt++) {
          if (attempt > 1) await ctx.writemem(addr, [0]);
          const t0 = Date.now();
          const c = client(host, t0); await c.ready;
          try {
            const bytes = Buffer.concat([frame(0xff05, payload, len), frame(0xff06, [addr & 255, addr >> 8, val])]);
            const sentAt = Date.now();
            await c.send(bytes);
            const interval = await pollValue(addr, val, 4000, sentAt);
            res[name] = { ...interval, deviceClosedAtMs: c.ev.closedAt, ...(attempt > 1 ? { attempt } : {}) };
          } finally { c.end(); }
          await ctx.sleep(300);
          if (res[name].resolutionMs === null || res[name].resolutionMs <= maxResolutionMs) break;
        }
      }
      firstWriteVisible = res["len0"].msFromSendToVisible !== null;
      const measurement = res["len200-200filler"];
      const { msFromSendToVisible: end, lastMissStartedAtMs: start, resolutionMs } = measurement;
      if (resolutionMs > maxResolutionMs) {
        measurement.inconclusive = `${resolutionMs} ms resolution exceeds ${maxResolutionMs} ms`;
      } else if (end === null ? start < maxDelayMs : (start <= minDelayMs && end > minDelayMs || start < maxDelayMs && end >= maxDelayMs)) {
        measurement.inconclusive = `visibility interval ${start} to ${end ?? "unknown"} ms overlaps a delay limit`;
      }
      ctx.observe("ff05", res);
      ctx.expect("ff05", "NET-035: after reading 200 payload bytes, FF05 waits 200 ticks at 200 Hz before handling FF06");
      if (!measurement.inconclusive) {
        ctx.check("FF05 200 (with 200 payload bytes) delays the next frame by about 1 s (NET-035)", end !== null && start > minDelayMs && end < maxDelayMs, `${start} to ${end ?? "unknown"} ms`);
      }
    }

    // NET-062/NET-067: connect, FF05 length 0, idle 3 s, FF06 $C001 = $A1, then another FF06 $C002 = $A2.
    {
      const t0 = Date.now();
      const c = client(host, t0); await c.ready;
      await c.send(frame(0xff05, [], 0));
      await c.send(frame(0xff06, [0x01, 0xc0, 0x11]));
      const first = await waitValue(0xc001, 0x11, 1500);
      await ctx.sleep(3000);
      const closedBeforeSecond = c.ev.closedAt;
      let w2 = null, w3 = null;
      if (!c.s.destroyed) {
        await c.send(frame(0xff06, [0x01, 0xc0, 0xa1]));
        w2 = await waitValue(0xc001, 0xa1, 1500);
        if (!c.s.destroyed) { await c.send(frame(0xff06, [0x02, 0xc0, 0xa2])); w3 = await waitValue(0xc002, 0xa2, 1500); }
      }
      ctx.observe("idle3s", { firstWriteMs: first, closedAtMs: closedBeforeSecond, writeAfterIdleMs: w2, secondWriteAfterIdleMs: w3, socketClosedAtMs: c.ev.closedAt, error: c.ev.error });
      ctx.expect("idle3s", "NET-062: 3.15a closes after about 1 s without data (the next send is lost); NET-064: master since bb4d0eddc keeps the connection; NET-067: C64U 1.2.1 and NET-068: U64 ea0ec543 close after about 1.0 to 1.2 s (950-1300 ms from the connect)");
      const closesAfter1s = closedBeforeSecond !== undefined && closedBeforeSecond !== null && closedBeforeSecond >= 950 && closedBeforeSecond <= 1300 && w2 === null;
      if (ctx.target === "c64u") {
        ctx.check("C64U closes an idle connection after about 1 s (NET-067)", closesAfter1s, `closed at ${closedBeforeSecond} ms, write after idle ${w2}`);
      } else ctx.notApplicable("NET-067", "stated for the C64 Ultimate 1.2.1 only; the observation is recorded (idle3s)");
      if (ctx.target === "u64" && keepAlive.contains === false) {
        ctx.check("U64 build without bb4d0eddc closes an idle connection after about 1 s (NET-068)", closesAfter1s, `closed at ${closedBeforeSecond} ms, write after idle ${w2}`);
      } else ctx.notApplicable("NET-068", `stated for the U64 at a build without ${KEEPALIVE} (ea0ec543); ${ctx.target}: ${keepAlive.how}`);
      c.end();
    }
    await ctx.sleep(300);

    // NET-060/NET-065: client A connects and sends FF05 length 0, then idles; client B writes $C003 = $B3.
    {
      const t0 = Date.now();
      const a = client(host, t0); await a.ready;
      await a.send(frame(0xff05, [], 0));
      await ctx.sleep(200);
      const b = client(host, t0);
      let bConnected = true;
      try { await b.ready; } catch { bConnected = false; }
      if (bConnected) await b.send(frame(0xff06, [0x03, 0xc0, 0xb3]));
      const bSentAt = Date.now() - t0;
      const whileA = await waitValue(0xc003, 0xb3, 3000);
      const aClosedAt = a.ev.closedAt;
      a.end();
      const afterAClosed = whileA === null ? await waitValue(0xc003, 0xb3, 3000) : null;
      ctx.observe("twoClients", { bConnected, bSentAtMs: bSentAt, bWriteVisibleWhileAOpenMs: whileA, aClosedByDeviceAtMs: aClosedAt, bWriteVisibleAfterAClosedMs: afterAClosed, aError: a.ev.error, bError: b.ev.error });
      ctx.expect("twoClients", "NET-060/065: one client at a time; on master since bb4d0eddc an idle client blocks others until it disconnects");
      // One client at a time: B's frame takes effect only after A's connection ended (closed by the device within the
      // wait, or by this case afterwards). Times are ms from A's connect; the poll interval is about 20 ms plus a REST read.
      const visibleAt = whileA === null ? null : bSentAt + whileA;
      const oneAtATime = bConnected && (whileA === null ? afterAClosed !== null : aClosedAt !== undefined && visibleAt + 50 >= aClosedAt);
      // NET-061 is the measurement on the C64U and the U64 ea0ec543, where the device closes the idle first client.
      ctx.check("second client served only after the first connection ended (NET-060)", oneAtATime, `B visible at ${visibleAt} ms, A closed by device at ${aClosedAt} ms, after A closed: ${afterAClosed}`, ctx.target === "u2" ? [] : "NET-061");
      if (ctx.target === "u2") ctx.notApplicable("NET-061", "a measurement of the C64U 1.2.1 and the U64 ea0ec543 (the device closes the idle first client); the U2 values are recorded (twoClients)");
      const aClosed1s = aClosedAt !== undefined && aClosedAt !== null && aClosedAt >= 950 && aClosedAt <= 1300;
      if (ctx.target === "c64u") ctx.check("C64U closes the idle first client after about 1.0 to 1.2 s (NET-067)", aClosed1s, `A closed by device at ${aClosedAt} ms`);
      if (ctx.target === "u64" && keepAlive.contains === false) ctx.check("U64 build without bb4d0eddc closes the idle first client after about 1.0 to 1.2 s (NET-068)", aClosed1s, `A closed by device at ${aClosedAt} ms`);
      if (keepAlive.contains === true) ctx.check("build with bb4d0eddc: an idle client blocks the other until it disconnects (NET-065)", bConnected && aClosedAt == null && whileA === null && afterAClosed !== null, `A closed by device at ${aClosedAt} ms, while A open ${whileA}, after A closed ${afterAClosed}`);
      else ctx.notApplicable("NET-065", `stated for master builds that contain ${KEEPALIVE}; ${ctx.target}: ${keepAlive.how}`);
      b.end();
    }
    await ctx.sleep(300);

    // NET-033: FF03 with 12 bytes while a program loops with interrupts off (so the KERNAL does not consume the
    // buffer); then $0277-$0284 and $00C6 as written by the service.
    {
      await ctx.runPrg(`${BASIC_STUB}\nstart: sei\n lda #$a5\n sta $c0ff\nhang: jmp hang\n`);
      await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 800, timeoutMs: 10000 });
      await ctx.writemem(0x0277, new Array(14).fill(0));
      await ctx.writemem(0xc6, [0]);
      const c = client(host, Date.now()); await c.ready;
      const text = [...Buffer.from("ABCDEFGHIJKL", "latin1")];
      await c.send(frame(0xff03, text));
      await ctx.sleep(500);
      const after = await ctx.readmem(0x0277, 14);
      const c6 = await peek(0xc6);
      c.end();
      ctx.observe("ff03", { sent: "ABCDEFGHIJKL (12 bytes)", after0277_0284: after.toString("hex"), c6 });
      ff03Reached = after[10] === 0x4b && after[11] === 0x4c;
      ctx.check("FF03: bytes 11-12 reach $0281-$0282 (NET-033)", after[10] === 0x4b && after[11] === 0x4c, after.subarray(10, 14).toString("hex"));
    }

    // NET-001: a frame acts on the machine (an FF06 write changes RAM, FF03 the keyboard buffer: both observed above).
    ctx.check("a port 64 frame acts on the machine: FF06 changed RAM and FF03 the keyboard buffer", firstWriteVisible && ff03Reached, JSON.stringify({ firstWriteVisible, ff03Reached }), "NET-001");

    // ULT-094 and NET-072: the item, its default, the optional password; Disabled stops remote memory access.
    {
      const item = (await ctx.rest("GET", "/v1/configs/Network%20Settings/Ultimate%20DMA%20Service")).json?.["Network Settings"]?.["Ultimate DMA Service"];
      const pwItem = (await ctx.rest("GET", "/v1/configs/Network%20Settings/Network%20Password")).json?.["Network Settings"]?.["Network Password"];
      const connectOnce = (ms) => new Promise((resolve) => {
        const s = net.connect({ host, port: 64 });
        const timer = setTimeout(() => { s.destroy(); resolve("timeout"); }, ms);
        s.once("connect", () => { clearTimeout(timer); s.destroy(); resolve("connected"); });
        s.once("error", (e) => { clearTimeout(timer); resolve(e.code ?? "error"); });
      });
      const open = await connectOnce(3000);
      await ctx.configSet("Network Settings", "Ultimate DMA Service", "Disabled");
      let disabled = "connected";
      for (let i = 0; i < 20 && disabled === "connected"; i++) { await ctx.sleep(250); disabled = await connectOnce(3000); }
      await ctx.writemem(0xc030, [0]);
      let blockedWrite = null;
      if (disabled !== "connected") {
        const c = client(host, Date.now());
        try { await c.ready; await c.send(frame(0xff06, [0x30, 0xc0, 0x5a])); } catch { /* refused */ }
        await ctx.sleep(500);
        blockedWrite = await peek(0xc030);
        c.end();
      }
      await ctx.configSet("Network Settings", "Ultimate DMA Service", "Enabled");
      let enabled = "none";
      for (let i = 0; i < 20 && enabled !== "connected"; i++) { await ctx.sleep(250); enabled = await connectOnce(3000); }
      ctx.observe("dmaItem", { item, pwItem, open, disabled, blockedWrite, enabled });
      ctx.check(`Ultimate DMA Service: default ${DMA_DEFAULT[ctx.target] ?? "(not known for this target)"} with values Disabled and Enabled; Enabled accepts connections on port 64, Disabled refuses them and no frame reaches the machine; Network Password exists with an empty default`, dmaServiceOk(ctx.target, { item, pwItem, open, disabled, blockedWrite, enabled }), JSON.stringify({ item, pwItem, open, disabled, blockedWrite, enabled }), ["ULT-094", "NET-072"]);
    }

    // NET-073 and NET-072: with a password, a first command other than FF1F closes the connection; FF1F with the password lets the next frame act.
    {
      const PW = "kc3-dma-test";
      const authed = restClient(host, { password: PW });
      const read = async (a) => { const r = await authed("GET", `/v1/machine:readmem?address=${a.toString(16)}&length=1`, { headers: { Accept: "application/octet-stream" } }); return r.json?.data ? Buffer.from(r.json.data, "base64")[0] : r.bytes[0]; };
      await ctx.writemem(0xc040, [0, 0]);
      let result = {};
      let cleared = false;
      try {
        await ctx.configSet("Network Settings", "Network Password", PW);
        await ctx.sleep(1000);
        const a = client(host, Date.now()); await a.ready;
        await a.send(frame(0xff06, [0x40, 0xc0, 0x77]));
        await ctx.sleep(1500);
        const aClosed = a.ev.closedAt !== null;
        const aWrote = await read(0xc040);
        a.end();
        const b = client(host, Date.now()); await b.ready;
        await b.send(frame(0xff1f, [...Buffer.from(PW, "latin1")]));
        await ctx.sleep(500);
        const reply = b.ev.data.toString("hex");
        await b.send(frame(0xff06, [0x41, 0xc0, 0x78]));
        await ctx.sleep(800);
        const bWrote = await read(0xc041);
        const bClosed = b.ev.closedAt !== null;
        b.end();
        result = { aClosed, aWrote, reply, bWrote, bClosed };
      } finally {
        // The harness restore is not authenticated and could not clear a password that stays set, so retry once here.
        for (let i = 0; i < 2 && !cleared; i++) cleared = (await authed("PUT", `/v1/configs/Network%20Settings/Network%20Password?value=`).catch(() => ({ status: 0 }))).status === 200;
      }
      const plain = await ctx.rest("GET", "/v1/info");
      ctx.observe("dmaPassword", { ...result, cleared, restOpenAgain: plain.status });
      ctx.check("with a Network Password a first frame other than FF1F closes the connection and writes nothing; FF1F with the password is answered 01 and the next frame acts; the password is cleared again", dmaPasswordOk({ cleared, plainStatus: plain.status, ...result }), JSON.stringify({ ...result, cleared, plain: plain.status }), ["NET-073", "NET-072"]);
    }
  },
};
