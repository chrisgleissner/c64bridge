// Oracles for the SID and SID file documents: extracts of pinned third-party sources, and the code that re-reads them.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const fixtureDir = path.join(root, "test/fixtures/knowledge/sound");
export const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
export const readFixture = (name) => JSON.parse(fs.readFileSync(path.join(fixtureDir, name), "utf8"));
export const VICE_SRC = process.env.C64BRIDGE_VICE_SRC ?? "/home/chris/dev/c64/vice-src/vice-3.10";

const num = (s) => Number(s.replace(/u?l*$/i, ""));

/** Facts of VICE 3.10 src/resid and src/c64/c64.h, read from the source files by pattern. */
export function extractResid(vice = VICE_SRC) {
  const f = (rel) => fs.readFileSync(path.join(vice, "src", rel), "utf8");
  const env = f("resid/envelope.cc"), sid = f("resid/sid.cc"), c64h = f("c64/c64.h");
  const table = /rate_counter_period\[\] = \{([\s\S]*?)\};/.exec(env)[1];
  const periods = [...table.matchAll(/^\s*(\d+),?\s*\/\//gm)].map((m) => Number(m[1]));
  const read19_1c = [...sid.slice(sid.indexOf("reg8 SID::read(reg8 offset)")).matchAll(/case 0x(1[9a-c]):/g)].slice(0, 4).map((m) => parseInt(m[1], 16));
  const state = sid.slice(sid.indexOf("SID::State SID::read_state()"));
  const voiceBlock = state.slice(0, state.indexOf("state.sid_register[j++] = filter.fc & 0x007"));
  const voiceRegs = [...voiceBlock.matchAll(/state\.sid_register\[j \+ (\d)\]/g)].map((m) => Number(m[1]));
  const globals = [...state.slice(state.indexOf("state.sid_register[j++] = filter.fc & 0x007")).matchAll(/state\.sid_register\[j\+\+\] = ([^;]+);/g)].slice(0, 4).map((m) => m[1].trim());
  const ttl = /databus_ttl = sid_model == MOS8580 \? (0x[0-9a-f]+) : (0x[0-9a-f]+);/.exec(sid);
  const chain = [...sid.matchAll(/voice\[(\d)\]\.set_sync_source\(&voice\[(\d)\]\)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  const pw = /pw = \(\(pw_hi << 8\) & (0x[0-9a-f]+)\)/.exec(f("resid/wave.cc"));
  return {
    ratePeriods: periods,
    readbackOffsets: read19_1c,
    voiceRegisterOffsets: voiceRegs,
    globalRegisterExpressions: globals,
    databusTtl: { mos6581: Number(ttl[2]), mos8580: Number(ttl[1]) },
    syncChain: chain,
    pulseWidthHighMask: pw[1],
    viceClocks: { pal: num(/C64_PAL_CYCLES_PER_SEC\s+(\d+)/.exec(c64h)[1]), ntsc: num(/C64_NTSC_CYCLES_PER_SEC\s+(\d+)/.exec(c64h)[1]) },
  };
}

/** The PSID loader facts of libsidplayfp: the header offsets read by PSID::readHeader and the address validity rule. */
export function parsePsidSource(text) {
  const fields = [];
  for (const m of text.matchAll(/hdr\.(\w+)\s*=\s*endian_big(16|32)\(&dataBuf\[(\d+)\]\)/g)) fields.push({ name: m[1], offset: Number(m[3]), size: Number(m[2]) / 8 });
  for (const m of text.matchAll(/hdr\.(\w+)\s*=\s*dataBuf\[(\d+)\];/g)) fields.push({ name: m[1], offset: Number(m[2]), size: 1 });
  for (const m of text.matchAll(/std::memcpy\(hdr\.(\w+),\s*&dataBuf\[(\d+)\],\s*PSID_MAXSTRLEN\)/g)) fields.push({ name: m[1], offset: Number(m[2]), size: 32 });
  return fields.sort((a, b) => a.offset - b.offset);
}

/** PSID.cpp from the complete source archive shipped in the libsidplayfp-wasm package, or null. */
export async function psidSourceFromPackage() {
  const archive = path.join(root, "node_modules/libsidplayfp-wasm/dist/complete-source.tar.gz");
  if (!fs.existsSync(archive)) return null;
  const run = promisify(execFile);
  const { stdout: listing } = await run("tar", ["-tzf", archive], { maxBuffer: 1 << 28 });
  const name = listing.split("\n").find((n) => /libsidplayfp\/src\/sidtune\/PSID\.cpp$/.test(n));
  if (!name) throw new Error("PSID.cpp is missing from the libsidplayfp-wasm source archive");
  const { stdout } = await run("tar", ["-xzOf", archive, name], { maxBuffer: 1 << 26 });
  return stdout;
}

/** Rows of the Markdown table that follows the first line matching `heading`. */
export function tableAfter(markdown, heading) {
  const lines = markdown.split("\n");
  const start = lines.findIndex((l) => heading.test(l));
  if (start < 0) throw new Error(`no line matches ${heading}`);
  const rows = [];
  let seen = false;
  for (let i = start + 1; i < lines.length; i += 1) {
    const l = lines[i].replace(/<!--.*?-->/g, "").trim();
    if (l.startsWith("|")) {
      seen = true;
      const cells = l.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      if (!cells.every((c) => /^-+$/.test(c))) rows.push(cells);
    } else if (seen) break;
  }
  return rows.slice(1);
}
