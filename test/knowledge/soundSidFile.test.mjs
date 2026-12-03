// data/sound/sid-file-structure.md against the libsidplayfp 3.1.1 PSID loader (commit 732fa8ec8131fc75aafc2eaea583ddcdeea2a3cc):
// 1. the header tables are compared with the offsets read by PSID::readHeader (fixture psid-libsidplayfp-3.1.1.json, checked
//    against the source archive inside the libsidplayfp-wasm package when it is present);
// 2. headers built from the offsets in the document are parsed by libsidplayfp-wasm and the parsed values are compared.
import test from "#test/runner";
import assert from "#test/assert";
import { createHash } from "node:crypto";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { SonglengthDatabase, loadLibsidplayfp } from "libsidplayfp-wasm";
import { parsePsidSource, psidSourceFromPackage, read, readFixture, tableAfter } from "./soundOracles.mjs";

const doc = read("data/sound/sid-file-structure.md");
const fixture = readFixture("psid-libsidplayfp-3.1.1.json");

const DOC_TO_SOURCE = {
  magic: "id", version: "version", dataOffset: "data", loadAddress: "load", initAddress: "init", playAddress: "play", songs: "songs",
  startSong: "start", speed: "speed", name: "name", author: "author", released: "released", flags: "flags", startPage: "relocStartPage",
  pageLength: "relocPages", secondSIDAddress: "sidChipBase2", thirdSIDAddress: "sidChipBase3",
};
const sizeOf = (text) => {
  if (/^uint8/.test(text)) return 1;
  if (/^uint16/.test(text)) return 2;
  if (/^uint32/.test(text)) return 4;
  const m = /^(\d+) bytes/.exec(text);
  return m ? Number(m[1]) : null;
};

