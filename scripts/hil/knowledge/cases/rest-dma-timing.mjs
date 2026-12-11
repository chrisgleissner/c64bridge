// Cost of REST memory access: request durations seen by the host (PUT and POST writemem), update rates of the request
// sequences used to move one LED or write a LED frame, and the stall of the C64 CPU caused by REST reads
// (data/ultimate/hardware.md "Writing LEDs"; data/ultimate/upic.md "Host REST access stalls the CPU through DMA").
// All memory requests go to RAM at $C100-$C1FF; no LED register is written.
// Stall measurement: a program at the top turbo speed (CIA 2 timer A, continuous, 1 tick = 1 us) polls the timer and sums
// the time between polls. A poll gap of STALL_US or more counts as a stall. Without REST traffic the gaps stay near the
// cost of one poll loop (a few microseconds); with REST reads every stall is one DMA.
import { BASIC_STUB } from "../device.mjs";

export const STALL_US = 32;
export const MEASURE_HI = 0xe0; // the measuring phase ends when the summed time reaches $E0 * 65536 us = 14.7 s
export const WAIT_HI = 0x5c; // the forced 1 MHz window of a started program ends before $5C * 65536 us = 6.0 s

/** The stall program. The result block at $C000: count (2), maximum gap (2), summed time (3), flag $C0FF = $A5. */
export const stallProgram = () => `${BASIC_STUB}
prevlo = $f0
prevhi = $f1
tot = $f2
cnt = $f5
mx = $f7
c8 = $e0
c16 = $e2
gi = $e4
dlo = $f9
dhi = $fa
thi = $fb
curlo = $fc
curhi = $fd
start: sei
 lda #$7f
 sta $dd0d
 lda #0
 sta $c0ff
 sta $c0fe
 lda $d011
 and #$ef
 sta $d011
 lda #$8f
 sta $d031
 lda #0
 sta $dd0e
 lda #$ff
 sta $dd04
 sta $dd05
 lda #$11
 sta $dd0e
 jsr rd
 sta prevlo
 stx prevhi
 jsr zero
wait: jsr step
 lda tot+2
 cmp #$${WAIT_HI.toString(16)}
 bcc wait
 jsr zero
 lda #1
 sta $c0fe
meas: jsr step
 lda tot+2
 cmp #$${MEASURE_HI.toString(16)}
 bcc meas
 lda cnt
 sta $c000
 lda cnt+1
 sta $c001
 lda mx
 sta $c002
 lda mx+1
 sta $c003
 lda tot
 sta $c004
 lda tot+1
 sta $c005
 lda tot+2
 sta $c006
 lda c8
 sta $c008
 lda c8+1
 sta $c009
 lda c16
 sta $c00a
 lda c16+1
 sta $c00b
 lda #0
 sta $d031
 lda $d011
 ora #$10
 sta $d011
 lda #$a5
 sta $c0ff
hang: jmp hang

zero: lda #0
 sta tot
 sta tot+1
 sta tot+2
 sta cnt
 sta cnt+1
 sta mx
 sta mx+1
 sta c8
 sta c8+1
 sta c16
 sta c16+1
 sta gi
 rts

rd: lda $dd05
 sta thi
 lda $dd04
 ldx $dd05
 cpx thi
 bne rd
 rts

step: jsr rd
 sta curlo
 stx curhi
 sec
 lda prevlo
 sbc curlo
 sta dlo
 lda prevhi
 sbc curhi
 sta dhi
 lda curlo
 sta prevlo
 lda curhi
 sta prevhi
 clc
 lda tot
 adc dlo
 sta tot
 lda tot+1
 adc dhi
 sta tot+1
 bcc nc
 inc tot+2
nc: lda dhi
 cmp mx+1
 bcc nomx
 bne setmx
 lda dlo
 cmp mx
 bcc nomx
setmx: lda dlo
 sta mx
 lda dhi
 sta mx+1
nomx: lda dhi
 bne e8
 lda dlo
 cmp #8
 bcc noev
e8: inc c8
 bne k8
 inc c8+1
k8: lda dhi
 bne e16
 lda dlo
 cmp #16
 bcc noev
e16: inc c16
 bne k16
 inc c16+1
k16: ldy gi
 cpy #80
 bcs k16b
 lda dlo
 sta $c100,y
 iny
 lda dhi
 sta $c100,y
 iny
 sty gi
k16b: lda dhi
 bne ev
 lda dlo
 cmp #${STALL_US}
 bcc noev
ev: inc cnt
 bne noev
 inc cnt+1
noev: rts
`;

