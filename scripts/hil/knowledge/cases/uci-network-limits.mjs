// UCI network target limits and timings on the U64: connected UDP sockets, a socket to the device's own REST,
// the HTTP target to the device's own REST, and failing opens (an unanswered address, an unresolvable name).
import dgram from "node:dgram";
import net from "node:net";
import { execFileSync } from "node:child_process";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { ascii, FRAMES_50, parseSlot, uciProgram } from "../uci-asm.mjs";
import { median, withinPercent } from "./net-uci-sockets.mjs";

const hex = (n) => n.toString(16);
// Frame wait with unique labels (FRAMES_50 waits for 50 frames; `frames` replaces the count).
export const pause = (tag, frames) => FRAMES_50.replace("#50", `#${frames}`).replaceAll("fw1", `${tag}a`).replaceAll("fw2", `${tag}b`);
// Patch the handle returned by command `from` (at slot byte 16) into command `to` byte 2.
export const patch = (from, to) => ` lda $${hex(0xc000 + from * 128 + 16)}\n sta cmd${to}+2`;

export async function infoOk(ctx) {
  const r = await ctx.rest("GET", "/v1/info", { timeoutMs: 5000 });
  return r.status === 200;
}

export default {
  assertions: ["A:UCI-151", "A:UCI-152", "A:NET-012", "A:UCI-155", "A:UCI-156", "A:UCI-159", "A:NET-063"],
  targets: ["u64"],
  description: "UCI network: sockets and HTTP target to the device's own REST, failing opens, connected UDP sockets",
  timeoutMs: 400000,
  async run(ctx) {
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    const mode = await ctx.configGet("U64 Specific Settings", "System Mode");
    const phi2 = /^NTSC/.test(mode ?? "") ? 1022727 : 985248;
    const hostIp = execFileSync("ip", ["route", "get", HOSTS.u64], { encoding: "utf8" }).match(/ src (\d+\.\d+\.\d+\.\d+)/)?.[1];
    if (!hostIp) throw new Error("no LAN source address");
    const run = async (cmds, opts = {}) => {
      ctx.check("device answers before the trial", await infoOk(ctx), "no /v1/info");
      await ctx.runPrg(uciProgram(cmds, { stub: BASIC_STUB, timed: true, ...opts }));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 120000, intervalMs: 500 });
      const data = await ctx.readmem(0xc000, cmds.length * 128);
      ctx.check("device answers after the trial", await infoOk(ctx), "no /v1/info");
      return cmds.map((_, i) => ({ ...parseSlot(data.subarray(i * 128, (i + 1) * 128)) }));
    };
    const ms = (r) => r.cycles / phi2 * 1000;
    const body = (r) => r.resp.slice(2);

    // UCI-151: a socket to the device's own REST.
    const req = ascii("GET /v1/info HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n");
    const s = await run([
      { bytes: [3, 7, 80, 0, ...ascii("127.0.0.1"), 0], after: [1, 2, 3, 4].map((i) => patch(0, i)).join("\n") },
      { bytes: [3, 0x11, 0, ...req], after: pause("p1", 50) },
      { bytes: [3, 0x10, 0, 0x00, 0x02] },
      { bytes: [3, 0x10, 0, 0x00, 0x02] },
      { bytes: [3, 9, 0] },
    ]);
    ctx.observe("ownRestSocket", s.map((r) => ({ status: r.status, resp: r.resp.slice(0, 40) })));
    ctx.check("own REST over a socket: response, then CONNECTION CLOSED BY HOST, then ERROR ON CLOSE: 9",
      s[0].status === "00,OK" && s[1].status === "00,OK" && body(s[2]).startsWith("HTTP/1.1 200 OK") && s[3].status === "01,CONNECTION CLOSED BY HOST" && s[4].status === "12,ERROR ON CLOSE: 9",
      JSON.stringify(s.map((r) => r.status)), "UCI-151");

    // UCI-152 and NET-012: the HTTP target to the device's own REST.
    const http = (path, count) => {
      const cmds = [];
      for (let k = 0; k < count; k++) {
        const n = cmds.length;
        cmds.push({ bytes: [6, 0x11, 1, ...ascii(`http://127.0.0.1${path}`), 0], after: [1, 2].map((i) => patch(n, n + i)).join("\n") });
        cmds.push({ bytes: [6, 0x32, 0, 0xff] });
        cmds.push({ bytes: [6, 0x12, 0] });
      }
      return cmds;
    };
    const exchanges = (rows) => rows.filter((_, i) => i % 3 === 1);
    const info = await run(http("/v1/info", 7));
    const infoMs = exchanges(info).map(ms);
    ctx.observe("httpInfo", { ms: infoMs, statuses: info.map((r) => r.status.slice(0, 15)) });
    ctx.check("HTTP target answers GET /v1/info with 200 and the JSON body", exchanges(info).every((r) => r.status.startsWith("HTTP/1.1 200 OK") && r.resp.includes("Ultimate 64")), JSON.stringify(info.map((r) => r.status.slice(0, 15))), "UCI-152");
    // Medians of 7 exchanges were 52.4 to 54.7 ms in four runs (single exchanges 51.2 to 61.2 ms); 15 percent around 54 ms covers them.
    ctx.check("GET /v1/info through the HTTP target takes within 15 percent of 54 ms", withinPercent(median(infoMs), 54, 15), `${median(infoMs).toFixed(1)} ms`, "UCI-152");
    const probe = 0x9000;
    await ctx.writemem(probe, [0xa7]);
    const readMs = [], readOk = [];
    for (let k = 0; k < 3; k++) {
      const rows = await run(http(`/v1/machine:readmem?address=${probe.toString(16)}&length=1`, 7));
      for (const r of exchanges(rows)) { readMs.push(ms(r)); readOk.push(r.status.startsWith("HTTP/1.1 200 OK") && r.respHex === "a7"); }
    }
    ctx.observe("httpReadmem", { ms: readMs, medianMs: median(readMs), min: Math.min(...readMs), max: Math.max(...readMs) });
    ctx.check("HTTP target readmem returns the byte written", readOk.every(Boolean), JSON.stringify(readOk), "NET-012");
    // Medians of 21 exchanges were 28.9, 29.5 and 30.3 ms in three runs (single calls 26.7 to 36.5 ms); 15 percent around 29.5 ms covers them.
    ctx.check("readmem through the HTTP target takes within 15 percent of 29.5 ms (median of 21)", withinPercent(median(readMs), 29.5, 15), `${median(readMs).toFixed(1)} ms`, "NET-012");

    // UCI-155: an address that does not answer.
    const unanswered = [];
    for (let k = 0; k < 3; k++) {
      const [r] = await run([{ bytes: [3, 7, 80, 0, ...ascii("192.0.2.1"), 0] }]);
      unanswered.push({ status: r.status, s: ms(r) / 1000 });
    }
    ctx.observe("unanswered", unanswered);
    ctx.check("OPEN_TCP to an unanswered address fails after 17.6 to 19 s (192.0.2.1 needs no DNS and never answers; six runs took 18.12 to 18.48 s)", unanswered.every((u) => u.status.startsWith("11,ERROR ON CONNECT: 113") && u.s > 17.6 && u.s < 19), JSON.stringify(unanswered), "UCI-155");

    // UCI-156: an unresolvable name.
    const names = await run(Array.from({ length: 5 }, () => ({ bytes: [3, 7, 80, 0, ...ascii("h6-nohost.invalid"), 0] })));
    ctx.observe("unresolved", names.map((r) => ({ status: r.status, ms: ms(r) })));
    ctx.check("OPEN_TCP to an unresolvable name answers UNRESOLVED HOST within 50 ms (measured 8.8 to 13.5 ms; the limit is about four times that, since the time depends on the LAN resolver)", names.every((r) => r.status.startsWith("84,UNRESOLVED HOST") && ms(r) < 50), JSON.stringify(names.map((r) => r.status)), "UCI-156");

    // UCI-159: connected UDP socket.
    const opened = dgram.createSocket("udp4"), rogue = dgram.createSocket("udp4");
    await new Promise((resolve) => opened.bind(0, hostIp, resolve));
    await new Promise((resolve) => rogue.bind(0, hostIp, resolve));
    const ROGUE = 100;
    let devicePort = null;
    opened.on("message", (data, peer) => {
      if (devicePort !== null) return;
      devicePort = peer.port;
      opened.send(Buffer.from("C"), peer.port, peer.address);
      // From another local port of the same host, after the datagram from the opened peer.
      setTimeout(() => { for (let i = 0; i < ROGUE; i++) rogue.send(Buffer.from([0x52, i]), peer.port, peer.address); }, 20);
    });
    try {
      const port = opened.address().port;
      const u = await run([
        { bytes: [3, 8, port & 255, port >> 8, ...ascii(hostIp), 0], after: [1, 2, 3, 4, 5, 6].map((i) => patch(0, i)).join("\n") },
        { bytes: [3, 0x11, 0, 0x41], after: pause("p2", 50) },
        { bytes: [3, 0x10, 0, 0x00, 0x02] },
        { bytes: [3, 0x10, 0, 0x00, 0x02] },
        { bytes: [3, 0x10, 0, 0x00, 0x02] },
        { bytes: [3, 0x10, 0, 0x00, 0x02] },
        { bytes: [3, 9, 0] },
      ]);
      ctx.observe("udpFilter", { devicePort, statuses: u.map((r) => r.status), resp: u.map((r) => r.respHex) });
      ctx.check("UDP socket delivers the datagram from the opened peer (positive control) and none of the 100 datagrams from another port of the same host",
        devicePort !== null && u[0].status === "00,OK" && u[2].status === "00,OK" && u[2].respHex === "010043" && [3, 4, 5].every((i) => u[i].status.startsWith("02,NO DATA")) && u[6].status === "00,OK",
        JSON.stringify(u.map((r) => [r.status, r.respHex])), "UCI-159");
    } finally { opened.close(); rogue.close(); }

    // NET-063: the C64 side of the DMA service closing an idle connection (a socket to the device's own port 64).
    const dma = await ctx.configGet("Network Settings", "Ultimate DMA Service");
    const password = await ctx.configGet("Network Settings", "Network Password");
    if (dma !== "Enabled" || password) { ctx.check("preconditions", false, "DMA service disabled or password set; not changed by this case"); return; }
    await ctx.writemem(0x9010, [0, 0, 0]);
    const frame = (n) => [3, 0x11, 0, 6, 0xff, 3, 0, 0x10 + n, 0x90, 0x5a];
    const d = await run([
      { bytes: [3, 7, 64, 0, ...ascii("127.0.0.1"), 0], after: [1, 2, 3, 4, 5].map((i) => patch(0, i)).join("\n") + "\n" + pause("p3", 150) },
      { bytes: frame(0), after: pause("p4", 10) },
      { bytes: [3, 0x10, 0, 0x00, 0x02] },
      { bytes: frame(1), after: pause("p5", 10) },
      { bytes: [3, 0x10, 0, 0x00, 0x02] },
      { bytes: [3, 9, 0] },
    ]);
    const ram = await ctx.readmem(0x9010, 3);
    ctx.observe("dmaIdleClose", { statuses: d.map((r) => r.status), ram: [...ram] });
    ctx.check("after the idle close of port 64 one send is accepted and lost, the next fails with SEND ERROR", d[1].status === "00,OK" && ram[0] === 0 && d[3].status.startsWith("12,SEND ERROR"), JSON.stringify({ statuses: d.map((r) => r.status), ram: [...ram] }), "NET-063");
  },
};
