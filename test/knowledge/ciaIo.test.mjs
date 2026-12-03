// data/io/cia-spec.md and io-spec.md against the KERNAL (IOINIT writes, keyboard scan run in the CPU emulator) and VICE 3.10 (cia.h bits).
import assert from "#test/assert";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { fx, md, tableRows } from "./vicIoSupport.mjs";
import { loadKernal, romAvailable, scanWithPortBLow } from "../helpers/kernalRun.mjs";

const kernal = fx("kernal-petscii-keyboard.json");
const vice = fx("vice-3.10-vic-cia.json");
const cia = md("data/io/cia-spec.md");
const io = md("data/io/io-spec.md");
const w = (a) => kernal.ioinit.filter((x) => x.address === a).map((x) => x.value);

knowledgeTest(["CIA-006", "CIA-009", "CIA-010", "CIA-026", "CIA-027", "CIA-024"], "IOINIT: data direction registers $FF/$00 (CIA1) and $3F/$00 (CIA2), $DD00 written with $07, control registers $08, masks $7F; the document states the same values", () => {
  assert.deepEqual([w(0xdc02), w(0xdc03), w(0xdd02), w(0xdd03)], [[0xff], [0], [0x3f], [0]]);
  assert.deepEqual(w(0xdd00)[0], 0x07);
  assert.deepEqual([w(0xdc0e)[0], w(0xdd0e)[0], w(0xdc0f)[0], w(0xdd0f)[0], w(0xdc0d)[0], w(0xdd0d)[0]], [8, 8, 8, 8, 0x7f, 0x7f]);
  const line = cia.split("\n").find((l) => l.startsWith("- **KERNAL initialisation"));
  for (const frag of ["CIA1 `DDRA=$FF`", "`DDRB=$00`", "CIA2 `DDRA=$3F`", "`$DD00` is set to `$07`", "`$08`", "`$7F`"]) assert.ok(line.includes(frag), frag);
  const rows = tableRows(cia);
  const row = (name) => rows.find((r) => r[2] === `**${name}**`);
  assert.ok(rows.find((r) => r[0] === "`$DD02`")[3].includes("`$3F`"));
  assert.ok(rows.find((r) => r[0] === "`$DC02`")[3].includes("`$FF`"));
  assert.ok(rows.find((r) => r[0] === "`$DD00`")[3].includes("`11`"));
  assert.notEqual(w(0xdd02)[0], 0xff);
  void row;
});

knowledgeTest(["CIA-021", "CIA-022", "CIA-020"], "control register bits: CRA bit 5 = CNT when 1, CRB bit 7 = alarm when 1, start/PB/one-shot/force-load bits equal VICE 3.10 cia.h", () => {
  const c = vice.cia;
  assert.equal(c.CRA_INMODE_CNT, 0x20); assert.equal(c.CRB_ALARM_ALARM, 0x80);
  assert.deepEqual([c.CR_START, c.CR_PBON, c.CR_OUTMODE_TOGGLE, c.CR_RUNMODE_ONE_SHOT, c.CR_FORCE_LOAD], [1, 2, 4, 8, 16]);
  const rows = tableRows(cia);
  const cra = rows.find((r) => r[0] === "`$DC0E`")[3], crb = rows.find((r) => r[0] === "`$DC0F`")[3];
  assert.match(cra, /\*\*b5\*\* count source \(1=CNT \/ 0=Φ2\)/);
  assert.match(cra, /\*\*b7\*\* TOD input frequency \(1=50 Hz \/ 0=60 Hz\)/);
  assert.match(crb, /\*\*b7\*\* TOD write target \(1=ALARM\/0=TIME\)/);
  assert.match(cra, /\*\*b0\*\* start; \*\*b1\*\* PB6 enable; \*\*b2\*\* PB6 mode \(1 toggle \/ 0 pulse\); \*\*b3\*\* one‑shot; \*\*b4\*\* force load/);
  assert.ok(!/1=Φ2/.test(cra), "the inverted Mapping the C64 reading is not used");
});

knowledgeTest(["IO-019"], "KERNAL keyboard scan with a Port 1 joystick: Right is read as the 2 key, Fire as SPACE, Down as the left-arrow key", (t) => {
  if (!romAvailable()) return t.skip("VICE ROM images not installed");
  const rom = loadKernal();
  const normal = kernal.keyboard.normal;
  const key = (mask) => normal[scanWithPortBLow(rom, mask)];
  assert.equal(key(0x08), 0x32); // PB3 right -> "2"
  assert.equal(key(0x10), 0x20); // PB4 fire -> SPACE
  assert.equal(key(0x02), 0x5f); // PB1 down -> left arrow
  assert.notEqual(key(0x08), 0x31, "right is not the 1 key");
  const line = io.split("\n").find((l) => l.includes("Right is read as the"));
  assert.ok(line.includes("“2” key") && line.includes("Fire as SPACE") && line.includes("Down as the ← key"));
  assert.equal(normal[59], 0x32);
});
