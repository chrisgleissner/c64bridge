// What x64sc 3.10 shows for the "VICE versus an Ultimate" statements: the CPU-port fall-off of the unused bits 6-7
// (data/memory/memory-map.md), REU DMA cost and block wrap (data/ultimate/hardware.md), the REU image size rule
// (data/ultimate/reu.md, data/gamedev/toolchain.md), the 6551 ACIA, up to eight SIDs, and the absence of the Ultimate
// features: turbo registers, UCI, Ultimate Audio and LED registers. Each program runs on the emulated C64 with interrupts
// disabled and leaves its results in RAM; the case reads them over the binary monitor (../vice.mjs).
// Nothing here uses a device.
import fs from "node:fs";
import path from "node:path";
import { runVice, startSession } from "../vice.mjs";

const hex = (b) => Buffer.from(b).toString("hex");
const lo = (n) => `$${(n & 0xff).toString(16).padStart(2, "0")}`;
const hi = (n) => `$${((n >> 8) & 0xff).toString(16).padStart(2, "0")}`;

// ---- CPU port: bits 6 and 7 as outputs, then inputs; a cascaded CIA 1 timer counts the cycles until both bits read 0.
const FALLOFF = `* = $c000
 sei
 lda #$ff
 sta $dc04
 sta $dc05
 sta $dc06
 sta $dc07
 lda #$ff
 sta $00
 lda #$f7
 sta $01
 lda $01
 sta $c200
 lda #$2f
 sta $00
 lda #$51
 sta $dc0f
 lda #$11
 sta $dc0e
 lda $01
 sta $c201
wait: lda $01
 and #$c0
 bne wait
 lda #0
 sta $dc0e
 sta $dc0f
 lda $dc05
 sta $c202
 lda $dc04
 sta $c203
 lda $dc07
 sta $c204
 lda $dc06
 sta $c205
 lda $01
 sta $c206
 lda #$2f
 sta $00
 lda #$37
 sta $01
 lda #$a5
 sta $c2ff
done: jmp done
`;

// ---- REU DMA time: one DMA of n bytes between the start of CIA 1 timer A (latch $FFFF, 1 count per cycle) and its stop.
// $CA00: timer A high and low byte after the stop. One measurement per program run.
const reuTiming = (n, cmd) => `* = $c000
 sei
 lda #$00
 sta $df02
 lda #$40
 sta $df03
 lda #$00
 sta $df04
 sta $df05
 sta $df06
 sta $df0a
 lda #${lo(n)}
 sta $df07
 lda #${hi(n)}
 sta $df08
 lda #$ff
 sta $dc04
 sta $dc05
 lda #$11
 sta $dc0e
 lda #$${cmd.toString(16)}
 sta $df01
 lda #$00
 sta $dc0e
 lda $dc05
 sta $ca00
 lda $dc04
 sta $ca01
 lda #$a5
 sta $caff
done: jmp done
`;
/** Cycles from the timer start to the stop, including a constant for the instructions around the DMA. */
const elapsed = (r) => 0xffff - ((r[0] << 8) | r[1]);

// ---- REU transfer across the end of a block: eight bytes stashed at blockEnd - 4, then read back at three places.
const wrapProgram = (bank) => {
  const dma = (c64, reu, len, cmd) => ` lda #${lo(c64)}
 sta $df02
 lda #${hi(c64)}
 sta $df03
 lda #${lo(reu)}
 sta $df04
 lda #${hi(reu)}
 sta $df05
 lda #$${(reu >> 16).toString(16).padStart(2, "0")}
 sta $df06
 lda #${lo(len)}
 sta $df07
 lda #${hi(len)}
 sta $df08
 lda #$00
 sta $df0a
 lda #$${cmd.toString(16)}
 sta $df01
`;
  const end = (bank << 16) | 0xfffc;
  return `* = $c000
 sei
 ldx #7
fill: lda pattern,x
 sta $4000,x
 dex
 bpl fill
${dma(0x4200, 0x080000, 4, 0x91)}${dma(0x4000, end, 8, 0x90)}${dma(0x4100, 0, 4, 0x91)}${dma(0x4108, end, 4, 0x91)}${dma(0x4110, 0x080000, 4, 0x91)} ldx #$1f
cp: lda $4100,x
 sta $c200,x
 dex
 bpl cp
 ldx #3
cq: lda $4200,x
 sta $c220,x
 dex
 bpl cq
 lda #$a5
 sta $c2ff
done: jmp done
pattern: .byte $a1,$a2,$a3,$a4,$a5,$a6,$a7,$a8
`;
};