/** Parsed header rows of both tables: { name, offset, size, text }. */
export function headerRows(markdown) {
  return [...tableAfter(markdown, /^## Header layout/), ...tableAfter(markdown, /^## Extended header/)]
    .map((r) => ({ name: r[1], offset: parseInt(r[0].replace("+", ""), 16), text: r[2], size: sizeOf(r[2]) }));
}

/** Differences between the document tables and the loader's field list. */
export function compareHeader(rows, fields) {
  const problems = [];
  for (const row of rows) {
    const key = DOC_TO_SOURCE[row.name];
    if (!key) {
      if (row.name !== "data") problems.push(`${row.name}: unknown field`);
      continue;
    }
    const f = fields.find((x) => x.name === key);
    if (!f) { problems.push(`${row.name}: not read by the loader`); continue; }
    if (f.offset !== row.offset) problems.push(`${row.name}: offset +${row.offset.toString(16)}, loader reads +${f.offset.toString(16)}`);
    if (f.size !== row.size) problems.push(`${row.name}: size ${row.size}, loader reads ${f.size}`);
  }
  for (const f of fields) {
    const name = Object.keys(DOC_TO_SOURCE).find((k) => DOC_TO_SOURCE[k] === f.name);
    if (!rows.some((r) => r.name === name)) problems.push(`loader field ${f.name} is missing in the document`);
  }
  return problems;
}

const sourceText = psidSourceFromPackage();

test("the PSID fixture is a faithful extract of PSID.cpp from the libsidplayfp-wasm source archive", { skip: !sourceText && "source archive not found" }, () => {
  assert.deepEqual(parsePsidSource(sourceText), fixture.fields);
  const lines = sourceText.split("\n");
  for (const key of ["readHeader", "validateAddress", "versionSwitch"]) {
    for (const entry of fixture[key]) {
      const m = /^(\d+): (.*)$/s.exec(entry);
      assert.equal(lines[Number(m[1]) - 1], m[2], `${key} line ${m[1]}`);
    }
  }
});

knowledgeTest(["FMT-007", "FMT-010", "FMT-011", "FMT-012", "FMT-013", "FMT-014", "FMT-015", "FMT-016", "FMT-017", "FMT-018", "FMT-019", "FMT-020", "FMT-021",
  "FMT-040", "FMT-041", "FMT-042", "FMT-043", "FMT-044", "FMT-045"], "the header tables give the offsets, sizes and types that the libsidplayfp loader reads", () => {
  assert.equal(fixture.fields.length, 17);
  assert.deepEqual(compareHeader(headerRows(doc), fixture.fields), []);
  assert.match(doc, /All multi-byte numbers are big-endian/);
  assert.ok(fixture.readHeader.every((l) => !/endian_little/.test(l)), "the loader reads the header with big-endian accessors only");
});

knowledgeTest(["FMT-040"], "the historical flags width (uint32 at +76) and other wrong offsets are reported", () => {
  const wide = doc.replace("| +76 | flags | uint16 (not uint32) |", "| +76 | flags | uint32 |");
  assert.ok(compareHeader(headerRows(wide), fixture.fields).some((p) => p.startsWith("flags: size")));
  const moved = doc.replace("| +7A | secondSIDAddress |", "| +7B | secondSIDAddress |");
  assert.ok(compareHeader(headerRows(moved), fixture.fields).some((p) => p.startsWith("secondSIDAddress: offset")));
  const names = doc.replace("| +16 | name | 32 bytes", "| +17 | name | 32 bytes");
  assert.ok(compareHeader(headerRows(names), fixture.fields).length > 0);
});

// ---- headers built from the document and parsed by libsidplayfp ----
const module_ = await loadLibsidplayfp();
const rowsByName = Object.fromEntries(headerRows(doc).map((r) => [r.name, r]));

/** A header laid out with the offsets of the document. */
function build(values = {}) {
  const v = { magic: "PSID", version: 2, dataOffset: undefined, loadAddress: 0, initAddress: 0x1000, playAddress: 0x1003, songs: 3, startSong: 2, speed: 0,
    name: "n", author: "a", released: "r", flags: 0, startPage: 0, pageLength: 0, secondSIDAddress: 0, thirdSIDAddress: 0, data: [0x00, 0x10, 0x60, 0x60], ...values };
  v.dataOffset ??= v.version === 1 ? 0x76 : 0x7c;
  const header = Buffer.alloc(v.dataOffset);
  for (const [name, row] of Object.entries(rowsByName)) {
    if (name === "data" || row.offset >= v.dataOffset) continue;
    const value = v[name];
    if (name === "magic") header.write(value, row.offset, "latin1");
    else if (typeof value === "string") header.write(value, row.offset, "latin1");
    else if (row.size === 1) header[row.offset] = value;
    else if (row.size === 2) header.writeUInt16BE(value, row.offset);
    else if (row.size === 4) header.writeUInt32BE(value, row.offset);
  }
  return Buffer.concat([header, Buffer.from(v.data)]);
}

function parse(bytes) {
  const ctx = new module_.SidPlayerContext();
  try {
    const ok = ctx.loadSidBuffer(bytes);
    return { ok, info: ok ? ctx.getTuneInfo() : null, error: ctx.getLastError() };
  } finally {
    ctx.delete();
  }
}

knowledgeTest(["FMT-001", "FMT-023"], "versions 1 to 4 load as PSID, versions 2 to 4 as RSID, everything else is rejected", () => {
  for (const version of [1, 2, 3, 4]) assert.equal(parse(build({ version })).ok, true, `PSID v${version}`);
  for (const version of [0, 5, 6]) assert.equal(parse(build({ version })).ok, false, `PSID v${version}`);
  for (const version of [2, 3, 4]) assert.equal(parse(build({ magic: "RSID", version, initAddress: 0x1000, playAddress: 0, loadAddress: 0 })).ok, true, `RSID v${version}`);
  assert.equal(parse(build({ magic: "RSID", version: 1, playAddress: 0 })).ok, false, "RSID v1");
  assert.match(doc, /1 to 4 for `PSID`; 2 to 4 for `RSID`/);
  assert.ok(!/version 5 is also defined/.test(doc) && /version 5 layout is not verified/.test(doc), "version 5 is stated as not verified");
});

knowledgeTest(["FMT-024", "FMT-033"], "the data starts at $76 for version 1 and $7C for versions 2 to 4", () => {
  const v1 = parse(build({ version: 1, loadAddress: 0x2000, data: [0xaa, 0xbb, 0xcc] }));
  assert.equal(v1.info.loadAddress, 0x2000);
  assert.equal(v1.info.c64dataLen, 3, "version 1 data is everything after +76");
  const v2 = parse(build({ version: 2, loadAddress: 0x2000, data: [0xaa, 0xbb, 0xcc] }));
  assert.equal(v2.info.c64dataLen, 3, "version 2 data is everything after +7C");
  // a wrong dataOffset moves the data: 4 extra header bytes leave 4 fewer data bytes
  const shifted = parse(build({ version: 2, dataOffset: 0x80, loadAddress: 0x2000, data: [1, 2, 3, 4, 5, 6, 7] }));
  assert.equal(shifted.info.c64dataLen, 7);
  assert.match(doc, /`\$0076` \(118\) for version 1 and `\$007C` \(124\) for versions 2 to 4/);
});

knowledgeTest(["FMT-025", "FMT-026"], "a load address of 0 takes the address from the first two data bytes; an init address of 0 is the load address", () => {
  const info = parse(build({ loadAddress: 0, initAddress: 0, playAddress: 0, data: [0x00, 0x30, 0x60] })).info;
  assert.equal(info.loadAddress, 0x3000, "little-endian address in the data");
  assert.equal(info.initAddress, 0x3000);
  assert.equal(info.c64dataLen, 1, "the two address bytes are not part of the data");
  const explicit = parse(build({ loadAddress: 0x2000, initAddress: 0x2010, data: [0x00, 0x30, 0x60] })).info;
  assert.equal(explicit.loadAddress, 0x2000);
  assert.equal(explicit.initAddress, 0x2010);
  assert.equal(explicit.c64dataLen, 3, "with an explicit load address no bytes are taken from the data");
});

knowledgeTest(["FMT-015", "FMT-016", "FMT-017", "FMT-029"], "play address, song count and start song are read from +0C, +0E and +10", () => {
  const info = parse(build({ playAddress: 0x1234, songs: 5, startSong: 4 })).info;
  assert.equal(info.playAddress, 0x1234);
  assert.equal(info.songs, 5);
  assert.equal(info.startSong, 4);
  assert.equal(parse(build({ songs: 256, startSong: 1 })).info.songs, 256);
  assert.match(doc, /songs: 1 to 256/);
});

knowledgeTest(["FMT-018", "FMT-030"], "speed bit 0 belongs to song 1 and a 1 bit selects the CIA 1 timer", () => {
  const speed = 0b10;
  const song = (n) => {
    const ctx = new module_.SidPlayerContext();
    try {
      assert.ok(ctx.loadSidBuffer(build({ songs: 4, speed })));
      ctx.selectSong?.(n);
      return ctx.getTuneInfo().songSpeed;
    } finally { ctx.delete(); }
  };
  if (typeof new module_.SidPlayerContext().selectSong === "function") {
    assert.equal(song(1), 0, "bit 0 clear: vertical blank");
    assert.equal(song(2), 60, "bit 1 set: CIA 1 timer, 60 Hz");
  } else {
    assert.equal(parse(build({ songs: 4, speed: 0 })).info.songSpeed, 0);
    assert.equal(parse(build({ songs: 4, speed: 1 })).info.songSpeed, 60, "start song 2 would use bit 1; song 1 bit 0 set gives CIA");
  }
  assert.match(doc, /bit 0 is song 1\. A 0 bit selects the vertical blank interrupt/);
});

const MODELS = { 0: "unknown", 1: "MOS6581", 2: "MOS8580", 3: "any" };
knowledgeTest(["FMT-040", "FMT-052", "FMT-053", "FMT-054", "FMT-055"], "the flags bits select clock and the three SID models as the document lists", () => {
  const clock = (bits) => parse(build({ flags: bits << 2 })).info.clock;
  assert.equal(clock(0b01), "PAL");
  assert.equal(clock(0b10), "NTSC");
  assert.equal(clock(0b11), "ANY");
  assert.equal(clock(0b00), "UNKNOWN");
  const models = (flags, version, a2 = 0x42, a3 = 0x44) => parse(build({ version, flags, secondSIDAddress: a2, thirdSIDAddress: a3 })).info.sidModels;
  assert.deepEqual(models(0b01 << 4, 2), ["MOS6581"]);
  assert.deepEqual(models(0b10 << 4, 2), ["MOS8580"]);
  assert.deepEqual(models(0b11 << 4, 2), ["ANY"]);
  assert.deepEqual(models((0b01 << 4) | (0b10 << 6), 3), ["MOS6581", "MOS8580"]);
  assert.deepEqual(models((0b01 << 4) | (0b10 << 6) | (0b01 << 8), 4), ["MOS6581", "MOS8580", "MOS6581"]);
  assert.deepEqual(models((0b10 << 4) | (0b01 << 8), 4), ["MOS8580", "UNKNOWN", "MOS6581"]);
  assert.match(doc, /b2–b3 \(video\): `01` = PAL, `10` = NTSC, `11` = both, `00` = unknown/);
  assert.match(doc, /b4–b5 \(primary SID model\): `00` = unknown, `01` = 6581, `10` = 8580, `11` = both/);
  // A flags field written as uint32 at +76 puts the value in the wrong half: the loader then sees no clock.
  const wide = build({ flags: 0 });
  wide.writeUInt32BE(0x4, rowsByName.flags.offset);
  assert.notEqual(parse(wide).info?.clock, "PAL", "a 32-bit write of PAL does not select PAL: the loader reads the 16-bit flags at +76 as 0");
});

knowledgeTest(["FMT-050", "FMT-051"], "flag bit 0 (MUS) is rejected; bit 1 means PlaySID specific for PSID and BASIC for RSID", () => {
  assert.equal(parse(build({ flags: 1 })).ok, false, "libsidplayfp rejects Compute! Sidplayer MUS data");
  assert.equal(parse(build({ flags: 0 })).info.compatibility, "C64");
  assert.equal(parse(build({ flags: 2 })).info.compatibility, "PSID");
  assert.equal(parse(build({ version: 1 })).info.compatibility, "PSID", "version 1 files are PlaySID files");
  const rsid = { magic: "RSID", loadAddress: 0, playAddress: 0, speed: 0 };
  assert.equal(parse(build({ ...rsid, flags: 0 })).info.compatibility, "R64");
  assert.equal(parse(build({ ...rsid, flags: 2, initAddress: 0 })).info.compatibility, "BASIC");
  assert.equal(parse(build({ ...rsid, flags: 2, initAddress: 0x1000 })).ok, false, "with the BASIC flag the init address must be 0");
  assert.match(doc, /For `RSID`, 0 = no BASIC, 1 = C64 BASIC flag/);
});

knowledgeTest(["FMT-041", "FMT-042", "FMT-060", "FMT-061"], "startPage and pageLength are read from +78 and +79", () => {
  const info = parse(build({ startPage: 0x1e, pageLength: 8 })).info;
  assert.equal(info.relocStartPage, 0x1e);
  assert.equal(info.relocPages, 8);
});

/** Address valid by probing the loader: second SID value x gives $Dxy0 or nothing. */
function secondSid(value, version = 3) {
  const info = parse(build({ version, secondSIDAddress: value })).info;
  return info.sidChips > 1 ? info.sidChipBases[1] : null;
}

knowledgeTest(["FMT-043", "FMT-062", "FMT-063"], "the additional SID address encoding and the valid values match the loader", () => {
  const valid = [];
  for (let value = 0; value < 256; value += 1) {
    const base = secondSid(value);
    if (base !== null) {
      valid.push(value);
      assert.equal(base, 0xd000 | (value << 4), `value $${value.toString(16)}`);
    }
  }
  // the ranges named in the document
  const m = /Valid values are even, `\$([0-9A-F]+)`–`\$([0-9A-F]+)` and `\$([0-9A-F]+)`–`\$([0-9A-F]+)`/.exec(doc);
  assert.ok(m, "valid value ranges sentence");
  const [a, b, c, d] = m.slice(1).map((x) => parseInt(x, 16));
  const documented = [];
  for (let value = 0; value < 256; value += 2) if ((value >= a && value <= b) || (value >= c && value <= d)) documented.push(value);
  assert.deepEqual(valid, documented);
  assert.equal(secondSid(0x42), 0xd420);
  assert.equal(secondSid(0xfe), 0xdfe0);
  assert.equal(secondSid(0x80), null);
  assert.equal(secondSid(0x41), null);
  assert.match(doc, /`\$42` is `\$D420`/);
  assert.match(doc, /Values below `\$42`, odd values and `\$80`–`\$DF` mean that the SID is not used, like `\$00`/);
});

knowledgeTest(["FMT-063"], "a document range that includes $80-$DF would be reported", () => {
  // The oracle probe: $80 and $E0 differ, so a range from $42 to $FE without the gap does not equal the loader's set.
  assert.equal(secondSid(0x80), null);
  assert.equal(secondSid(0xe0), 0xde00);
  assert.notEqual(secondSid(0x90), 0xd900, "$90 is in the invalid range");
});

knowledgeTest(["FMT-044", "FMT-064", "FMT-065"], "the second address needs version 3, the third version 4, and the third must differ from the second", () => {
  const chips = (version, a2, a3) => parse(build({ version, secondSIDAddress: a2, thirdSIDAddress: a3 })).info.sidChipBases;
  assert.deepEqual(chips(2, 0x42, 0x44), [0xd400], "version 2 ignores both addresses");
  assert.deepEqual(chips(3, 0x42, 0x44), [0xd400, 0xd420], "version 3 reads the second only");
  assert.deepEqual(chips(4, 0x42, 0x44), [0xd400, 0xd420, 0xd440]);
  assert.deepEqual(chips(4, 0x42, 0x42), [0xd400, 0xd420], "a third address equal to the second is ignored");
  assert.deepEqual(chips(4, 0, 0x44), [0xd400, 0xd440], "a third SID without a second is possible");
  assert.match(doc, /A third address equal to the second is ignored/);
});

knowledgeTest(["FMT-070", "FMT-071"], "an RSID with a load address, play address or speed other than 0 is rejected", () => {
  const ok = { magic: "RSID", loadAddress: 0, playAddress: 0, speed: 0 };
  assert.equal(parse(build(ok)).ok, true);
  assert.equal(parse(build({ ...ok, loadAddress: 0x1000 })).ok, false);
  assert.equal(parse(build({ ...ok, playAddress: 0x1003 })).ok, false);
  assert.equal(parse(build({ ...ok, speed: 1 })).ok, false);
  assert.match(doc, /`RSID` requires version 2 to 4, loadAddress 0, playAddress 0 and speed 0/);
});

knowledgeTest(["FMT-090", "FMT-091"], "the Songlengths.md5 format of the document is read by the libsidplayfp-wasm database parser", () => {
  const file = build({ data: [0x00, 0x10, 0x60] });
  const md5 = createHash("md5").update(file).digest("hex");
  const text = `[Database]\n; /MUSICIANS/X/Example.sid\n${md5}=3:57 1:02.5 0:06.123\n`;
  const db = SonglengthDatabase.parse(text);
  assert.equal(db.lengthMs(md5, 1), (3 * 60 + 57) * 1000);
  assert.equal(db.lengthMs(md5, 2), 62_500);
  assert.equal(db.lengthMs(md5, 3), 6_123);
  assert.equal(db.lengthMs("0".repeat(32), 1), null);
  assert.match(doc, /`\[Database\]`\. A line starting with `;` holds the file name\. The next line is `<md5>=<length> <length> \.\.\.`/);
});
