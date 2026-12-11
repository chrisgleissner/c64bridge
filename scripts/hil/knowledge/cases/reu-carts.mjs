// REU switched off by a cartridge definition, and GeoRAM mode (data/ultimate/reu.md "Configuration" and "Pitfalls" 6).
// REU-020: the same register read-back (write $A5/$5A/$3C/$C3 to $DF02-$DF05 and read them back) runs as a PRG (REU present),
// as the code of a normal 16 KB cartridge image and as the code of a Super Games image (CRT type 8, which prohibits $DFxx:
// c64_crt.cc). REU-155/REU-156: with RAM Expansion Unit = GeoRAM Mode the REU registers are gone and the 256-byte window
// at $DE00 is selected by writes in $DF80-$DFFF (page at even addresses, block at odd ones; bits 7-6 of the page byte
// extend the block number); with REU Size 128 KB block numbers 8 and 256 alias block 0.
import { stashProgram } from "../reuLoading.mjs";
import { assemble } from "../device.mjs";
import { keyStartWrites, crtImage, geoProgram, GEO_ALT, GEO_LOCATIONS, readbackHeld, readbackPrg, readbackRom } from "../reuCarts.mjs";

const CAT = "C64 and Cartridge Settings";
const hexs = (b) => Buffer.from(b).toString("hex");

/** Expected values read back from the GeoRAM locations: the marker of the last write to each distinct location. */
export function geoExpected(blockCount) {
  const key = (l) => `${(((l.page >> 6) << 8) | l.block) % blockCount}/${l.page & 63}`;
  const last = new Map();
  for (const l of GEO_LOCATIONS) last.set(key(l), l.marker);
  return GEO_LOCATIONS.map((l) => last.get(key(l)));
}

/** Judge a GeoRAM run: mem = 256 bytes from $C000 (read-back at +0, primary reads at $C100 - $C000, alternative reads at $C120 - $C000). */
export function judgeGeo(mem, size) {
  const blockCount = size === "128 KB" ? 8 : 1024; // 16 KB blocks; 16 MB gives 1024
  const want = geoExpected(blockCount);
  const first = GEO_LOCATIONS.map((_, i) => mem[0x100 + 2 * i]);
  const last = GEO_LOCATIONS.map((_, i) => mem[0x101 + 2 * i]);
  const alt = GEO_ALT.map((_, k) => GEO_LOCATIONS.slice(0, 3).map((__, i) => [mem[0x120 + 8 * k + 2 * i], mem[0x121 + 8 * k + 2 * i]]));
  return { want, first, last, alt, readbackHeld: readbackHeld(mem), blockCount };
}

const EXPECT = [0xa5, 0x5a, 0x3c, 0xc3];
/** The cartridge code found none of the four REU registers holding its value (m[0x10] = 1: the code ran). */
export const reuOff = (m) => m[0x10] === 1 && EXPECT.every((v, i) => m[i] !== v);
/** REU-020: at least one prohibiting cartridge ran and every one that ran found the REU off. `runs` maps name to memory or null. */
export function judgeProhibit(runs) {
  const ran = Object.entries(runs).filter(([, m]) => m);
  return ran.length > 0 && ran.every(([, m]) => reuOff(m));
}
/** The GeoRAM window works: the first and last byte of every location hold the marker last written to it. */
export const windowWorks = (j) => JSON.stringify(j.first) === JSON.stringify(j.want) && JSON.stringify(j.last) === JSON.stringify(j.want.map((m) => m + 1));
/** REU-156 block masking: at 16 MB blocks 0, 8 and 256 differ; at 128 KB blocks 8 and 256 alias block 0. */
export const judgeAlias = (size, first) => (size === "16 MB" ? new Set([first[0], first[3], first[4]]).size === 3 : first[0] === first[3] && first[3] === first[4]);

/** Wait until the BASIC start screen is up again: the screen RAM shows READY. and the first cell no longer holds the marker written before. */
export async function waitReady(ctx, marker = 0x01) {
  for (let i = 0; i < 45; i++) {
    try {
      const scr = await ctx.readmem(0x0400, 1000);
      if (scr[0] !== marker && Buffer.from(scr).includes(Buffer.from([0x12, 0x05, 0x01, 0x04, 0x19, 0x2e]))) return;
    } catch { /* REST is down while the machine restarts */ }
    await ctx.sleep(1000);
  }
  throw new Error("the BASIC start screen did not come back within 45 s");
}

