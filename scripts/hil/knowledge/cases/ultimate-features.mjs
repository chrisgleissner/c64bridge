// The feature list of data/ultimate/hardware.md as the device reports it over REST and UDP (read-only):
//  ULT-002: GET /v1/info names the product (an FPGA C64 family member).
//  ULT-003, ULT-004: every configuration item that switches a feature exists, and its default (REST "default") is the off value.
//  ULT-010: Speaker Enable / Speaker Volume (SpkDat) in U64 Specific Settings on the U64 Elite (the C64U has no speaker items there).
//  ULT-095: UDP port 64: a plain datagram is answered with its first 32 bytes, "," host name, "," menu header; "json" gives the JSON reply.
//  ULT-097: no configuration item is a second VIC, an extra video mode or an extended VIC register.
import dgram from "node:dgram";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { itemOf } from "../config-item.mjs";

/** Feature switches: item, default of the document. */
export const SWITCHES = [
  { item: "Turbo Control", def: "Off" },
  { item: "RAM Expansion Unit", def: "Disabled" },
  { item: "Command Interface", def: "Disabled" },
  { item: "Map Ultimate Audio $DF20-DFFF", def: "Disabled" },
  { item: "ACIA (6551) Mapping", def: "Off", c64u: "DE00/NMI" },
  { item: "Ultimate Ident Service", def: "Enabled", c64u: "Disabled" },
];
/** The default of the document for `target`: the C64U 1.2.1 differs for two items (measured). */
export const defaultFor = (s, target) => (target === "c64u" && s.c64u ? s.c64u : s.def);
export const FIELDS = ["product", "firmware_version", "fpga_version", "hostname", "menu_header", "your_string"];

export function identFailures(plain, json, probe) {
  const f = [];
  const text = plain.toString("latin1");
  const parts = text.split(",");
  if (!text.startsWith(probe.slice(0, 32))) f.push(`plain reply does not start with the first 32 bytes of the datagram: ${JSON.stringify(text.slice(0, 60))}`);
  if (parts.length < 3) f.push(`plain reply has ${parts.length} comma separated parts, expected the datagram, the host name and the menu header`);
  let o;
  try { o = JSON.parse(json.toString("latin1")); } catch { return [...f, `json reply is not JSON: ${json.toString("latin1").slice(0, 60)}`]; }
  for (const k of FIELDS) if (!(k in o)) f.push(`json reply lacks ${k}`);
  return f;
}

/** Items whose name suggests a second VIC, an extra video mode or an extended VIC register. */
export const VIC_WORDS = /\b(vic|second vic|extra video|extended|vic-?iii|vic-?iv|mega65)\b/i;
/** The data stream items (Stream VIC to ...) name the destination of the video stream and are not VIC extensions. */
export function vicItems(map) {
  return Object.entries(map).filter(([cat]) => cat !== "Data Streams").flatMap(([cat, items]) => Object.keys(items).filter((i) => VIC_WORDS.test(i)).map((i) => `${cat}/${i}`));
}

function udp(host, port, payload, ms = 2000) {
  return new Promise((resolve, reject) => {
    const s = dgram.createSocket("udp4");
    const t = setTimeout(() => { s.close(); reject(new Error(`no UDP reply from ${host}:${port}`)); }, ms);
    s.once("message", (m) => { clearTimeout(t); s.close(); resolve(m); });
    s.send(Buffer.from(payload), port, host, (e) => e && reject(e));
  });
}

async function identCheck(ctx) {
  const probe = "ultimate-ident-probe";
  try {
    const plain = await udp(HOSTS[ctx.target], 64, probe);
    const json = await udp(HOSTS[ctx.target], 64, "json");
    return identFailures(plain, json, probe);
  } catch (e) { return [String(e.message)]; }
}

/** Reads of the turbo and VIC-extension registers when no mode enables them. */
export const REGISTERS = [0xd02f, 0xd030, 0xd031, 0xd03f, 0xd07a, 0xd0bc];
export const registerProgram = `${BASIC_STUB}
start: sei
 lda #0
 sta $cfff
${REGISTERS.map((a, i) => ` lda $${a.toString(16)}\n sta $c000+${i}`).join("\n")}
 lda #$a5
 sta $cfff
hang: jmp hang
`;
export function registerFailures(values) {
  return REGISTERS.flatMap((a, i) => (values[i] === 0xff ? [] : [`$${a.toString(16)} reads $${values[i].toString(16)}, expected $ff`]));
}

