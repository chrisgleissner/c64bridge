// READ_SOCKET on a socket with nothing waiting (data/ultimate/uci.md network target; pilot audit P15): firmware 3.15a
// waits 40 ms and answers `02,NO DATA: 11`; master answers at once. The host opens a TCP listener that accepts and
// sends nothing; the program opens a TCP socket to it and a UDP socket to a host port, and times 5 READ_SOCKET
// commands on each with CIA2, plus IDENTIFY as a baseline for the cost of the exchange itself.
import { execFileSync } from "node:child_process";
import net from "node:net";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { ascii, parseSlot, uciProgram } from "../uci-asm.mjs";

const REPS = 5;

function localAddressFor(host) {
  const out = execFileSync("ip", ["route", "get", host], { encoding: "utf8" });
  const m = / src (\d+\.\d+\.\d+\.\d+)/.exec(out);
  if (!m) throw new Error(`no source address towards ${host}: ${out}`);
  return m[1];
}

export default {
  // UCI-142 (3.15a release) and UCI-143 (master after 2026-12-03) name builds that neither bench device runs; the bench
  // measurement is UCI-142b.
  assertions: ["A:UCI-142b", "A:UCI-135", "A:UCI-136", "A:UCI-138"],
  // u2: UCI-135, UCI-136 and UCI-138; UCI-142b names the C64U and the U64 (the U2 times are recorded). The U2 has no
  // U64 Specific Settings, so the video standard comes from the KERNAL flag $02A6 there.
  targets: ["u64", "c64u", "u2"],
  description: "UCI network: time of READ_SOCKET on an empty TCP and UDP socket (40 ms on 3.15a), IDENTIFY as baseline",
  timeoutMs: 120000,
  async run(ctx) {
    const hostIp = localAddressFor(HOSTS[ctx.target]);
    const server = net.createServer((sock) => { sock.on("error", () => {}); });
    await new Promise((resolve) => server.listen(0, hostIp, resolve));
    const { port } = server.address();
    let connections = 0;
    server.on("connection", () => { connections += 1; });
    try {
      await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
      const mode = ctx.target === "u2" ? ((await ctx.readmem(0x02a6, 1))[0] === 0 ? "NTSC ($02A6 = 0)" : "PAL ($02A6 = 1)") : await ctx.configGet("U64 Specific Settings", "System Mode");
      const phi2 = /^NTSC/.test(mode ?? "") ? 1022727 : 985248;
      const addr = [port & 255, port >> 8, ...ascii(hostIp), 0];
      // Commands 2.. use the TCP handle at byte 2, those after the UDP open the UDP handle: patched in at run time.
      const tcpReads = Array.from({ length: REPS }, (_, i) => 2 + i);
      const udpOpen = 2 + REPS, udpReads = Array.from({ length: REPS }, (_, i) => udpOpen + 1 + i);
      const patch = (from, idx) => idx.map((i) => ` lda $${(0xc000 + from * 128 + 16).toString(16)}\n sta cmd${i}+2`).join("\n");
      const cmds = [
        { label: "IDENTIFY", bytes: [0x03, 0x01] },
        { label: "OPEN_TCP", bytes: [0x03, 0x07, ...addr], after: patch(1, [...tcpReads, udpOpen + 1 + REPS]) },
        ...tcpReads.map(() => ({ label: "READ_SOCKET tcp", bytes: [0x03, 0x10, 0x00, 0x40, 0x00] })),
        { label: "OPEN_UDP", bytes: [0x03, 0x08, ...addr], after: patch(udpOpen, [...udpReads, udpOpen + 2 + REPS]) },
        ...udpReads.map(() => ({ label: "READ_SOCKET udp", bytes: [0x03, 0x10, 0x00, 0x40, 0x00] })),
        { label: "CLOSE tcp", bytes: [0x03, 0x09, 0x00] },
        { label: "CLOSE udp", bytes: [0x03, 0x09, 0x00] },
        { label: "IDENTIFY", bytes: [0x03, 0x01] },
      ];
      await ctx.runPrg(uciProgram(cmds, { stub: BASIC_STUB, timed: true }));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
      const mem = await ctx.readmem(0xc000, cmds.length * 128);
      const rows = cmds.map((c, k) => {
        const s = parseSlot(mem.subarray(k * 128, k * 128 + 128));
        const h = (b) => b.toString(16).padStart(2, "0");
        return { label: c.label, status: s.status, respHex: s.respHex.slice(0, 16), timeout: s.timeout, cycles: s.cycles, ms: +(s.cycles / phi2 * 1000).toFixed(2), df1c: [s.before, s.afterPush, s.afterBusy, s.end].map(h).join(" "), respCount: s.respCount, statCount: s.statCount, blocks: s.blocks };
      });
      // $DF1C before the recovery and after it (uciProgram waits until the firmware has handled the ABORT).
      const rec = await ctx.readmem(0xcffd, 2);
      ctx.artifact("read-socket.json", { hostIp, port, connections, phi2, recoverDf1c: [rec[0], rec[1]].map((b) => b.toString(16)), rows });
      ctx.check("UCI idle with ABORT_P clear before the first command", (rec[1] & 0x34) === 0, `$DF1C $${rec[1].toString(16)} after the recovery`);
      ctx.observe("rows", rows.map((r) => `${r.label}: ${r.ms} ms ${JSON.stringify(r.status)} ${r.respHex}`));
      ctx.observe("tcpConnectionsAccepted", connections);
      const ms = (label) => rows.filter((r) => r.label === label).map((r) => r.ms);
      ctx.observe("readSocketMs", { tcp: ms("READ_SOCKET tcp"), udp: ms("READ_SOCKET udp"), identify: ms("IDENTIFY") });
      ctx.expect("readSocket", "3.15a: 40.2-40.4 ms then 02,NO DATA: 11 (uci.md UCI-142); master: at once (UCI-143); C64U 1.2.1 not measured before");
      const one = (label) => rows.find((r) => r.label === label);
      ctx.check("OPEN_TCP connects and returns a handle", connections === 1 && one("OPEN_TCP").status === "00,OK" && one("OPEN_TCP").respHex.length >= 2, `${connections} connections, ${JSON.stringify(one("OPEN_TCP"))}`, "UCI-135");
      ctx.check("OPEN_UDP returns a handle", one("OPEN_UDP").status === "00,OK" && one("OPEN_UDP").respHex.length >= 2, JSON.stringify(one("OPEN_UDP")), "UCI-136");
      for (const r of rows.filter((x) => x.label.startsWith("READ_SOCKET"))) {
        ctx.check(`${r.label} status`, r.status.startsWith("02,NO DATA"), r.status, ctx.target === "u2" ? ["UCI-138"] : ["UCI-138", "UCI-142b"]);
        if (ctx.target !== "u2") ctx.check(`${r.label} waits about 40 ms`, r.ms >= 35 && r.ms <= 45, `${r.ms} ms`, "UCI-142b");
      }
      if (ctx.target === "u2") ctx.notApplicable("UCI-142b", "stated for the C64U 1.2.1 and the U64 ea0ec543; the U2 times are recorded (readSocketMs)");
    } finally {
      server.close();
    }
  },
};
