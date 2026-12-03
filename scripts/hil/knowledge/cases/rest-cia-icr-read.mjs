// Side effect of REST machine:readmem on the CIA interrupt flags (doc/hardening-behavior.md: "Reading $DC0D or $DD0D
// can clear pending interrupts of the running program (inferred, not confirmed on hardware)"; audit tool-2 TOOL-740).
// A program runs 50 rounds: it starts CIA 2 timer A in one-shot mode (underflow after about 1 ms, interrupts masked),
// waits about 100 ms and then reads $DD0D bit 0, so the flag is pending for about 99 ms of every round. The host
// reads $DD0D over REST every 20 ms during one run and $DD00 during two control runs. A REST read that clears the
// flag makes the program miss the underflow of that round.
import { BASIC_STUB } from "../device.mjs";

// $C000 = rounds in which the program saw the flag, $C002 = rounds done.
const program = `${BASIC_STUB}
start: sei
 lda #0
 sta $c0ff
 sta $c000
 sta $c002
 lda #$7f
 sta $dd0d
round: lda $dd0d
 lda #<1000
 sta $dd04
 lda #>1000
 sta $dd05
 lda #$19
 sta $dd0e
 ldx #78
wo: ldy #0
wi: dey
 bne wi
 dex
 bne wo
 lda $dd0d
 and #1
 beq miss
 inc $c000
miss: inc $c002
 lda $c002
 cmp #50
 bne round
 lda #$a5
 sta $c0ff
hang: jmp hang
`;

export default {
  // REST-128 is the measured side effect; TOOL-740 (the tools skip or refuse $D000-$DFFF) is C64 Bridge design based on it.
  assertions: ["A:REST-128"],
  targets: ["u64", "c64u"],
  description: "REST readmem of $DD0D while a program waits on a pending CIA 2 timer A flag: rounds that still see the flag, with $DD0D vs $DD00 reads",
  timeoutMs: 120000,
  async run(ctx) {
    const runs = {};
    for (const [label, addr] of [["readsDD00", 0xdd00], ["readsDD0D", 0xdd0d], ["readsDD00again", 0xdd00]]) {
      await ctx.runPrg(program);
      await ctx.sleep(1000);
      let reads = 0;
      for (let i = 0; i < 100; i++) {
        const done = (await ctx.readmem(0xc0ff, 1))[0] === 0xa5;
        if (done) break;
        await ctx.readmem(addr, 1);
        reads += 1;
        await ctx.sleep(20);
      }
      await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 0, timeoutMs: 30000 });
      const m = await ctx.readmem(0xc000, 3);
      runs[label] = { roundsWithFlag: m[0], rounds: m[2], restReads: reads };
    }
    ctx.observe("runs", runs);
    const lost = runs.readsDD00.roundsWithFlag - runs.readsDD0D.roundsWithFlag;
    ctx.observe("lostWithDD0DReads", lost);
    ctx.expect("runs", "hardening-behavior.md: a REST read of $DD0D can clear a pending flag (inferred); confirmed if rounds lose their flag when $DD0D is read (control runs: 50 of 50)");
    ctx.check("control runs agree: reads of $DD00 leave the flag (REST-128)", runs.readsDD00.roundsWithFlag === 50 && runs.readsDD00again.roundsWithFlag === 50, JSON.stringify(runs));
    ctx.check("reads of $DD0D clear pending flags (REST-128)", runs.readsDD0D.roundsWithFlag < 50 && runs.readsDD0D.restReads > 0, JSON.stringify(runs.readsDD0D));
  },
};
