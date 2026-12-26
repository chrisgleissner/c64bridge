// SID reads of write-only and unused registers and the noise lock-up (data/sound/sid-spec.md SID-025 bus decay,
// SID-027 reads of $D41D-$D41F, SID-054 noise combined with another waveform). Runs on whatever chip answers at
// $D400 (the SID configuration is recorded, never changed), at 1 MHz (Turbo Control Off for the run).
import { BASIC_STUB } from "../device.mjs";

// About 1000 cycles; about 330,000 cycles (256 x 256 x 5).
const DELAYS = `w1k: ldy #199
w1kl: dey
 bne w1kl
 rts
w330k: ldx #0
 ldy #0
w330l: dey
 bne w330l
 dex
 bne w330l
 rts
`;

const program = `${BASIC_STUB}
start: sei
 lda #0
 sta $c0ff
 lda #$0f
 sta $d418
 lda $d41d
 sta $c000
 lda $d41e
 sta $c003
 lda $d41f
 sta $c004
 jsr w1k
 jsr w1k
 lda $d41d
 sta $c001
 ldx #6
s27: txa
 pha
 jsr w330k
 pla
 tax
 dex
 bne s27
 lda $d41d
 sta $c002
 lda #0
 sta $d418
; SID-025: write $FF to $D404, read $D400 at once, then every ~1000 cycles (64 reads), then every ~330,000 cycles (8 reads)
 lda #$ff
 sta $d404
 lda $d400
 sta $c010
 ldx #0
s25a: jsr w1k
 lda $d400
 sta $c011,x
 inx
 cpx #64
 bne s25a
 ldx #0
s25b: txa
 pha
 jsr w330k
 pla
 tax
 lda $d400
 sta $c060,x
 inx
 cpx #8
 bne s25b
 lda #0
 sta $d404
; SID-054: voice 3 noise+triangle at $1000, 256 reads of OSC3; then TEST, then noise alone, 256 reads
 lda #0
 sta $d40e
 lda #$10
 sta $d40f
 lda #$90
 sta $d412
 ldx #0
s54a: lda $d41b
 sta $c100,x
 jsr w1k
 inx
 bne s54a
 lda #$08
 sta $d412
 jsr w1k
 lda #$80
 sta $d412
 ldx #0
s54b: lda $d41b
 sta $c200,x
 jsr w1k
 inx
 bne s54b
 lda #0
 sta $d412
 lda #$a5
 sta $c0ff
hang: jmp hang
${DELAYS}`;

export default {
  // The measured counterparts of the reSID-based SID-025 and SID-054 are SID-025b and SID-054b. x64sc 3.11 with default
  // settings (reSID, 8580) holds $D400 for more than 0.39 M cycles and reads $00 by 0.73 M, the 8580 bus fade of reSID.
  assertions: ["A:SID-025b", "A:SID-027", "A:SID-054b"],
  targets: ["u64", "c64u", "vice"],
  needs: ["config:U64 Specific Settings"],
  description: "SID: $D41D-$D41F after writing $0F to $D418; $D400 after writing $FF to $D404 over ~2.7 s; OSC3 with noise+triangle, then after TEST",
  timeoutMs: 120000,
  async run(ctx) {
    if (ctx.hw) {
      const cats = (await ctx.rest("GET", "/v1/configs")).json?.categories ?? [];
      const sidCfg = {};
      for (const c of cats.filter((x) => /SID/i.test(x))) sidCfg[c] = (await ctx.rest("GET", `/v1/configs/${encodeURIComponent(c)}`)).json?.[c];
      ctx.observe("sidConfiguration", sidCfg);
      await ctx.configSet("U64 Specific Settings", "Turbo Control", "Off");
    }
    await ctx.runPrg(program);
    await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 5000, timeoutMs: 30000 });
    const m = await ctx.readmem(0xc000, 0x300);
    const h = (v) => v.toString(16).padStart(2, "0");
    const fast = [...m.subarray(0x11, 0x51)], slow = [...m.subarray(0x60, 0x68)];
    const firstZero = (arr) => arr.findIndex((v) => v === 0);
    const distinct = (a) => new Set(a).size;
    const osc1 = [...m.subarray(0x100, 0x200)], osc2 = [...m.subarray(0x200, 0x300)];
    ctx.observe("sid027", { d41d: [m[0], m[1], m[2]].map(h).join(" ") + " (at once, ~2 ms, ~2 s)", d41e: h(m[3]), d41f: h(m[4]) });
    ctx.observe("sid025", {
      atOnce: h(m[0x10]), every1000Cycles: fast.map(h).join(""), every330kCycles: slow.map(h).join(" "),
      firstZero: firstZero(fast) >= 0 ? `~${(firstZero(fast) + 1) * 1000} cycles` : firstZero(slow) >= 0 ? `~${66000 + (firstZero(slow) + 1) * 330000} cycles` : "not within ~2.7 M cycles",
    });
    ctx.observe("sid054", { noiseTriangleDistinct: distinct(osc1), noiseTriangleLast16: osc1.slice(-16).map(h).join(""), afterTestNoiseDistinct: distinct(osc2), afterTestFirst16: osc2.slice(0, 16).map(h).join("") });
    ctx.expect("sid027", "MAP64: $FF; reSID: last bus value ($0F) then fading to $00; not verified on hardware");
    ctx.expect("sid025", "SID-025b: U64 ea0ec543 fades to $00 within about 7,000 cycles; VICE 3.11 with its default 8580 reads $00 between 0.39 M and 0.73 M cycles (reSID model: ~7,400 cycles on a 6581, ~660,000 on an 8580)");
    ctx.expect("sid054", "SID-054b: noise + triangle locks OSC3 at $00; after TEST noise moves again (U64 and C64U)");
    const fz = firstZero(fast);
    if (ctx.target === "u64") {
      ctx.check("U64 UltiSID: $D400 fades to $00 within about 10,000 cycles", m[0x10] !== 0 && fz >= 0 && fz < 10, `at once ${h(m[0x10])}, first $00 after ~${(fz + 1) * 1000} cycles`, "SID-025b");
      ctx.check("U64 UltiSID: $D41D reads $0F at once, $0E after 2 ms, $00 after 2 s", m[0] === 0x0f && m[1] === 0x0e && m[2] === 0x00, [m[0], m[1], m[2]].map(h).join(" "), "SID-027");
    } else if (ctx.target === "vice") {
      ctx.check("VICE: $D400 holds $FF past ~0.39 M cycles and reads $00 from ~0.73 M cycles", [m[0x10], ...fast, slow[0]].every((v) => v === 0xff) && slow.slice(1).every((v) => v === 0), `at once ${h(m[0x10])}, ${fast.map(h).join("")} / ${slow.map(h).join(" ")}`, "SID-025b");
      ctx.notApplicable("SID-027", "stated for U64 ea0ec543 only; the VICE values are recorded (sid027)");
    } else {
      ctx.notApplicable(["SID-025b", "SID-027"], "on the C64U four chips (two UltiSIDs, two ARMSIDs) answer at $D400, so the readback is not comparable");
    }
    if (ctx.hw) ctx.check("OSC3 stays $00 with noise + triangle; noise moves again after TEST", osc1.every((v) => v === 0) && distinct(osc2) > 50, `${distinct(osc1)} distinct (${osc1.slice(-4).map(h).join("")}), after TEST ${distinct(osc2)} distinct`, "SID-054b");
    else ctx.notApplicable("SID-054b", "stated for U64 and C64U; the VICE values are recorded (sid054)");
  },
};
