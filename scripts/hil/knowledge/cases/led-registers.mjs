// LED register window, the part observable without a camera (data/ultimate/hardware.md "Case light and keyboard
// LEDs", "Writing LEDs" and the read-back sentence; table row "LED registers for programs"). The case writes no LED
// colour: it reads $D037 and $D200-$D3FF from the CPU and over REST before and after `$D037` = `$11`, with $D000/$D001
// set to marker values so a VIC mirror is recognisable, and records the LED configuration.
import { BASIC_STUB } from "../device.mjs";

const reads = (src, dst, n) => Array.from({ length: n }, (_, i) => ` lda $${(src + i).toString(16)}\n sta $${(dst + i).toString(16)}`).join("\n");

const program = `${BASIC_STUB}
start: sei
 lda #0
 sta $c0ff
 lda #$12
 sta $d000
 lda #$34
 sta $d001
${reads(0xd037, 0xc000, 1)}
${reads(0xd200, 0xc010, 4)}
${reads(0xd300, 0xc014, 4)}
${reads(0xd3fd, 0xc018, 3)}
 lda #$11
 sta $d037
${reads(0xd037, 0xc001, 1)}
${reads(0xd200, 0xc020, 4)}
${reads(0xd300, 0xc024, 4)}
${reads(0xd3fd, 0xc028, 3)}
 lda #$00
 sta $d037
${reads(0xd037, 0xc002, 1)}
${reads(0xd200, 0xc030, 4)}
 lda #$11
 sta $d037
 lda #$a5
 sta $c0ff
hang: jmp hang
`;

export default {
  assertions: ["A:ULT-011", "A:ULT-105", "A:ULT-114", "A:ULT-180"],
  targets: ["u64", "c64u"],
  description: "LED window: $D037 and $D200-$D3FF read by the CPU and over REST before and after $D037=$11 (no LED colour written)",
  timeoutMs: 60000,
  async run(ctx) {
    const hx = (b) => Buffer.from(b).toString("hex");
    const cfg = {};
    for (const cat of ["LED Strip Settings", "Keyboard Lighting"]) {
      const r = await ctx.rest("GET", `/v1/configs/${encodeURIComponent(cat)}`);
      cfg[cat] = r.status === 200 ? r.json[cat]?.["LedStrip Mode"] : `HTTP ${r.status}`;
    }
    ctx.observe("ledStripMode", cfg);
    await ctx.runPrg(program);
    await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 20000 });
    const m = await ctx.readmem(0xc000, 0x40);
    const cpu = {
      d037: { before: hx([m[0]]), afterWrite11: hx([m[1]]), afterWrite00: hx([m[2]]) },
      before: { d200: hx(m.subarray(0x10, 0x14)), d300: hx(m.subarray(0x14, 0x18)), d3fd: hx(m.subarray(0x18, 0x1b)) },
      d037is11: { d200: hx(m.subarray(0x20, 0x24)), d300: hx(m.subarray(0x24, 0x28)), d3fd: hx(m.subarray(0x28, 0x2b)) },
      d037is00: { d200: hx(m.subarray(0x30, 0x34)) },
    };
    ctx.observe("cpu", cpu);
    // The program ends with $D037 = $11. REST DMA reads, then a REST write of $00 and the reads again.
    const restRead = async () => ({ d037: hx(await ctx.readmem(0xd037, 1)), d200: hx(await ctx.readmem(0xd200, 4)), d300: hx(await ctx.readmem(0xd300, 4)) });
    const rest11 = await restRead();
    await ctx.writemem(0xd037, [0x00]);
    const rest00 = await restRead();
    ctx.observe("rest", { afterProgramD037is11: rest11, afterRestWrite00: rest00 });
    ctx.expect("cpu", "before $D037=$11: $D200-$D3FF mirror the VIC ($D200 = $12 marker); after: reads $FF (hardware.md, measured C64U 2026-11-20)");
    // ULT-011: after a program writes $11 to $D037, $D200-$D3FF stop mirroring the VIC and read $FF (U64 and C64U).
    const ffIds = ctx.target === "c64u" ? ["ULT-011", "ULT-105", "ULT-114"] : ["ULT-011"];
    ctx.check("mirror before", cpu.before.d200.startsWith("1234") && cpu.before.d300.startsWith("1234"), `${cpu.before.d200} ${cpu.before.d300}`, ctx.target === "c64u" ? ["ULT-011", "ULT-105"] : "ULT-011");
    // The LedStrip Mode of each group goes into the detail: the documents state which modes the switch was measured in.
    const modes = Object.entries(cfg).map(([k, v]) => `${k} ${v}`).join(", ");
    ctx.check("$FF after $D037=$11", /^(ff)+$/.test(cpu.d037is11.d200 + cpu.d037is11.d300), `${cpu.d037is11.d200} ${cpu.d037is11.d300} (LedStrip Mode: ${modes})`, ffIds);
    if (ctx.target !== "c64u") {
      ctx.notApplicable(["ULT-105", "ULT-114"], "the registry states the LED window switch for the C64 Ultimate only; the reads are recorded (cpu, rest)");
    }
    // ULT-180: $D037 reads $FF before and after the writes; a write of $00 by the CPU or over REST maps the VIC mirrors back.
    ctx.check("$D037 reads $FF (CPU, before/after $11/after $00)", [cpu.d037.before, cpu.d037.afterWrite11, cpu.d037.afterWrite00].every((v) => v === "ff"), JSON.stringify(cpu.d037), "ULT-180");
    ctx.check("$D037 reads $FF over REST", rest11.d037 === "ff" && rest00.d037 === "ff", `${rest11.d037} ${rest00.d037}`, "ULT-180");
    ctx.check("CPU write $00 to $D037 maps the mirrors back", cpu.d037is00.d200.startsWith("1234"), cpu.d037is00.d200, "ULT-180");
    // ULT-105: a C64 reset clears the $D037 switch. The program runs again (it ends with $D037 = $11), then a REST
    // machine:reset; after it the marker bytes written to $D000/$D001 over REST must reappear at $D200 (VIC mirror).
    await ctx.runPrg(program);
    await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 20000 });
    const beforeReset = hx(await ctx.readmem(0xd200, 2));
    await ctx.reset();
    await ctx.sleep(3000);
    await ctx.writemem(0xd000, [0x12, 0x34]);
    const afterReset = hx(await ctx.readmem(0xd200, 2));
    ctx.observe("reset", { d200BeforeReset: beforeReset, d200AfterResetWithMarker: afterReset });
    ctx.check("a C64 reset clears the $D037 switch", beforeReset === "ffff" && afterReset === "1234", `before reset ${beforeReset}, after reset ${afterReset}`, ctx.target === "c64u" ? ["ULT-105"] : undefined);
    ctx.check("REST write $00 to $D037 maps the mirrors back", /^(ff)+$/.test(rest11.d200 + rest11.d300) && rest00.d200.startsWith("1234") && rest00.d300.startsWith("1234"), `${JSON.stringify(rest11)} -> ${JSON.stringify(rest00)}`, "ULT-180");
  },
};