/** ULT-112: 600 sequences of three colour bytes and a latch byte, written to RAM at 1 MHz; elapsed microseconds at $C000/$C001. */
export const SEQUENCES = 600;
export const loopProgram = () => `${BASIC_STUB}
thi = $fb
start: sei
 lda #$7f
 sta $dd0d
 lda #0
 sta $c0ff
 sta $d031
 sta $dd0e
 lda #$ff
 sta $dd04
 sta $dd05
 lda #$11
 sta $dd0e
 jsr rd
 sta $c000
 stx $c001
 lda #3
 sta $fc
o: ldx #${SEQUENCES / 3}
i: lda #0
 sta $c100
 sta $c101
 sta $c102
 sta $c1ff
 dex
 bne i
 dec $fc
 bne o
 jsr rd
 sta $c002
 stx $c003
 lda #$a5
 sta $c0ff
hang: jmp hang
rd: lda $dd05
 sta thi
 lda $dd04
 ldx $dd05
 cpx thi
 bne rd
 rts
`;

/** Microseconds of the loop from the two timer readings (the timer counts down, 16 bit). */
export const loopMicroseconds = (m) => ((m[0] | (m[1] << 8)) - (m[2] | (m[3] << 8))) & 0xffff;

/** Decode the result block of stallProgram. */
export function decodeStall(m) {
  return { gapsUs: Array.from({ length: Math.min(40, (m[10] | (m[11] << 8))) }, (_, i) => m[0x100 + 2 * i] | (m[0x101 + 2 * i] << 8)), gaps8: m[8] | (m[9] << 8), gaps16: m[10] | (m[11] << 8), stalls: m[0] | (m[1] << 8), maxGapUs: m[2] | (m[3] << 8), totalUs: m[4] | (m[5] << 8) | (m[6] << 16), done: m[0xff] === 0xa5 };
}

export const median = (xs) => { const a = [...xs].sort((x, y) => x - y); return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2; };
const hexOf = (n) => n.toString(16).padStart(2, "0");
/** Query value of a `data` parameter: bytes as hex digits. */
export const hexData = (bytes) => Buffer.from(bytes).toString("hex");