// ---- REU image: first four bytes of the REU, and four bytes at the end of the configured size.
const imageProgram = (endBank) => `* = $c000
 sei
 lda #$00
 sta $df02
 lda #$41
 sta $df03
 lda #$00
 sta $df04
 sta $df05
 sta $df06
 lda #$04
 sta $df07
 lda #$00
 sta $df08
 sta $df0a
 lda #$91
 sta $df01
 lda #$04
 sta $df02
 lda #$fc
 sta $df04
 lda #$ff
 sta $df05
 lda #$${endBank.toString(16).padStart(2, "0")}
 sta $df06
 lda #$04
 sta $df07
 lda #$00
 sta $df08
 lda #$91
 sta $df01
 ldx #7
cp: lda $4100,x
 sta $c200,x
 dex
 bpl cp
 lda #$a5
 sta $c2ff
done: jmp done
`;

// ---- Unmapped Ultimate features: reads and writes of the turbo, UCI, Ultimate Audio and LED addresses.
// $C200: $D030, $D031, $D031 after a write, $D030 after a write, number of $C9 in 256 reads of $DF1D, $D037 after a write,
// $D300, $D3FD. $C300 + x: for each of $DF20 + x, the number of the four patterns $A5, $3C, $5A, $C3 that read back after being written.
const ABSENT = `* = $c000
 sei
 lda $d030
 sta $c200
 lda $d031
 sta $c201
 lda #$01
 sta $d031
 lda $d031
 sta $c202
 lda #$ff
 sta $d030
 lda $d030
 sta $c203
 ldy #$00
 sty $fb
uci: lda $df1d
 cmp #$c9
 bne notuci
 inc $fb
notuci: dey
 bne uci
 lda $fb
 sta $c204
 lda #$12
 sta $d000
 lda #$11
 sta $d037
 lda $d037
 sta $c205
 lda $d300
 sta $c206
 lda $d3fd
 sta $c207
 ldx #$00
aud: lda #$a5
 sta $df20,x
 lda $df20,x
 cmp #$a5
 bne n1
 inc $c300,x
n1: lda #$3c
 sta $df20,x
 lda $df20,x
 cmp #$3c
 bne n2
 inc $c300,x
n2: lda #$5a
 sta $df20,x
 lda $df20,x
 cmp #$5a
 bne n3
 inc $c300,x
n3: lda #$c3
 sta $df20,x
 lda $df20,x
 cmp #$c3
 bne n4
 inc $c300,x
n4: inx
 cpx #$e0
 bne aud
 lda #$a5
 sta $c2ff
done: jmp done
`;

// ---- 6551 ACIA at $DE00: status, command and control registers.
const ACIA = `* = $c000
 sei
 lda #$00
 sta $de01
 lda $de01
 sta $c200
 lda #$55
 sta $de02
 lda $de02
 sta $c201
 lda #$aa
 sta $de02
 lda $de02
 sta $c202
 lda #$55
 sta $de03
 lda $de03
 sta $c203
 lda #$aa
 sta $de03
 lda $de03
 sta $c204
 lda #$a5
 sta $c2ff
done: jmp done
`;

// ---- Eight SIDs at $D400 + $20 * n: noise on voice 3 of SID k only; OSC3 ($1B) of every SID read eight times.
// Results at $C400 + 64 * k + 8 * i + r.
const SID_BASES = Array.from({ length: 10 }, (_, i) => 0xd400 + 0x20 * i);

