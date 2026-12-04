// data/io/cia-spec.md and io-spec.md against the KERNAL (IOINIT writes, keyboard scan run in the CPU emulator) and VICE 3.10 (cia.h bits).
import assert from "#test/assert";
import { readRepo } from "../helpers/knowledgeDocs.mjs";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { fx, md, tableRows } from "./vicIoSupport.mjs";
import { loadKernal, scanWithPortBLow } from "../helpers/kernalRun.mjs";
import { gateRom } from "../helpers/knowledgeVice.mjs";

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

knowledgeTest(["CIA-021", "CIA-022"], "control register bits: CRA bit 5 = CNT when 1, CRB bit 7 = alarm when 1, start/PB/one-shot/force-load bits equal VICE 3.10 cia.h", () => {
  const c = vice.cia;
  assert.equal(c.CRA_INMODE_CNT, 0x20); assert.equal(c.CRB_ALARM_ALARM, 0x80);
  assert.deepEqual([c.CR_START, c.CR_PBON, c.CR_OUTMODE_TOGGLE, c.CR_RUNMODE_ONE_SHOT, c.CR_FORCE_LOAD], [1, 2, 4, 8, 16]);
  assert.equal(c.CRA_SPMODE_OUT, 0x40); assert.equal(c.CRA_TODIN_50HZ, 0x80);
  assert.deepEqual([c.CRB_INMODE_PHI2, c.CRB_INMODE_CNT, c.CRB_INMODE_TA, c.CRB_INMODE_TA_CNT], [0x00, 0x20, 0x40, 0x60]);
  const rows = tableRows(cia);
  const cra = rows.find((r) => r[0] === "`$DC0E`")[3], crb = rows.find((r) => r[0] === "`$DC0F`")[3];
  assert.match(cra, /\*\*b5\*\* count source \(1=CNT \/ 0=Φ2\)/);
  assert.match(cra, /\*\*b7\*\* TOD input frequency \(1=50 Hz \/ 0=60 Hz\)/);
  assert.match(crb, /\*\*b7\*\* TOD write target \(1=ALARM\/0=TIME\)/);
  assert.match(cra, /\*\*b0\*\* start; \*\*b1\*\* PB6 enable; \*\*b2\*\* PB6 mode \(1 toggle \/ 0 pulse\); \*\*b3\*\* one‑shot; \*\*b4\*\* force load/);
  // the document text for the bits above is derived from the VICE values: bit 6 of CRA is set for output, bit 7 for 50 Hz,
  // and the CRB mode field (bits 6..5) is the VICE INMODE value shifted right by 5
  const modes = [c.CRB_INMODE_PHI2, c.CRB_INMODE_CNT, c.CRB_INMODE_TA, c.CRB_INMODE_TA_CNT].map((v) => (v >> 5).toString(2).padStart(2, "0"));
  assert.equal(modes.join(","), "00,01,10,11");
  assert.ok(cra.includes(`**b6** SDR dir (1 ${c.CRA_SPMODE_OUT === 0x40 ? "out" : "in"})`));
  assert.ok(cra.includes(`(1=${c.CRA_TODIN_50HZ === 0x80 ? "50 Hz / 0=60 Hz" : "60 Hz / 0=50 Hz"})`));
  assert.ok(crb.includes(`\`${modes[0]}\`=Φ2, \`${modes[1]}\`=CNT, \`${modes[2]}\`=TA underflow, \`${modes[3]}\`=TA underflow while CNT is high`));
  assert.ok(!/1=Φ2/.test(cra), "the inverted Mapping the C64 reading is not used");
});

knowledgeTest(["CIA-020", "CIA-054"], "the CIA ICR description matches the recorded Timer A flag and mask observations and the VICE IRQ latch", () => {
  const rows = readRepo("evidence/ledger.jsonl").trim().split("\n").map((line) => JSON.parse(line));
  const icr = tableRows(cia).find((r) => r[0] === "`$DC0D`")[3];
  for (const ts of ["2026-12-04T11:49:14.569Z", "2026-12-04T11:52:46.340Z"]) {
    const ob = rows.find((r) => r.ts === ts).observed.cia;
    const bit = (key) => Math.log2(parseInt(ob[key].slice(1), 16));
    assert.match(icr, new RegExp(`b${bit("icrNoMask")} TA UF`));
    assert.match(icr, new RegExp(`b${bit("icrMaskRemoved")} TA UF`));
    assert.equal(ob.icrSecond, "$00");
    assert.equal(ob.icrMaskSecond, "$00");
    assert.match(icr, /A read clears/);
    const irqBit = Math.log2(parseInt(ob.icrMask.slice(1), 16) ^ parseInt(ob.icrNoMask.slice(1), 16));
    assert.match(icr, new RegExp(`b${irqBit}.*latched IRQ`));
    assert.match(icr, new RegExp(`b${irqBit}=1 sets mask bits.*b${irqBit}=0 clears them`));
  }
  // VICE 3.10 ciacore.c: the IRQ event sets irqflags (402–423), a mask write changes c_cia[CIA_ICR]
  // without clearing an active IRQ (950–983), and the read acknowledges irqflags (1330–1348).
  const status = cia.split("\n").find((line) => line.includes("A:CIA-054"));
  assert.match(status, /bit 7.*latched IRQ indication/);
  assert.match(status, /Clearing a mask bit leaves an already latched IRQ pending/);
  assert.match(status, /reading ICR acknowledges it/);
});

knowledgeTest(["IO-019"], "KERNAL keyboard scan with a Port 1 joystick: Right is read as the 2 key, Fire as SPACE, Down as the left-arrow key", (t) => {
  if (!gateRom(t)) return;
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
