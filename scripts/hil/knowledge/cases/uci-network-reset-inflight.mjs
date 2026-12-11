// A C64 reset while a network command is in flight (data/ultimate/networking.md: commands run on their own firmware task
// since master commit 19d521876; older firmware "may hang when a C64 reset aborts a command in flight"). The first program
// pushes OPEN_TCP to an address that does not answer (the command blocks for about 18 s) and does not wait for it. The case
// then starts a second program, which resets the C64, and measures how long the next network command needs: a connection
// to a listener on the host after a reset that aborted the pending open.
import net from "node:net";
import { execFileSync } from "node:child_process";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { ascii, parseSlot, uciProgram } from "../uci-asm.mjs";
import { buildFeatures, featureState } from "../netBuilds.mjs";

/** The network target's own task, and with it the abort of a pending command by a reset, exists from this commit on. */
export const ABORT_COMMIT_FEATURE = "networkTask";

/** The program that leaves OPEN_TCP to `address` pending: it writes the command, pushes it and stops. */
export function pendingOpenProgram(address, port) {
  const bytes = [3, 7, port & 255, port >> 8, ...ascii(address), 0];
  return `${BASIC_STUB}
start: sei
 ldx #0
w: lda cmd,x
 sta $df1d
 inx
 cpx #${bytes.length}
 bne w
 lda #1
 sta $df1c
 lda #$a5
 sta $cfff
hang: jmp hang
cmd: .byte ${bytes.map((b) => `$${b.toString(16)}`).join(", ")}
`;
}

function localAddress(host) {
  return / src (\d+\.\d+\.\d+\.\d+)/.exec(execFileSync("ip", ["route", "get", host], { encoding: "utf8" }))?.[1];
}

export default {
  assertions: ["A:NET-025"],
  targets: ["u64", "c64u", "u2"],
  description: "UCI network command in flight when the C64 is reset: whether the next network command is served",
  timeoutMs: 240000,
  async run(ctx) {
    const hostIp = localAddress(HOSTS[ctx.target]);
    const features = buildFeatures(ctx.info?.git_commit_hash);
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    const sockets = new Set();
    const server = net.createServer((s) => { sockets.add(s); s.on("error", () => {}); s.on("close", () => sockets.delete(s)); });
    let connectedAt = null;
    server.on("connection", () => { connectedAt ??= Date.now(); });
    await new Promise((resolve) => server.listen(0, hostIp, resolve));
    try {
      const port = server.address().port;
      await ctx.runPrg(pendingOpenProgram("192.0.2.1", 80));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 20000 });
      await ctx.sleep(3000);
      const cmds = [{ bytes: [3, 7, port & 255, port >> 8, ...ascii(hostIp), 0] }];
      await ctx.writemem(0xcfff, [0]);
      const t0 = Date.now();
      await ctx.runPrg(uciProgram(cmds, { stub: BASIC_STUB }));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 500, timeoutMs: 90000, intervalMs: 500 });
      const slot = parseSlot(await ctx.readmem(0xc000, 128));
      const served = connectedAt === null ? null : connectedAt - t0;
      const alive = (await ctx.rest("GET", "/v1/info", { timeoutMs: 5000 })).status === 200;
      const task = featureState(features.networkTask);
      ctx.observe("inflight", { slot: { status: slot.status, resp: slot.respHex, timeout: slot.timeout, cycles: slot.cycles, df1c: [slot.before, slot.afterPush, slot.afterBusy, slot.end] }, servedMs: served, restAlive: alive, networkTask: task, hash: ctx.info?.git_commit_hash });
      ctx.check("after a reset that aborted a pending OPEN_TCP the next network command is served (the device does not hang) and REST answers", served !== null && alive, JSON.stringify({ servedMs: served, alive, task }), "NET-025");
    } finally {
      for (const s of sockets) s.destroy();
      server.close();
    }
  },
};