// For each SID in turn: noise on its voice 3 only, then eight reads of OSC3 of every SID to $C400.
const SID_MATRIX = `* = $c000
 sei
 lda #$00
 sta $fc
 lda #$c4
 sta $fd
 lda #$00
 sta $fa
kloop: ldx #$09
init: lda lo,x
 sta $fe
 lda hi,x
 sta $ff
 lda #$ff
 ldy #$0e
 sta ($fe),y
 iny
 sta ($fe),y
 lda #$00
 ldy #$12
 sta ($fe),y
 dex
 bpl init
 ldx $fa
 lda lo,x
 sta $fe
 lda hi,x
 sta $ff
 lda #$81
 ldy #$12
 sta ($fe),y
 ldy #$ff
wk: dey
 bne wk
 ldx #$00
sid: lda lo,x
 clc
 adc #$1b
 sta rd+1
 lda hi,x
 adc #$00
 sta rd+2
 lda #$08
 sta $fb
rd: lda $d41b
 ldy #$00
 sta ($fc),y
 inc $fc
 bne nc
 inc $fd
nc: ldy #$07
dl: dey
 bne dl
 dec $fb
 bne rd
 inx
 cpx #$0a
 bne sid
 inc $fa
 lda $fa
 cmp #$0a
 bne kloop
 lda #$a5
 sta $c2ff
done: jmp done
lo: .byte ${SID_BASES.map((base) => base & 0xff).join(",")}
hi: .byte ${SID_BASES.map((base) => base >> 8).join(",")}
`;