export default {
  assertions: ["A:ULT-111", "A:ULT-112", "A:UPIC-080", "A:ULT-183"],
  targets: ["c64u"],
  description: "REST memory access: request durations, update rates of the LED request sequences (RAM target), and the CPU stalls of REST reads",
  timeoutMs: 240000,
  async run(ctx) {
    await ctx.configSet("U64 Specific Settings", "Turbo Control", "C64U Turbo Registers");
    const base = "/v1/machine:writemem?address=c100";
    const put = (bytes, addr = 0xc100) => ctx.rest("PUT", `/v1/machine:writemem?address=${addr.toString(16)}&data=${hexData(bytes)}`);
    const post = (n) => ctx.rest("POST", base, { body: Buffer.alloc(n, 0), headers: { "Content-Type": "application/octet-stream" } });
    const timed = async (fn, count) => {
      const ms = [];
      for (let i = 0; i < count; i++) { const t = performance.now(); const r = await fn(); if (r.status !== 200) throw new Error(`HTTP ${r.status}`); ms.push(performance.now() - t); }
      return ms;
    };
    // Warm-up requests first; then 25 of each kind.
    await timed(() => put([0]), 3);
    const durations = { put1: await timed(() => put([0]), 25), put6: await timed(() => put(new Array(6).fill(0)), 25) };
    for (const n of [6, 252, 1000]) durations[`post${n}`] = await timed(() => post(n), 25);
    const med = Object.fromEntries(Object.entries(durations).map(([k, v]) => [k, +median(v).toFixed(1)]));
    ctx.observe("requestMs", { median: med, min: Object.fromEntries(Object.entries(durations).map(([k, v]) => [k, +Math.min(...v).toFixed(1)])), max: Object.fromEntries(Object.entries(durations).map(([k, v]) => [k, +Math.max(...v).toFixed(1)])) });
    const rate = async (sequence, seconds = 3) => {
      let n = 0;
      const t0 = performance.now();
      while (performance.now() - t0 < seconds * 1000) { await sequence(); n++; }
      return +(n / ((performance.now() - t0) / 1000)).toFixed(1);
    };
    const rates = {
      oneLed: await rate(async () => { await put(new Array(6).fill(0), 0xc100); await put([0], 0xc1ff); }),
      frame252: await rate(async () => { await put(new Array(252).fill(0), 0xc100); await put([0], 0xc1fe); await put([0], 0xc1ff); }),
    };
    ctx.observe("updatesPerSecond", rates);
    ctx.artifact("rest-timing.json", { durations, rates });
    ctx.expect("requests", "see the served ULT-111 and ULT-112 figures");
    // Stall of the CPU: run the program twice, once without and once with REST reads during the measuring phase.
    const runStall = async (withReads) => {
      await ctx.writemem(0xc0ff, [0]);
      await ctx.runPrg(stallProgram());
      let reads = 0;
      if (withReads) {
        // The status poll after the reads starts 3.5 s later, after the phase ended. Poll the flag at $C0FE until the measuring phase has begun; that read and 24 more (0.5 s apart) fall inside it.
        const end = Date.now() + 40000;
        for (;;) {
          const b = (await ctx.readmem(0xc0fe, 1))[0];
          if (b === 1) { reads = 1; break; }
          if (Date.now() > end) throw new Error("measuring phase did not start");
          await ctx.sleep(200);
        }
        for (; reads < 25; reads++) { await ctx.sleep(500); await ctx.readmem(0xc0fe, 1); }
      }
      await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: withReads ? 3500 : 23000, timeoutMs: 60000, intervalMs: 500 });
      return { reads, ...decodeStall(await ctx.readmem(0xc000, 0x200)) };
    };
    const idle = await runStall(false);
    const loaded = await runStall(true);
    ctx.observe("stalls", { idle, loaded, thresholdUs: STALL_US });
    await ctx.writemem(0xc0ff, [0]);
    await ctx.runPrg(loopProgram());
    await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 2500, timeoutMs: 20000 });
    const loopUs = loopMicroseconds(await ctx.readmem(0xc000, 4));
    const loopJiffies = +(loopUs / 19656).toFixed(2);
    ctx.observe("loop600", { us: loopUs, jiffies: loopJiffies });
    ctx.check("the stall program completed its measuring phase", idle.done && loaded.done && idle.totalUs >= MEASURE_HI * 65536 && loaded.totalUs >= MEASURE_HI * 65536, JSON.stringify({ idle, loaded }));
    // Request durations depend on the host and the LAN: each median must lie within 25 percent of the served value (observed
    // medians 15.0 to 16.6 ms and 194 to 197 ms; single requests 12 to 30 ms and 189 to 215 ms).
    const near = (v, c, f) => Math.abs(v / c - 1) <= f;
    ctx.check("a PUT writemem takes about 15 ms (median of 25)", near(med.put1, 15, 0.25) && near(med.put6, 15, 0.25), JSON.stringify(med), "ULT-111");
    const posts = [med.post6, med.post252, med.post1000];
    ctx.check("a POST writemem takes about 195 ms whatever the body size (6, 252, 1000 bytes; medians within 10 percent of each other)", posts.every((v) => near(v, 195, 0.25)) && Math.max(...posts) / Math.min(...posts) <= 1.1, JSON.stringify(med), "ULT-111");
    // Update rate is the inverse of the summed request times: 20 percent around the served rates.
    ctx.check("two PUT requests per update (6 bytes, latch) run about 30 times per second, three (252 bytes, two single bytes) about 12", near(rates.oneLed, 30, 0.2) && near(rates.frame252, 12, 0.2), JSON.stringify(rates), "ULT-112");
    // Stalls: the poll loop itself leaves gaps of up to 8 us (a CIA read costs about one PHI2 cycle; two runs: 8 us), so a REST
    // stall is a gap of 16 us or more. Each read is one DMA: at least one such gap per read; at most two per read.
    // The poll loop itself leaves gaps of up to 8 us (a CIA read costs about one PHI2 cycle). A REST stall is a gap of 16 us or
    // more, twice that bound. Each REST read is one DMA, so there is at least one such gap per read; the count above that
    // (an earlier run with three status polls inside the phase: 28 gaps for 25 reads plus 3 polls) and the longest gap are recorded, not checked.
    ctx.check("without REST traffic no poll gap reaches 16 us", idle.gaps16 === 0 && idle.maxGapUs < 16, JSON.stringify(idle), ["UPIC-080", "ULT-183"]);
    ctx.check("with REST reads there is at least one gap of 16 us or more per read", loaded.gaps16 >= loaded.reads, JSON.stringify(loaded), ["UPIC-080", "ULT-111", "ULT-183"]);
    // 600 sequences take 0.7 jiffy; the served "at most 4 jiffies" bound has the whole figure far below it.
    ctx.check("600 colour-plus-latch sequences written to RAM take at most 4 jiffies", loopJiffies > 0 && loopJiffies <= 4, JSON.stringify({ loopUs, loopJiffies }), "ULT-112");
  },
};
