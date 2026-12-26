// The hardware feature lists of the game-development documents as the device reports them (read-only REST), and the joystick
// port bits on VICE:
//  GDEV-098: the sampler mapping item and the ACIA mapping item with its address / IRQ / NMI choices.
//  GDEV-135 (items only): REU Preload, REU Preload Image (default /Usb0/preload.reu) and REU Preload Offset exist. The preload at
//            firmware start needs a restart and is not run here.
//  GDEV-545: REU Size offers sizes up to 16 MB (REU of up to 16 MB).
//  GDEV-546 (items only): the REU preload items.
//  GDEV-547: several SIDs: SID Sockets Configuration, the two socket address items and UltiSID Range Split.
//  GDEV-548: a runtime palette: a palette item; (Upic pictures are measured by the upic cases).
//  GDEV-550: the REU configuration items exist on every family of the row.
//  GDEV-611: on VICE the joyport simulation device leaves bits 5-7 of $DC00 at 1.
import { BASIC_STUB } from "../device.mjs";
import { allowedValues, itemOf } from "../config-item.mjs";

export const ACIA_VALUES = ["Off", "DE00/IRQ", "DE00/NMI", "DF00/IRQ", "DF00/NMI", "DF80/IRQ", "DF80/NMI"];

/** Finds `item` in the category listings: the categories that hold it. */
/** Failures of the sampler and ACIA mapping items (GDEV-098): both exist and the ACIA offers exactly the seven values. */
export function opticalFailures(sampler, acia) {
  const f = [];
  if (!sampler) f.push("no item Map Ultimate Audio $DF20-DFFF");
  if (!acia) f.push("no item ACIA (6551) Mapping");
  else if (JSON.stringify((acia.values ?? []).map((v) => v.trim())) !== JSON.stringify(ACIA_VALUES)) f.push(`ACIA values ${JSON.stringify(acia.values)}`);
  return f;
}

/** Failures of the joystick port read (GDEV-611): bits 5-7 and the five lines read 1 when none is pressed. */
export function joystickFailures(dc00) {
  return (dc00 & 0xe0) === 0xe0 && (dc00 & 0x1f) === 0x1f ? [] : [`$DC00 = $${dc00?.toString(16)}`];
}

export function holders(all, item) {
  return Object.keys(all).filter((c) => item in all[c]);
}

/** 16 MB is the largest size of the values list "128 KB ... 16 MB" (in KB the value is a multiple, the largest comes last). */
export function reuSizeFailures(values) {
  const f = [];
  if (!values) return ["REU Size has no list of values"];
  if (!values.map((v) => v.trim()).includes("16 MB")) f.push(`REU Size values ${JSON.stringify(values)} lack 16 MB`);
  return f;
}

export const joystickProgram = `${BASIC_STUB}
start: sei
 lda #0
 sta $cfff
 sta $dc02
 lda $dc00
 sta $c000
 lda $dc01
 sta $c001
 lda #$a5
 sta $cfff
hang: jmp hang
`;

export default {
  assertions: ["A:GDEV-098", "A:GDEV-135", "A:GDEV-545", "A:GDEV-546", "A:GDEV-547", "A:GDEV-548", "A:GDEV-550", "A:GDEV-611"],
  targets: ["vice", "u64", "c64u", "u2"],
  description: "Configuration items behind the optional-device lists (sampler, ACIA, REU size and preload, SID sockets, palette) and the joystick port bits on VICE",
  timeoutMs: 120000,
  async run(ctx) {
    if (!ctx.hw) {
      // The joystick tool attaches the I/O simulation joyport device (src/c64Client.ts); no line pressed is the mask $FF.
      await ctx.joyport(2, 0xff);
      await ctx.writemem(0xcfff, [0]);
      await ctx.runPrg(joystickProgram);
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
      const r = await ctx.readmem(0xc000, 2);
      ctx.observe("dc00", r[0]);
      ctx.check("$DC00 bits 5-7 read 1 with the joyport simulation device attached, and a pressed line shows in bits 0-4", joystickFailures(r[0]).length === 0, joystickFailures(r[0]).join("; "), "GDEV-611");
      ctx.notApplicable(["GDEV-098", "GDEV-135", "GDEV-545", "GDEV-546", "GDEV-547", "GDEV-548", "GDEV-550"], "configuration items of an Ultimate");
      return;
    }
    ctx.notApplicable(["GDEV-611"], "the joystick device of the VICE runner");
    const cats = (await ctx.rest("GET", "/v1/configs")).json.categories;
    const all = {};
    for (const c of cats) {
      const r = await ctx.rest("GET", `/v1/configs/${encodeURIComponent(c)}`);
      all[c] = r.json?.[c] ?? Object.values(r.json ?? {})[0] ?? {};
    }
    const detail = async (item) => {
      const c = holders(all, item)[0];
      if (!c) return null;
      const r = await ctx.rest("GET", `/v1/configs/${encodeURIComponent(c)}/${encodeURIComponent(item)}`);
      return itemOf(r.json, c, item) ?? Object.values(Object.values(r.json ?? {})[0] ?? {})[0] ?? null;
    };
    const reuItems = ["RAM Expansion Unit", "REU Size", "REU Preload", "REU Preload Image", "REU Preload Offset"];
    const reu = Object.fromEntries(await Promise.all(reuItems.map(async (i) => [i, await detail(i)])));
    ctx.observe("reu", Object.fromEntries(Object.entries(reu).map(([k, v]) => [k, v && { values: v.values, default: v.default }])));
    const lacking = reuItems.filter((i) => !reu[i]);
    ctx.check("the REU items exist (RAM Expansion Unit, REU Size, REU Preload, REU Preload Image, REU Preload Offset)", lacking.length === 0, lacking.join(", "), ["GDEV-550", "GDEV-135", "GDEV-546"]);
    const rf = reuSizeFailures(reu["REU Size"]?.values);
    ctx.check("REU Size offers 16 MB", rf.length === 0, rf.join("; "), "GDEV-545");
    ctx.check("REU Preload Image defaults to /Usb0/preload.reu", reu["REU Preload Image"]?.default === "/Usb0/preload.reu", JSON.stringify(reu["REU Preload Image"]?.default), "GDEV-135");

    if (ctx.target === "u2") {
      ctx.notApplicable(["GDEV-098", "GDEV-547", "GDEV-548"], "the row does not list the Ultimate II family");
      return;
    }
    const sampler = await detail("Map Ultimate Audio $DF20-DFFF");
    const acia = await detail("ACIA (6551) Mapping");
    ctx.observe("optional", { sampler: sampler?.values, acia: acia?.values });
    const af = opticalFailures(sampler, acia);
    ctx.check("the sampler mapping item and the ACIA mapping item with address and IRQ / NMI choices exist", af.length === 0, af.join("; "), "GDEV-098");
    const sidItems = ["SID Socket 1 Address", "SID Socket 2 Address", "UltiSID Range Split"].filter((i) => !holders(all, i).length);
    if (!("SID Sockets Configuration" in all)) sidItems.unshift("category SID Sockets Configuration");
    ctx.check("the SID items for several SIDs exist (category SID Sockets Configuration, both socket addresses, UltiSID Range Split)", sidItems.length === 0, sidItems.join(", "), "GDEV-547");
    const palette = Object.keys(all).flatMap((c) => Object.keys(all[c]).filter((i) => /palette/i.test(i)).map((i) => `${c}/${i}`));
    ctx.observe("palette", palette);
    ctx.check("a palette item exists", palette.length > 0, JSON.stringify(palette), "GDEV-548");
  },
};