export default {
  assertions: ["A:MEM-003", "A:REU-096", "A:ULT-125", "A:ULT-126", "A:ULT-127", "A:ULT-128", "A:TCH-033", "A:TCH-034"],
  targets: ["vice"],
  description: "x64sc 3.11: CPU port bits 6-7 fall-off, REU DMA cost and block wrap and image size rule, 6551 ACIA, ten SIDs, no turbo registers, UCI, Ultimate Audio or LED registers",
  timeoutMs: 900000,
  async run(ctx) {
    const chk = (ids, key, ok, detail) => ctx.check(key, ok, detail, ids);
    // A section that throws fails the case but does not stop the sections after it.
    const section = async (label, fn) => { try { await fn(); } catch (e) { ctx.check(`${label}: ran to the end`, false, String(e?.message ?? e)); } };
    const run = async (s, src, opts) => { const { prg } = await ctx.assemble(src); return s.runProgram(prg, { entry: 0xc000, ...opts }); };

    // ------------------------------------------------------------------ MEM-003
    await section('MEM-003', async () => {

      const s = await startSession();
      try {
        await s.waitReady();
        const delays = [];
        for (let i = 0; i < 6; i++) {
          const r = await run(s, FALLOFF);
          const cycles = ((0xffff - ((r[4] << 8) | r[5])) * 65536) + (0xffff - ((r[2] << 8) | r[3]));
          delays.push({ out: r[0], first: r[1], last: r[6], cycles });
        }
        ctx.observe("cpuPortFalloff", delays);
        chk("MEM-003", "with bits 6 and 7 of $00 as outputs and $01 = $F7, $01 reads $F7 (bits 6 and 7 are 1)", delays.every((d) => (d.out & 0xc0) === 0xc0), JSON.stringify(delays.map((d) => d.out)));
        chk("MEM-003", "directly after $00 is set to $2F (bits 6 and 7 inputs), bits 6 and 7 of $01 still read 1", delays.every((d) => (d.first & 0xc0) === 0xc0), JSON.stringify(delays.map((d) => d.first)));
        chk("MEM-003", "later both bits read 0: the value falls back to 0", delays.every((d) => (d.last & 0xc0) === 0), JSON.stringify(delays.map((d) => d.last)));
        // VICE 3.10 (src/c64/c64.h: C64_CPU6510_DATA_PORT_FALL_OFF_CYCLES 350000, src/c64/c64memsc.c: plus a random 0 to a fifth of that).
        chk("MEM-003", "the delay is 350,000 to 420,000 cycles (the loop reads $01 every 8 cycles and starts a few cycles after the write)", delays.every((d) => d.cycles >= 350000 - 64 && d.cycles <= 420000 + 64), JSON.stringify(delays.map((d) => d.cycles)));
      } finally { await s.close(); }
    });

    // ------------------------------------------------------------------ REU timing, DMA stalls by the VIC
    await section('REU timing, DMA stalls by the VIC', async () => {

      const s = await startSession({ extraArgs: ["-reu", "-reusize", "512", "-pal"] });
      try {
        await s.waitReady();
        const result = {};
        for (const [label, d011] of [["screenOff", 0x0b], ["screenOn", 0x1b]]) {
          await s.poke(0xd011, [d011]);
          await s.runFor(300);
          const at = async (n, cmd) => elapsed(await run(s, reuTiming(n, cmd), { at: 0xca00, flag: 0xcaff }));
          result[label] = { stash: (await at(40000, 0x90)) - (await at(1000, 0x90)), fetch: (await at(40000, 0x91)) - (await at(1000, 0x91)) };
        }
        ctx.observe("reuTiming", { ...result, bytes: 39000 });
        const d = 39000;
        chk(["ULT-125", "TCH-034", "TCH-033"], "with the screen off, 39000 more bytes take 39000 more cycles for a stash and for a fetch: 1 cycle per byte", Math.abs(result.screenOff.stash - d) <= 1 && Math.abs(result.screenOff.fetch - d) <= 1, JSON.stringify(result.screenOff));
        // With the screen on, the VIC-II takes 40 + 3 cycles in each of the 25 bad lines of a 19656-cycle frame (1075 cycles); the DMA waits for them.
        const stolen = (x) => x - d;
        const expected = (d * 1075) / 19656;
        chk(["TCH-034", "TCH-033"], "with the screen on, the same transfers take more cycles: the cycles stolen by the VIC-II bad lines (about 1075 per 19656-cycle frame, +-50%) are added", [result.screenOn.stash, result.screenOn.fetch].every((x) => stolen(x) >= expected * 0.5 && stolen(x) <= expected * 1.5), JSON.stringify({ expected, on: result.screenOn }));
      } finally { await s.close(); }
    });

    // ------------------------------------------------------------------ REU block wrap, for each REU size
    await section('REU block wrap, for each REU size', async () => {

      const rows = {};
      for (const [size, block, bank, backed] of [[128, "128 KB", 0x01, true], [256, "512 KB", 0x07, false], [512, "512 KB", 0x07, true], [1024, "512 KB", 0x07, true], [16384, "512 KB", 0x07, true]]) {
        const s = await startSession({ extraArgs: ["-reu", "-reusize", String(size)] });
        try {
          await s.waitReady();
          const r = await run(s, wrapProgram(bank));
          rows[size] = { block, atZero: hex(r.subarray(0, 4)), head: hex(r.subarray(8, 12)), beyond: hex(r.subarray(0x10, 0x14)), beyondBefore: hex(r.subarray(0x20, 0x24)) };
        } finally { await s.close(); }
      }
      ctx.observe("reuWrap", rows);
      const ok = Object.entries(rows).every(([size, v]) => v.atZero === "a5a6a7a8" && (Number(size) === 256 || v.head === "a1a2a3a4") && (Number(size) < 1024 || v.beyond === v.beyondBefore));
      chk("ULT-125", "a stash of 8 bytes at 4 bytes before the end of the 512 KB block (128 KB block for REU size 128) puts bytes 5-8 at REU address 0-3 for the sizes 128 KB, 256 KB, 512 KB, 1 MB and 16 MB, and for 1 MB and 16 MB leaves the bytes at $080000 unchanged", ok, JSON.stringify(rows));
    });

    // ------------------------------------------------------------------ REU image size
    await section('REU image size', async () => {

      const dir = fs.mkdtempSync(path.join(ctx.workDir, "reu-"));
      const mk = (name, size) => { const f = path.join(dir, name); fs.writeFileSync(f, Buffer.alloc(size, 0xa1)); return f; };
      const files = { none: undefined, short: mk("short.img", 64 * 1024), exact: mk("exact.img", 128 * 1024), longer: mk("longer.img", 256 * 1024) };
      const out = {};
      try {
        for (const [label, file] of Object.entries(files)) {
          const s = await startSession({ extraArgs: ["-reu", "-reusize", "128", ...(file ? ["-reuimage", file] : [])] });
          try {
            await s.waitReady();
            const r = await run(s, imageProgram(0x01));
            out[label] = { first: hex(r.subarray(0, 4)), last: hex(r.subarray(4, 8)) };
          } finally { await s.close(); }
        }
        // The log message of an image of the wrong size.
        const log = await runVice(["-warp", "-logtostdout", "-sounddev", "dummy", "-reu", "-reusize", "128", "-reuimage", files.short, "-limitcycles", "3000000"]);
        out.log = /Reading REU image .*failed/i.test(log.stdout + log.stderr) ? "Reading REU image failed" : (log.stdout + log.stderr).slice(0, 300);
        const logOk = await runVice(["-warp", "-logtostdout", "-sounddev", "dummy", "-reu", "-reusize", "128", "-reuimage", files.exact, "-limitcycles", "3000000"]);
        out.logExact = /Reading REU image .*failed/i.test(logOk.stdout + logOk.stderr);
        log.cleanup(); logOk.cleanup();
        ctx.observe("reuImage", out);
        chk(["REU-096", "TCH-034", "TCH-033"], "an image of exactly the configured size (128 KB of $A1) is loaded: the first and the last four bytes of the REU read $A1", out.exact.first === "a1a1a1a1" && out.exact.last === "a1a1a1a1", JSON.stringify(out.exact));
        chk(["REU-096", "TCH-034", "TCH-033"], "an image shorter (64 KB) or longer (256 KB) than the configured size is not loaded: the REU holds what it holds without an image", out.short.first === out.none.first && out.short.last === out.none.last && out.longer.first === out.none.first && out.longer.last === out.none.last && out.none.first !== "a1a1a1a1", JSON.stringify(out));
        chk("TCH-034", "VICE logs \"Reading REU image ... failed\" for the wrong size and not for the exact size", out.log === "Reading REU image failed" && out.logExact === false, JSON.stringify({ log: out.log, logExact: out.logExact }));
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    });

    // ------------------------------------------------------------------ ACIA
    await section('ACIA', async () => {

      const s = await startSession();
      try {
        await s.waitReady();
        const off = await run(s, ACIA);
        const set = await s.setResource("Acia1Enable", 1);
        const on = await run(s, ACIA);
        const enabled = await s.resource("Acia1Enable");
        ctx.observe("acia", { off: hex(off.subarray(0, 5)), on: hex(on.subarray(0, 5)), setErr: set.err, enabled });
        chk("ULT-126", "setting the resource Acia1Enable to 1 is accepted", set.err === 0 && enabled === 1, `${set.err} ${enabled}`);
        chk("ULT-126", "with Acia1Enable 1, the command register $DE02 and the control register $DE03 read back what was written ($55 and $AA) and the status register $DE01 reads the transmit-empty bit (bit 4)", on[1] === 0x55 && on[2] === 0xaa && on[3] === 0x55 && on[4] === 0xaa && (on[0] & 0x10) === 0x10, hex(on.subarray(0, 5)));
        chk("ULT-126", "with Acia1Enable 0, the same writes are not read back (the area does not hold the registers)", !(off[1] === 0x55 && off[2] === 0xaa && off[3] === 0x55 && off[4] === 0xaa), hex(off.subarray(0, 5)));
      } finally { await s.close(); }
    });

    // ------------------------------------------------------------------ ten SIDs
    await section('ten SIDs', async () => {

      // The dummy sound device does not clock the SID between register writes (OSC3 stays constant); the dump device does.
      const s = await startSession({ extraArgs: ["-sounddev", "dump", "-soundarg", path.join(ctx.workDir, `sid-${process.pid}.dump`)] });
      try {
        await s.waitReady();
        const set9 = await s.setResource("SidStereo", 9);
        const addrErrs = [];
        for (let i = 2; i <= 10; i++) addrErrs.push((await s.setResource(`Sid${i}AddressStart`, SID_BASES[i - 1])).err);
        const set10 = await s.setResource("SidStereo", 10);
        const stereo = await s.resource("SidStereo");
        const addrs = [];
        for (let i = 2; i <= 10; i++) addrs.push(await s.resource(`Sid${i}AddressStart`));
        const r = await run(s, SID_MATRIX, { at: 0xc400, length: 800, flag: 0xc2ff });
        const matrix = [];
        for (let k = 0; k < 10; k++) {
          const row = [];
          for (let i = 0; i < 10; i++) { const v = [...r.subarray(80 * k + 8 * i, 80 * k + 8 * i + 8)]; row.push({ constant: v.every((x) => x === v[0]), first: v[0] }); }
          matrix.push(row);
        }
        ctx.observe("sids", { set9: set9.err, addrErrs, set10: set10.err, stereo, addrs, varying: matrix.map((row) => row.map((c) => (c.constant ? "." : "v")).join("")) });
        chk("ULT-127", "SidStereo 9 (ten SIDs) is accepted, SidStereo 10 is refused and the value stays 9", set9.err === 0 && set10.err !== 0 && stereo === 9, JSON.stringify({ set9: set9.err, set10: set10.err, stereo }));
        chk("ULT-127", "Sid2AddressStart to Sid10AddressStart accept $D420, $D440 ... $D520 and read them back", addrErrs.every((e) => e === 0) && addrs.every((a, n) => a === SID_BASES[n + 1]), JSON.stringify({ addrErrs, addrs }));
        chk("ULT-127", "with noise on voice 3 of one SID at a time, only that SID's OSC3 register ($1B) varies, for each of the ten SIDs at its own address (none mirrors another)", matrix.every((row, k) => row.every((c, i) => (i === k) === !c.constant)), matrix.map((row) => row.map((c) => (c.constant ? "." : "v")).join("")).join(" "));
      } finally { await s.close(); }
    });

    // ------------------------------------------------------------------ absent Ultimate features
    await section('absent Ultimate features', async () => {

      const s = await startSession();
      try {
        await s.waitReady();
        const r = await run(s, ABSENT, { length: 0x200 });
        const readBack = [...(await s.peek(0xc300, 0xe0))];
        ctx.observe("absentFeatures", { d030: r[0], d031: r[1], d031AfterWrite: r[2], d030AfterWrite: r[3], df1dC9Count: r[4], d037AfterWrite: r[5], d300: r[6], d3fd: r[7], patternsReadBack: Math.max(...readBack), addressesWithAny: readBack.filter((x) => x > 0).length });
        chk("TCH-034", "$D030 and $D031 read $FF, also after writing $FF and $01 to them (no turbo registers)", r[0] === 0xff && r[1] === 0xff && r[2] === 0xff && r[3] === 0xff, hex(r.subarray(0, 4)));
        chk("TCH-034", "$DF1D, the UCI identification byte of an Ultimate ($C9), is not $C9 in any of 256 reads", r[4] === 0, String(r[4]));
        chk(["ULT-128", "TCH-034"], "no address of $DF20-$DFFF reads back all four values written there in turn ($A5, $3C, $5A, $C3): a register that holds a value would; the area is open bus (the VIC-II data bus value), so the Ultimate Audio registers do not exist", Math.max(...readBack) < 4, `most patterns read back at one address: ${Math.max(...readBack)}`);
        chk("ULT-128", "$D037 reads $FF after writing $11 (no LED register), and $D300 and $D3FD read the VIC-II mirror of $D000 ($12 written) and $D03D ($FF)", r[5] === 0xff && r[6] === 0x12 && r[7] === 0xff, hex(r.subarray(5, 8)));
      } finally { await s.close(); }
    });
  },
};
