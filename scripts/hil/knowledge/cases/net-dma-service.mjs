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

export default {
  // NET-062 (3.15a closes an idle connection after about 1 s) is not listed: no bench device runs the 3.15a release.
  assertions: ["A:NET-033", "A:NET-035", "A:NET-042", "A:NET-060", "A:NET-061", "A:NET-065", "A:NET-067", "A:NET-068"],
  targets: ["u64", "c64u", "u2"],
  description: "Port 64 DMA service: FF0E reply, FF05 delay, idle connection close, second client while one idles, FF03 with 12 bytes",
  timeoutMs: 90000,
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
    // ms from the call until a REST read sees `v`. resolutionMs is the time between the end of the last read that did not
    // see it and the end of the read that did: about 35 ms (20 ms pause plus a read), but a read delayed by a TCP
    // reconnect (device.mjs retryingConnector, 2.5 s per attempt) widens it, and then the time says nothing.
    let resolutionMs = null;
    const waitValue = async (a, v, maxMs) => {
      const t = Date.now();
      let prev = t;
      while (Date.now() - t < maxMs) {
        const seen = (await peek(a)) === v;
        const now = Date.now();
        if (seen) { resolutionMs = now - prev; return now - t; }
        prev = now;
        await ctx.sleep(20);
      }
      resolutionMs = null;
      return null;
    };
    await ctx.writemem(0xc000, new Array(16).fill(0));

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

    // NET-035: FF05 then FF06 in one write, three variants: length 0 (control), length 200 with no payload (as
    // documented), length 200 followed by 200 filler bytes (if the firmware reads the length as payload size).
    {
      const variants = [["len0", [], 0, 0xc004, 0x50], ["len200-nopayload", [], 200, 0xc000, 0x5a], ["len200-200filler", new Array(200).fill(0xee), 200, 0xc005, 0x55]];
      const res = {};
      for (const [name, payload, len, addr, val] of variants) {
        // A time whose resolution is above 200 ms (a delayed REST read, see waitValue) is measured again, at most 3 times.
        for (let attempt = 1; attempt <= 3; attempt++) {
          if (attempt > 1) await ctx.writemem(addr, [0]);
          const t0 = Date.now();
          const c = client(host, t0); await c.ready;
          await c.send(Buffer.concat([frame(0xff05, payload, len), frame(0xff06, [addr & 255, addr >> 8, val])]));
          const ms = await waitValue(addr, val, 4000);
          res[name] = { msFromSendToVisible: ms, resolutionMs, deviceClosedAtMs: c.ev.closedAt, ...(attempt > 1 ? { attempt } : {}) };
          c.end();
          await ctx.sleep(300);
          if (ms === null || resolutionMs <= 200) break;
        }
      }
      ctx.observe("ff05", res);
      ctx.expect("ff05", "NET-035: the length is a delay in 200 Hz ticks and no payload follows: len200-nopayload visible after about 1.0 s");
      // Recorded, not judged: the source (socket_dma.cc receive loop) reads `length` payload bytes for every command
      // before FF05 waits `length` ticks, so the documented "no payload follows" form swallows the next frame.
      const v = res["len200-200filler"].msFromSendToVisible;
      ctx.check("FF05 200 (with 200 payload bytes) delays the next frame by about 1 s (NET-035)", v !== null && v > 800 && v < 1600, `${v} ms`);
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
      ctx.check("FF03: bytes 11-12 reach $0281-$0282 (NET-033)", after[10] === 0x4b && after[11] === 0x4c, after.subarray(10, 14).toString("hex"));
    }
  },
};