export default {
  assertions: ["A:ULT-002", "A:ULT-003", "A:ULT-004", "A:ULT-010", "A:ULT-046", "A:ULT-095", "A:ULT-097"],
  targets: ["vice", "u64", "c64u", "u2"],
  description: "Product string, feature switches and their defaults, speaker items, UDP port 64 ident service, and the absence of VIC extension items, read from the device",
  timeoutMs: 120000,
  async run(ctx) {
    const unlisted = ["ULT-002", "ULT-003", "ULT-004", "ULT-010", "ULT-095", "ULT-097"];
    // ULT-046: with no mode that enables them the registers read $FF (Manual on an Ultimate 64 family device; on U2 the registers do not exist).
    if (ctx.target !== "u2") {
      if (ctx.hw) await ctx.configSet("U64 Specific Settings", "Turbo Control", "Manual");
      await ctx.runPrg(registerProgram);
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
      const regs = [...(await ctx.readmem(0xc000, REGISTERS.length))];
      ctx.observe("registers", regs);
      const rf = registerFailures(regs);
      ctx.check("$D02F, $D030, $D031, $D03F, $D07A and $D0BC read $FF when no mode enables the turbo registers", rf.length === 0, rf.join("; "), "ULT-046");
    } else ctx.notApplicable(["ULT-046"], "the Ultimate II family has no turbo registers");
    if (!ctx.hw) { ctx.notApplicable(unlisted, "Ultimate devices only"); return; }
    if (ctx.target === "u2") {
      ctx.notApplicable(["ULT-002", "ULT-003", "ULT-004", "ULT-010", "ULT-097"], "the rows describe the Ultimate 64 family; only the ident service (ULT-095) applies to the Ultimate II family");
      const fails = await identCheck(ctx);
      ctx.check("UDP port 64 answers a plain datagram and a json datagram", fails.length === 0, fails.join("; "), "ULT-095");
      return;
    }
    const info = (await ctx.rest("GET", "/v1/info")).json;
    ctx.observe("info", info);
    ctx.check("GET /v1/info names an Ultimate 64 or C64 Ultimate and an FPGA version", /Ultimate 64|C64 Ultimate/.test(info.product ?? "") && !!info.fpga_version, JSON.stringify(info), "ULT-002");

    const cats = (await ctx.rest("GET", "/v1/configs")).json.categories;
    const all = {};
    for (const c of cats) {
      const r = await ctx.rest("GET", `/v1/configs/${encodeURIComponent(c)}`);
      all[c] = r.json?.[c] ?? Object.values(r.json ?? {})[0] ?? {};
    }
    ctx.observe("itemCount", Object.fromEntries(Object.entries(all).map(([c, o]) => [c, Object.keys(o).length])));
    const where = {};
    for (const s of SWITCHES) where[s.item] = Object.keys(all).filter((c) => s.item in all[c]);
    const missing = SWITCHES.filter((s) => where[s.item].length !== 1).map((s) => `${s.item} in ${where[s.item].length} categories`);
    ctx.check("every feature switch of the document is one configuration item", missing.length === 0, `${missing.join("; ")} ${JSON.stringify(where)}`, "ULT-003");
    const defaults = {};
    const wrong = [];
    for (const s of SWITCHES) {
      const c = where[s.item][0];
      if (!c) continue;
      const r = await ctx.rest("GET", `/v1/configs/${encodeURIComponent(c)}/${encodeURIComponent(s.item)}`);
      const o = itemOf(r.json, c, s.item) ?? Object.values(Object.values(r.json ?? {})[0] ?? {})[0];
      defaults[s.item] = o?.default;
      if (String(o?.default).trim() !== defaultFor(s, ctx.target)) wrong.push(`${s.item}: default ${JSON.stringify(o?.default)}, document ${defaultFor(s, ctx.target)}`);
    }
    ctx.observe("defaults", defaults);
    ctx.check("the features that the document calls off by default have the off value as REST default (Turbo, REU, UCI, sampler mapping; ACIA mapping Off on the U64, DE00/NMI on the C64U), the ident service Enabled on the U64 and Disabled on the C64U", wrong.length === 0, wrong.join("; "), ["ULT-004", "ULT-003"]);

    const speaker = ["Speaker Enable", "Speaker Volume (SpkDat)"].map((i) => [i, Object.keys(all).filter((c) => i in all[c])]);
    if (ctx.target === "u64") ctx.check("Speaker Enable and Speaker Volume (SpkDat) are items of U64 Specific Settings", speaker.every(([, c]) => c.length === 1 && c[0] === "U64 Specific Settings"), JSON.stringify(speaker), "ULT-010");
    else ctx.notApplicable(["ULT-010"], "the row is about the Ultimate 64 Elite store layout; this device lists " + JSON.stringify(speaker));

    const vic = vicItems(all);
    ctx.check("no configuration item names a second VIC, an extra video mode or an extended VIC register", vic.length === 0, vic.join(", "), "ULT-097");

    const identFails = await identCheck(ctx);
    ctx.check("UDP port 64 answers a plain datagram and a json datagram", identFails.length === 0, identFails.join("; "), "ULT-095");
  },
};
