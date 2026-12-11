// A READ pushed on an empty UDP socket and polled once per frame (data/ultimate/networking.md, "Waiting for socket data").
// The program pushes OPEN_UDP, then a READ on the empty socket, and polls the status once per jiffy of the KERNAL clock.
// The READ itself waits 40 ms on 3.15a and C64U 1.2.1 (2 or 3 frames, measured by uci-network-commands); the poll that sees
// the end comes at the next frame boundary, so one frame more is possible: 2 to 4 frames. A build that answers at once: 0 or 1.
import dgram from "node:dgram";
import { execFileSync } from "node:child_process";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { ascii, parseSlot, uciProgram, UCI_ABORT_DONE, UCI_RECOVER } from "../uci-asm.mjs";
import { buildFeatures, featureState } from "../netBuilds.mjs";

/** Frames that pass between the push and the poll that sees the end, by whether the build waits 40 ms. */
export function pushedFramesOk(waits, elapsed, polls) {
  if (waits === null) return false;
  return waits ? [2, 3, 4].includes(elapsed) && polls === elapsed : elapsed <= 1 && polls <= 1;
}

function localAddressFor(host) {
  const m = / src (\d+\.\d+\.\d+\.\d+)/.exec(execFileSync("ip", ["route", "get", host], { encoding: "utf8" }));
  if (!m) throw new Error(`no source address towards ${host}`);
  return m[1];
}

export default {
  assertions: ["A:UCI-144"],
  targets: ["u64", "c64u", "u2"],
  description: "UCI network target: a READ pushed on an empty socket and polled once per frame",
  timeoutMs: 120000,
  async run(ctx) {
    const hostIp = localAddressFor(HOSTS[ctx.target]);
    const features = buildFeatures(ctx.info?.git_commit_hash);
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    const alive = async () => (await ctx.rest("GET", "/v1/info", { timeoutMs: 5000 })).status === 200;
    ctx.check("device answers before the case", await alive(), "no /v1/info");
    const udp = dgram.createSocket("udp4");
    await new Promise((resolve) => udp.bind(0, hostIp, resolve));
    try {
      const port = udp.address().port;
      const jiff = featureState(features.readNoWait);
      const waits = jiff === "defect" ? true : jiff === "fixed" ? false : ctx.target === "c64u" ? true : null;
      const post = ` lda #3
 sta $df1d
 lda #$10
 sta $df1d
 lda $c010
 sta $df1d
 lda #$40
 sta $df1d
 lda #0
 sta $df1d
 lda $a2
 sta $c900
 lda #1
 sta $df1c
 ldy #0
pq: lda $a2
pqw: cmp $a2
 beq pqw
 iny
 cpy #200
 beq pqx
 lda $df1c
 and #$30
 cmp #$10
 beq pq
pqx: sty $c901
 lda $a2
 sta $c902
 lda $df1c
 sta $c903
${UCI_RECOVER("pk")}
${UCI_ABORT_DONE("pj")}`;
      await ctx.runPrg(uciProgram([{ bytes: [3, 8, port & 255, port >> 8, ...ascii(hostIp), 0] }], { stub: BASIC_STUB, pre: " cli", post }));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
      const [startJ, polls, endJ, df1c] = [...(await ctx.readmem(0xc900, 4))];
      const elapsed = (endJ - startJ + 256) & 255;
      ctx.observe("pushedRead", { waits, polls, elapsedFrames: elapsed, df1c });
      ctx.check(`a READ pushed on an empty socket leaves the program running: polled once per frame ${waits ? "2 to 4" : "0 or 1"} frames pass before the poll that sees its end, one poll per frame, and its status is available`,
        pushedFramesOk(waits, elapsed, polls), JSON.stringify({ polls, elapsed, df1c, waits }), "UCI-144");
    } finally { udp.close(); }
    ctx.check("device answers after the pushed READ", await alive(), "no /v1/info");
  },
};
