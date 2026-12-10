// OPEN_TCP from the C64 to the device's own address (data/ultimate/uci.md, "Connecting to the device's own address"):
// the device's own IP, 127.0.0.1 and the name localhost, port 80 (REST) and port 21 (FTP). One socket is open at a time;
// each is read until the peer closes and then closed (the same sequence as the UCI-151 check of uci-network-limits).
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { ascii, parseSlot, uciProgram } from "../uci-asm.mjs";
import { infoOk, patch, pause } from "./uci-network-limits.mjs";

/** Commands of one connection: open, optional request, pause, read, read again (peer closed), close. `n` = index of the open. */
export function connectionCommands(n, host, port, request) {
  const open = { bytes: [3, 7, port & 255, port >> 8, ...ascii(host), 0], after: Array.from({ length: request ? 4 : 3 }, (_, i) => patch(n, n + i + 1)).join("\n") };
  const cmds = [open];
  if (request) cmds.push({ bytes: [3, 0x11, 0, ...ascii(request)] });
  cmds.push({ bytes: [3, 0x10, 0, 0x00, 0x02] });
  cmds.push({ bytes: [3, 0x10, 0, 0x00, 0x02] });
  cmds.push({ bytes: [3, 9, 0] });
  return cmds;
}

export default {
  assertions: ["A:UCI-150"],
  targets: ["c64u"],
  description: "UCI OPEN_TCP to the device's own IP, 127.0.0.1 and localhost: HTTP exchange with the REST API (port 80), FTP greeting (port 21)",
  timeoutMs: 120000,
  async run(ctx) {
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    const get = "GET /v1/info HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n";
    const plan = [
      ["own IP, port 80", HOSTS.c64u, 80, get],
      ["127.0.0.1, port 80", "127.0.0.1", 80, get],
      ["localhost, port 80", "localhost", 80, get],
      ["own IP, port 21", HOSTS.c64u, 21, null],
      ["127.0.0.1, port 21", "127.0.0.1", 21, null],
    ];
    const cmds = [];
    const spans = plan.map(([, host, port, request]) => {
      const n = cmds.length;
      const c = connectionCommands(n, host, port, request);
      // The request or the greeting needs time to arrive: a one-second pause before the first read.
      const firstRead = request ? 2 : 1;
      c[firstRead - 1].after = `${c[firstRead - 1].after ?? ""}\n${pause(`p${n}`, 50)}`;
      cmds.push(...c);
      return { n, count: c.length, request: Boolean(request) };
    });
    ctx.check("device answers before the trial", await infoOk(ctx), "no /v1/info");
    await ctx.runPrg(uciProgram(cmds, { stub: BASIC_STUB }));
    await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 100000, intervalMs: 500 });
    const mem = await ctx.readmem(0xc000, cmds.length * 128);
    const slots = cmds.map((_, i) => parseSlot(mem.subarray(i * 128, (i + 1) * 128)));
    ctx.check("device answers after the trial", await infoOk(ctx), "no /v1/info");
    const results = spans.map((sp, i) => {
      const read = slots[sp.n + (sp.request ? 2 : 1)];
      return { target: plan[i][0], open: slots[sp.n].status, handle: slots[sp.n].respHex, read: read.resp.slice(2, 40), readStatus: read.status, close: slots[sp.n + sp.count - 1].status };
    });
    ctx.observe("selfConnect", results);
    ctx.expect("selfConnect", "OPEN_TCP to the own IP, 127.0.0.1 and localhost returns a handle; port 80 answers HTTP/1.1 200 OK to GET /v1/info, port 21 the FTP greeting 220");
    results.forEach((r, i) => {
      const web = plan[i][2] === 80;
      ctx.check(`${r.target}: CLOSE_SOCKET answers ${web ? "12,ERROR ON CLOSE: 9 (the handle was released when the peer closed)" : "00,OK"}`, r.close === (web ? "12,ERROR ON CLOSE: 9" : "00,OK"), r.close, "UCI-150");
      ctx.check(`${r.target}: handle, then ${web ? "HTTP/1.1 200 OK" : "220"} greeting`, r.open === "00,OK" && r.handle.length === 2 && (web ? r.read.startsWith("HTTP/1.1 200 OK") : r.read.startsWith("220")), JSON.stringify(r), "UCI-150");
    });
  },
};
