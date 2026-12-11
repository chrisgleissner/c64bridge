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

export default {
  assertions: ["A:REU-020", "A:REU-155", "A:REU-156"],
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
    const reuOff = (m) => m[0x10] === 1 && [0, 1, 2, 3].every((i) => m[i] !== [0xa5, 0x5a, 0x3c, 0xc3][i]);
    const ran = Object.entries(prohibiting).filter(([, m]) => m);
    ctx.observe("crt", { prg: hexs(asPrg), normal: hexs(asNormal), ...Object.fromEntries(Object.entries(prohibiting).map(([k, m]) => [k, m ? hexs(m) : "cartridge code did not run"])) });
    ctx.check("a cartridge type that prohibits $DFxx switches the REU off: the cartridge code finds none of the four registers holding its value (at least one type ran, every one that ran)", ran.length > 0 && ran.every(([, m]) => reuOff(m)), JSON.stringify(Object.fromEntries(Object.entries(prohibiting).map(([k, m]) => [k, m ? hexs(m) : null]))), "REU-020");
    // Leave the cartridge: a PRG start replaces it and the REU is back.
    const again = await go(() => ctx.runPrg(prg));
    ctx.check("cleanup: after a PRG start the REU answers again", readbackHeld(again), hexs(again));

    // Known content at REU offset 0 (the GeoRAM window of block 0, page 0 starts there: the REU and GeoRAM share the memory).
    const marker = Buffer.from(Array.from({ length: 16 }, (_, i) => 0xe0 ^ i));
    await ctx.writemem(0xcfff, [0]);
    await ctx.runPrg(stashProgram(marker));
    await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 20000 });
    const geo = {};
    await ctx.configSet(CAT, "RAM Expansion Unit", "GeoRAM Mode");
    for (const size of ["16 MB", "128 KB"]) {
      await ctx.configSet(CAT, "REU Size", size);
      await ctx.writemem(0xcfff, [0]);
      // The GeoRAM is the default cartridge. machine:reset keeps the cartridge that is active (a run_prg start boots another one),
      // machine:reboot starts the default cartridge (route_machine.cc).
      await ctx.rest("PUT", "/v1/machine:reboot");
      await ctx.sleep(7000);
      for (const [addr, bytes] of keyStartWrites((await assemble(geoProgram())).prg)) await ctx.writemem(addr, bytes);
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1000, timeoutMs: 20000 });
      const mem = await ctx.readmem(0xc000, 0x180);
      ctx.observe(`geoDiag${size}`, { writeRead: hexs(mem.subarray(0x150, 0x156)), windowBefore: hexs(mem.subarray(0x160, 0x170)), windowAfter: hexs(mem.subarray(0x170, 0x180)), reuMarker: hexs(marker) });
      const j = judgeGeo(mem, size);
      geo[size] = j;
      if (size === "16 MB") {
        ctx.check("GeoRAM mode replaces the REU: $DF02-$DF05 do not read back what was written", !j.readbackHeld && [0, 1, 2, 3].every((i) => mem[i] !== [0xa5, 0x5a, 0x3c, 0xc3][i]), hexs(mem.subarray(0, 4)), "REU-155");
      }
      ctx.check(`GeoRAM ${size}: the 256-byte window at $DE00 holds the marker last written to each location (first and last byte), through $DFFE/$DFFF`, JSON.stringify(j.first) === JSON.stringify(j.want) && JSON.stringify(j.last) === JSON.stringify(j.want.map((m) => m + 1)), JSON.stringify(j), "REU-155");
      ctx.check(`GeoRAM ${size}: the same locations are selected through other even/odd register pairs in $DF80-$DFFF (page at the even address, block at the odd one)`, j.alt.every((set) => set.every(([a, b], i) => a === j.want[i] && b === j.want[i] + 1)), JSON.stringify(j.alt), "REU-156");
      ctx.check(size === "16 MB" ? "GeoRAM 16 MB: block 0, 8 and 256 (page byte bits 7-6 = 01) are different blocks" : "GeoRAM 128 KB: block numbers are masked to REU Size, blocks 8 and 256 (page byte bits 7-6 = 01) alias block 0", size === "16 MB" ? new Set([j.first[0], j.first[3], j.first[4]]).size === 3 : j.first[0] === j.first[3] && j.first[3] === j.first[4], JSON.stringify(j.first), "REU-156");
    }
    // Leave the default cartridge as configured: REU enabled, rebooted.
    await ctx.configSet(CAT, "RAM Expansion Unit", "Enabled");
    await ctx.configSet(CAT, "REU Size", "16 MB");
    await ctx.rest("PUT", "/v1/machine:reboot");
    await ctx.sleep(4000);
    ctx.observe("geoRam", geo);
    ctx.expect("geoRam", "reu.md Pitfalls 6: the window at $DE00, even registers select the page, odd registers the block, masked to REU Size");
  },
};
