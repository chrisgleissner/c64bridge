// A C64 reset aborts the command in flight and closes all network sockets (data/ultimate/uci.md UCI-058). Program A
// opens a TCP socket to a server on this host, then starts an HTTP exchange that the server answers after 25 s and
// leaves the command running. A REST machine:reset follows 2 s later. The server must see the TCP connection close
// within seconds of the reset (sockets closed), and program B, started after the reboot, must find the interface idle
// at its start ($DF1C read after 50 frames, before any recovery): with the slow exchange still in flight it would read
// busy ($10) until the server answers.
import { HOSTS } from "../device.mjs";
import { ascii, parseSlot, uciProgram } from "../uci-asm.mjs";
import { BASIC_STUB } from "../device.mjs";
import { buildContains } from "../builds.mjs";
import { hostAddressFor, startHttpServer, startTcpServer } from "../hostserver.mjs";

/** Verdict of the case from what was observed. */
export function judge({ connected, closedAfterMs, stateAtStart, identify }) {
  const bad = [];
  if (!connected) bad.push("the server never saw the socket connection");
  if (closedAfterMs === null || closedAfterMs > 8000) bad.push(`the server saw the connection close ${closedAfterMs === null ? "never" : `${closedAfterMs} ms`} after the reset (limit 8000 ms)`);
  if ((stateAtStart & 0x30) !== 0) bad.push(`the interface was not idle after the reset: $DF1C ${stateAtStart.toString(16)}`);
  if (identify !== "CONTROL TARGET V1.1") bad.push(`IDENTIFY after the reset answered "${identify}"`);
  return bad;
}

/** Master commit that lets a target send its reply later (UCI-058: a reset then ends an exchange in flight). */
export const DEFER_COMMIT = "4418c4af0";
const KNOWN = { ea0ec5432: false, bc1e47f85: true };

export default {
  assertions: ["A:UCI-058"],
  targets: ["u64", "c64u", "u2"],
  description: "UCI after a C64 reset: a socket opened through UCI is closed (server side); on builds that defer replies a slow HTTP exchange in flight is aborted (interface idle at the next start)",
  timeoutMs: 180000,
  async run(ctx) {
    const hostIp = hostAddressFor(HOSTS[ctx.target]);
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    const defers = buildContains(ctx.info?.git_commit_hash, DEFER_COMMIT, { known: KNOWN });
    ctx.observe("deferBuild", defers);
    // One round: open a socket, optionally start the 25 s exchange, reset, and watch the server and the interface.
    const round = async (withHttp) => {
      const tcp = await startTcpServer(hostIp), http = await startHttpServer(hostIp);
      try {
        const a = [{ bytes: [3, 7, tcp.port & 255, tcp.port >> 8, ...ascii(hostIp)] }];
        if (withHttp) a.push({ bytes: [6, 0x10] }, { bytes: [6, 0x11, 1, ...ascii(http.url("/hang"))] });
        const post = withHttp ? ` lda #6
 sta $df1d
 lda #$32
 sta $df1d
 lda #0
 sta $df1d
 lda #$ff
 sta $df1d
 lda #1
 sta $df1c
 lda #$a5
 sta $c0fe
hold: jmp hold
` : ` lda #$a5
 sta $c0fe
hold: jmp hold
`;
        await ctx.runPrg(uciProgram(a.map((c) => c.bytes), { stub: BASIC_STUB, post }));
        await ctx.waitByte(0xc0fe, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
        const sock = parseSlot(await ctx.readmem(0xc000, 128));
        await ctx.sleep(2000);
        const t0 = Date.now();
        await ctx.reset();
        const connection = tcp.connections[0];
        const end = Date.now() + 10000;
        while (connection && connection.closedAt === null && Date.now() < end) await ctx.sleep(100);
        const closedAfterMs = connection?.closedAt ? connection.closedAt - t0 : null;
        await ctx.sleep(3000);
        await ctx.runPrg(uciProgram([[4, 1], [6, 0x10]], { stub: BASIC_STUB }));
        await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
        const b = await ctx.readmem(0xc000, 256);
        const stateAtStart = (await ctx.readmem(0xcffd, 1))[0];
        const identify = parseSlot(b.subarray(0, 128)).resp;
        return { socketStatus: sock.status, socketRespCount: sock.respCount, connected: Boolean(connection), closedAfterMs, stateAtStart, identify };
      } finally {
        await tcp.close();
        await http.close();
      }
    };
    const plain = await round(false);
    ctx.observe("resetSocketOnly", plain);
    const bad1 = judge(plain);
    ctx.check("a C64 reset closes the UCI socket (the server sees the close within 8 s) and leaves the interface idle with IDENTIFY working", bad1.length === 0, bad1.join("; "), "UCI-058");
    const flight = await round(true);
    ctx.observe("resetWithExchangeInFlight", flight);
    const bad2 = judge(flight);
    if (defers.contains === true) ctx.check("on a build that defers replies, a C64 reset aborts the 25 s HTTP exchange in flight and closes the socket (interface idle at the next start, IDENTIFY works)", bad2.length === 0, bad2.join("; "), "UCI-058");
    else ctx.observe("inFlightNotJudged", { build: defers.how, problems: bad2 });
  },
};