const reuOffRegisters = (mem) => EXPECT.every((v, i) => mem[i] !== v);

export default {
  assertions: ["A:REU-020", "A:REU-155", "A:REU-156", "A:REU-159"],
  targets: ["u64", "c64u", "u2"],
  description: "REU off under a cartridge type that prohibits $DFxx; GeoRAM mode: no REU registers, $DE00 window selected by $DF80-$DFFF, masked to REU Size",
  timeoutMs: 240000,
  async run(ctx) {
    await ctx.configSet(CAT, "RAM Expansion Unit", "Enabled");
    await ctx.configSet(CAT, "REU Size", "16 MB");
    const go = async (start) => {
      await ctx.writemem(0xcfff, [0]);
      await ctx.writemem(0xc010, [0]);
      await start();
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 15000 });
      return ctx.readmem(0xc000, 0x11);
    };
    const prg = readbackPrg();
    const runCrt = (crt) => async () => {
      const r = await ctx.rest("POST", "/v1/runners:run_crt", { body: crt, headers: { "Content-Type": "application/octet-stream" }, timeoutMs: 20000 });
      if (r.status >= 300) throw new Error(`run_crt: HTTP ${r.status} ${r.text.slice(0, 200)}`);
    };
    const rom = await readbackRom();
    const normal = crtImage({ type: 0, exrom: 0, game: 0, rom, name: "KC REU NORMAL" });
    
    const asPrg = await go(() => ctx.runPrg(prg));
    ctx.check("precondition: with the REU enabled the four registers $DF02-$DF05 read back what was written (PRG)", readbackHeld(asPrg) && asPrg[0x10] === 1, hexs(asPrg));
    const asNormal = await go(runCrt(normal));
    ctx.check("a normal 16 KB cartridge leaves the REU on: the cartridge code reads the four registers back", readbackHeld(asNormal) && asNormal[0x10] === 1, hexs(asNormal), "REU-020");
    // Cartridge types the firmware gives a prohibit of $DFxx (c64_crt.cc): Super Games (type 8) and Westermann (type 11, prohibits all I/O).
    // A cartridge whose code does not start is recorded; the verdict needs at least one that ran.
    const prohibiting = {};
    for (const [name, type] of [["superGames", 8], ["westermann", 11]]) {
      const crt = crtImage({ type, exrom: 0, game: 0, rom, name: `KC REU ${name}`.toUpperCase() });
      try { prohibiting[name] = await go(runCrt(crt)); } catch (e) { prohibiting[name] = null; ctx.observe(`${name}Error`, String(e.message)); }
    }
    const ran = Object.entries(prohibiting).filter(([, m]) => m);
    ctx.observe("crt", { prg: hexs(asPrg), normal: hexs(asNormal), ...Object.fromEntries(Object.entries(prohibiting).map(([k, m]) => [k, m ? hexs(m) : "cartridge code did not run"])) });
    ctx.check("a cartridge type that prohibits I/O ($DFxx, Westermann type 11; Super Games type 8 may not start) leaves the cartridge code with none of the four registers holding its value (at least one type ran, every one that ran); this does not tell the REU off from the whole I/O area hidden", judgeProhibit(prohibiting), JSON.stringify(Object.fromEntries(Object.entries(prohibiting).map(([k, m]) => [k, m ? hexs(m) : null]))), "REU-020");
    // Leave the cartridge: a PRG start replaces it and the REU is back.
    const again = await go(() => ctx.runPrg(prg));
    ctx.check("cleanup: after a PRG start the REU answers again", readbackHeld(again), hexs(again));

    // Known content at REU offset 0 (the GeoRAM window of block 0, page 0 starts there: the REU and GeoRAM share the memory).
    const marker = Buffer.from(Array.from({ length: 16 }, (_, i) => 0xe0 ^ i));
    await ctx.writemem(0xcfff, [0]);
    await ctx.runPrg(stashProgram(marker));
    await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 20000 });
    const geo = {};
    const origMode = await ctx.configGet(CAT, "RAM Expansion Unit"), origSize = await ctx.configGet(CAT, "REU Size");
    const prgGeo = (await assemble(geoProgram())).prg;
    // Run the GeoRAM test program by typing RUN into the BASIC screen that must be up (the program is written to $0801).
    const typeAndRun = async () => {
      for (const [addr, bytes] of keyStartWrites(prgGeo)) await ctx.writemem(addr, bytes);
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1000, timeoutMs: 20000 });
      return ctx.readmem(0xc000, 0x180);
    };
    const restart = async (how) => {
      await ctx.writemem(0x0400, [0x01]);
      if (how === "reboot") await ctx.rest("PUT", "/v1/machine:reboot"); else await ctx.reset();
      await waitReady(ctx);
    };
    try {
      await ctx.configSet(CAT, "RAM Expansion Unit", "GeoRAM Mode");
      await ctx.configSet(CAT, "REU Size", "16 MB");
      // REU-159: with GeoRAM Mode configured but no reboot, machine:reset keeps the active cartridge and a run_prg start boots another one,
      // neither has the GeoRAM: its window must not work (the positive control is the machine:reboot start below).
      await ctx.writemem(0xcfff, [0]);
      await restart("reset");
      const afterReset = await typeAndRun();
      await ctx.writemem(0xcfff, [0]);
      await ctx.runPrg(geoProgram());
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 20000 });
      const afterRunPrg = await ctx.readmem(0xc000, 0x180);
      const jr = judgeGeo(afterReset, "16 MB"), jp = judgeGeo(afterRunPrg, "16 MB");
      ctx.observe("geoNotRebooted", { afterReset: { first: jr.first, registers: hexs(afterReset.subarray(0, 4)) }, afterRunPrg: { first: jp.first, registers: hexs(afterRunPrg.subarray(0, 4)) } });
      ctx.check("GeoRAM Mode set but not rebooted: after machine:reset the GeoRAM window does not work", !windowWorks(jr), JSON.stringify(jr.first), "REU-159");
      ctx.check("GeoRAM Mode set but not rebooted: after a run_prg start the GeoRAM window does not work", !windowWorks(jp), JSON.stringify(jp.first), "REU-159");
      for (const size of ["16 MB", "128 KB"]) {
        await ctx.configSet(CAT, "REU Size", size);
        await ctx.writemem(0xcfff, [0]);
        // The GeoRAM is the default cartridge: machine:reboot starts it (route_machine.cc).
        await restart("reboot");
        const mem = await typeAndRun();
        ctx.observe(`geoDiag${size}`, { writeRead: hexs(mem.subarray(0x150, 0x156)), windowBefore: hexs(mem.subarray(0x160, 0x170)), windowAfter: hexs(mem.subarray(0x170, 0x180)), reuMarker: hexs(marker) });
        const j = judgeGeo(mem, size);
        geo[size] = j;
        if (size === "16 MB") {
          ctx.check("GeoRAM mode replaces the REU: $DF02-$DF05 do not read back what was written", !j.readbackHeld && reuOffRegisters(mem), hexs(mem.subarray(0, 4)), "REU-155");
        }
        ctx.check(`GeoRAM ${size} after machine:reboot: the 256-byte window at $DE00 holds the marker last written to each location (first and last byte), through $DFFE/$DFFF`, windowWorks(j), JSON.stringify(j), "REU-155");
        ctx.check(`GeoRAM ${size}: the same locations are selected through other even/odd register pairs in $DF80-$DFFF (page at the even address, block at the odd one)`, j.alt.every((set) => set.every(([a, b], i) => a === j.want[i] && b === j.want[i] + 1)), JSON.stringify(j.alt), "REU-156");
        ctx.check(size === "16 MB" ? "GeoRAM 16 MB: block 0, 8 and 256 (page byte bits 7-6 = 01) are different blocks" : "GeoRAM 128 KB: block numbers are masked to REU Size, blocks 8 and 256 (page byte bits 7-6 = 01) alias block 0", judgeAlias(size, j.first), JSON.stringify(j.first), "REU-156");
      }
    } finally {
      // Leave the default cartridge as it was configured at the start, rebooted, whatever happened above.
      try {
        await ctx.configSet(CAT, "RAM Expansion Unit", origMode);
        await ctx.configSet(CAT, "REU Size", origSize);
        await restart("reboot");
      } catch (e) { ctx.observe("restoreError", String(e.message)); }
    }
    ctx.observe("geoRam", geo);
    ctx.expect("geoRam", "reu.md Pitfalls 6: the window at $DE00, even registers select the page, odd registers the block, masked to REU Size");
  },
};
