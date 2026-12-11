// Two-way 50 Hz loop between two Ultimates through TCP port 64 (data/ultimate/networking.md "Recipe: peer to peer between two
// Ultimates, no relay"). Each device runs the same program: it opens a TCP socket to port 64 of the other device and, once per
// frame (raster line 0), sends one WRITE_SOCKET that holds an FF06 frame writing two bytes at $0340: its own frame counter and
// the counter it read from $0340 (the other device's counter). It logs, per frame, the round trip in frames (its counter minus
// the echo it reads at $0341) and the other device's counter. The device of the run is started first, the other one at once after.
import { HOSTS, assemble, ultimateBackend } from "../device.mjs";
import { BASIC_STUB } from "../device.mjs";
import { ascii, uciProgram } from "../uci-asm.mjs";

export const FRAMES = 3000;

/** Loop body (the `post` of uciProgram); the open of port 64 is command 0, its handle is at $C010. */
export function loopPost() {
  return ` lda $c010
 sta wcmd+2
 lda #0
 sta $0340
 sta $0341
 sta $c800
 sta $c801
 sta $c802
 sta $c803
 sta ctr
lp: lda $d012
 bne lp
 lda $d011
 bmi lp
lq: lda $d012
 beq lq
 inc ctr
 lda $0340
 sta peerc
 sta wcmd+10
 lda ctr
 sta wcmd+9
 sec
 sbc $0341
st1: sta $4000
 lda peerc
st2: sta $5000
 inc st1+1
 bne s1
 inc st1+2
s1: inc st2+1
 bne s2
 inc st2+2
s2: lda #<wcmd
 sta cmdptr
 lda #>wcmd
 sta cmdptr+1
 lda #11
 sta cmdlen
 lda #0
 sta cmdlen+1
 sta outp
 lda #$c1
 sta outp+1
 jsr uci
 ldy #80
 lda (outp),y
 cmp #$30
 bne bad
 iny
 lda (outp),y
 cmp #$30
 beq good
bad: inc $c800
 bne good
 inc $c801
good: inc $c802
 bne g2
 inc $c803
g2: lda $c803
 cmp #>${FRAMES}
 bne again
 lda $c802
 cmp #<${FRAMES}
 bne again
 jmp lend
again: jmp lp
ctr: .byte 0
peerc: .byte 0
wcmd: .byte $03, $11, $00, $06, $ff, $04, $00, $40, $03, $00, $00
lend:`;
}

/** The program of one device: open port 64 of `peerIp`, then the loop. */
export function loopProgram(peerIp) {
  return uciProgram([{ bytes: [3, 7, 64, 0, ...ascii(peerIp), 0] }], { stub: BASIC_STUB, post: loopPost() });
}

/** A device's result passes when it sent every frame, had no WRITE_SOCKET error and saw no counter go back. */
export function loopOk(r) {
  return r.sent === FRAMES && r.errors === 0 && r.wentBack === 0;
}

/**
 * Statistics of one device's logs over the frames [from, to): `rtt` (own counter minus the echo, in frames) and `peer` (the other
 * counter as read each frame). A step is the difference of consecutive peer counters modulo 256: 1 in steady state, 0 or 2
 * where the arrival moves across a frame start; more than 128 would be a counter that went back.
 */
export function analyzeLoop(rtt, peer, from, to) {
  const hist = (a) => a.reduce((h, v) => { h[v] = (h[v] ?? 0) + 1; return h; }, {});
  const rttW = rtt.slice(from, to), peerW = peer.slice(from, to);
  const steps = peerW.slice(1).map((v, i) => (v - peerW[i] + 256) & 255);
  return {
    frames: rttW.length, rttMin: Math.min(...rttW), rttMax: Math.max(...rttW), rttHist: hist(rttW),
    stepHist: hist(steps), maxStep: Math.max(...steps), wentBack: steps.filter((s) => s > 128).length,
  };
}

export default {
  assertions: ["A:NET-110"],
  targets: ["u64", "c64u"],
  description: "50 Hz two-way loop through port 64 between the U64 and the C64U over 60 s: errors, round trip in frames, counter steps (recorded, not bounded)",
  timeoutMs: 420000,
  async run(ctx) {
    const other = ctx.target === "u64" ? "c64u" : "u64";
    const peer = await ultimateBackend(other);
    for (const [name, host] of [[ctx.target, HOSTS[ctx.target]], [other, HOSTS[other]]]) {
      const svc = name === ctx.target ? await ctx.configGet("Network Settings", "Ultimate DMA Service") : await peer.configGet("Network Settings", "Ultimate DMA Service");
      ctx.check(`${name} (${host}) has the Ultimate DMA Service enabled`, svc === "Enabled", String(svc));
    }
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    const peerCI = await peer.configGet("C64 and Cartridge Settings", "Command Interface");
    let changedPeer = false;
    try {
      if (peerCI !== "Enabled") { await peer.configPut("C64 and Cartridge Settings", "Command Interface", "Enabled"); changedPeer = true; }
      await ctx.writemem(0xcfff, [0]);
      await peer.writemem(0xcfff, [0]); // a flag left by an earlier program would end the wait at once
      await ctx.runPrg(loopProgram(HOSTS[other]));
      await peer.runPrg((await assemble(loopProgram(HOSTS[ctx.target]))).prg);
      const done = async (dev) => (await dev.readmem(0xcfff, 1))[0] === 0xa5;
      const end = Date.now() + 120000;
      await ctx.sleep(2000);
      while (Date.now() < end && !((await done(ctx)) && (await done(peer)))) await ctx.sleep(1000);
      const result = {};
      for (const [name, dev] of [[ctx.target, ctx], [other, peer]]) {
        const rtt = [...(await dev.readmem(0x4000, FRAMES))], p = [...(await dev.readmem(0x5000, FRAMES))];
        const err = (await dev.readmem(0xc800, 4));
        result[name] = { errors: err[0] | (err[1] << 8), sent: err[2] | (err[3] << 8), ...analyzeLoop(rtt, p, 800, 2400) };
      }
      ctx.observe("loop", result);
      const ok = loopOk;
      ctx.check("60 s of a 50 Hz two-way loop through port 64 ran to the end on both devices: no WRITE_SOCKET error, the other device's counter never went back; the round trip and the arrival steps are recorded (loop)",
        ok(result[ctx.target]) && ok(result[other]), JSON.stringify(result), "NET-110");
    } finally {
      if (changedPeer) await peer.configPut("C64 and Cartridge Settings", "Command Interface", peerCI).catch(() => {});
      await peer.reset().catch(() => {});
    }
  },
};
