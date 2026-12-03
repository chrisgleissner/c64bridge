// REU register map, command bits, configuration items and address model of data/ultimate/reu.md against pinned extracts of
// the Ultimate gateware and firmware (8094c166) and of VICE 3.10 (test/fixtures/knowledge/ultimate-b/).
import test from "#test/runner";
import assert from "#test/assert";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { readDoc, readJson, section, tableRows } from "../helpers/knowledgeDocs.mjs";
import { ULTIMATE, maskFor, ultimateOffset } from "../helpers/reuModel.mjs";

const VICE = readJson("test/fixtures/knowledge/ultimate-b/reu-vice-3.10.json");
const DOC = readDoc("data/ultimate/reu.md");

const hex2 = (n) => n.toString(16).toUpperCase().padStart(2, "0");

/** Problems found when comparing the register table and the command-byte line of `doc` with the gateware facts `u`. */
export function registerDocProblems(doc, u) {
  const problems = [];
  const rows = new Map(tableRows(section(doc, "## Registers")).map((c) => [c[0].replace(/`/g, ""), c.slice(1).join(" | ")]));
  const r = u.registers;
  const want = [
    [`$DF${hex2(r.status)}`, [`b${u.statusRead.irq} IRQ pending`, `b${u.statusRead.endOfBlock} END OF BLOCK`, `b${u.statusRead.fault} FAULT`, `b${u.statusRead.sizeBit} = 1 when`]],
    [`$DF${hex2(r.command)}`, [`b${u.commandWrite.execute} EXECUTE`, `b${u.commandWrite.autoload} AUTOLOAD`, `b${u.commandWrite.ff00} FF00`,
      `${u.modes.toreu} stash`, `${u.modes.toc64} fetch`, `${u.modes.swap} swap`, `${u.modes.verify} verify`]],
    [`$DF${hex2(r.c64base_l)}/${hex2(r.c64base_h)}`, ["C64 address lo/hi"]],
    [`$DF${hex2(r.reubase_l)}/${hex2(r.reubase_m)}/${hex2(r.reubase_h)}`, ["REU address lo/mid/bank"]],
    [`$DF${hex2(r.translen_l)}/${hex2(r.translen_h)}`, ["Length lo/hi"]],
    [`$DF${hex2(r.irqmask)}`, [`b${u.irqMaskWrite.enable} enable`, `b${u.irqMaskWrite.endOfBlock} on END OF BLOCK`, `b${u.irqMaskWrite.fault} on FAULT`]],
    [`$DF${hex2(r.control)}`, [`b${u.controlWrite.fixC64} fix C64 address`, `b${u.controlWrite.fixReu} fix REU address`]],
  ];
  for (const [addr, fragments] of want) {
    const text = rows.get(addr);
    if (text === undefined) { problems.push(`no register row for ${addr}`); continue; }
    for (const f of fragments) if (!text.includes(f)) problems.push(`${addr}: missing "${f}"`);
  }
  // command bytes: execute | type, execute | autoload | type, execute (FF00 bit clear) | type
  const type = (name) => parseInt(u.modes[name], 2);
  const base = (1 << u.commandWrite.execute) | (1 << u.commandWrite.ff00);
  const auto = base | (1 << u.commandWrite.autoload);
  const wait = 1 << u.commandWrite.execute;
  const line = doc.split("\n").find((l) => l.startsWith("Command bytes:")) ?? "";
  const b = (n) => `\`$${hex2(n)}\``;
  for (const [name, word] of [["toreu", "stash"], ["toc64", "fetch"], ["swap", "swap"], ["verify", "verify"]]) {
    if (!line.includes(`${b(base | type(name))} ${word}`) && !(name === "verify" && line.includes(`${b(base | type(name))} verify`))) problems.push(`command byte ${b(base | type(name))} ${word}`);
  }
  if (!line.includes(`${b(auto | 0)}-${b(auto | 3)}`.replace(/`-`/, "-"))) problems.push(`autoload range ${hex2(auto)}-${hex2(auto | 3)}`);
  if (!line.includes(`${b(wait)}-${b(wait | 3)}`.replace(/`-`/, "-"))) problems.push(`FF00 range ${hex2(wait)}-${hex2(wait | 3)}`);
  return problems;
}

knowledgeTest(["REU-030", "REU-031", "REU-035", "REU-036", "REU-040", "REU-102"], "register table and command bytes follow reu.vhd", () => {
  assert.deepEqual(registerDocProblems(DOC, ULTIMATE), []);
});

knowledgeTest(["REU-030", "REU-031"], "the register check fails for a wrong bit, a wrong address and a wrong command byte", () => {
  const wrongBit = DOC.replace("b6 END OF BLOCK", "b5 END OF BLOCK");
  assert.ok(registerDocProblems(wrongBit, ULTIMATE).some((p) => p.includes("b6 END OF BLOCK")));
  const wrongRow = DOC.replace("| `$DF0A` | Address control", "| `$DF0B` | Address control");
  assert.ok(registerDocProblems(wrongRow, ULTIMATE).some((p) => p.includes("no register row for $DF0A")));
  const wrongByte = DOC.replace("`$91` fetch", "`$92` fetch");
  assert.ok(registerDocProblems(wrongByte, ULTIMATE).some((p) => p.includes("fetch")));
  const swappedFixture = { ...ULTIMATE, commandWrite: { ...ULTIMATE.commandWrite, autoload: 4 } };
  assert.ok(registerDocProblems(DOC, swappedFixture).length > 0);
});

knowledgeTest(["REU-001", "REU-030", "REU-031", "REU-035", "REU-036", "REU-033"], "Ultimate and VICE 3.10 use the same register offsets, bits and type codes", () => {
  const r = ULTIMATE.registers;
  const v = VICE.registers;
  assert.deepEqual([r.status, r.command, r.c64base_l, r.c64base_h, r.reubase_l, r.reubase_m, r.reubase_h, r.translen_l, r.translen_h, r.irqmask, r.control],
    [v.REU_REG_R_STATUS, v.REU_REG_RW_COMMAND, v.REU_REG_RW_BASEADDR_LOW, v.REU_REG_RW_BASEADDR_HIGH, v.REU_REG_RW_RAMADDR_LOW, v.REU_REG_RW_RAMADDR_HIGH,
      v.REU_REG_RW_BANK, v.REU_REG_RW_BLOCKLEN_LOW, v.REU_REG_RW_BLOCKLEN_HIGH, v.REU_REG_RW_INTERRUPT, v.REU_REG_RW_ADDR_CONTROL]);
  assert.equal(1 << ULTIMATE.statusRead.irq, VICE.status.REU_REG_R_STATUS_INTERRUPT_PENDING);
  assert.equal(1 << ULTIMATE.statusRead.endOfBlock, VICE.status.REU_REG_R_STATUS_END_OF_BLOCK);
  assert.equal(1 << ULTIMATE.statusRead.fault, VICE.status.REU_REG_R_STATUS_VERIFY_ERROR);
  assert.equal(1 << ULTIMATE.statusRead.sizeBit, VICE.status.REU_REG_R_STATUS_256K_CHIPS);
  assert.equal(1 << ULTIMATE.commandWrite.execute, VICE.command.REU_REG_RW_COMMAND_EXECUTE);
  assert.equal(1 << ULTIMATE.commandWrite.autoload, VICE.command.REU_REG_RW_COMMAND_AUTOLOAD);
  assert.equal(1 << ULTIMATE.commandWrite.ff00, VICE.command.REU_REG_RW_COMMAND_FF00_TRIGGER_DISABLED);
  assert.deepEqual(Object.values(ULTIMATE.modes).map((m) => parseInt(m, 2)),
    [VICE.command.REU_REG_RW_COMMAND_TRANSFER_TYPE_TO_REU, VICE.command.REU_REG_RW_COMMAND_TRANSFER_TYPE_FROM_REU, VICE.command.REU_REG_RW_COMMAND_TRANSFER_TYPE_SWAP, VICE.command.REU_REG_RW_COMMAND_TRANSFER_TYPE_VERIFY]);
  assert.equal(1 << ULTIMATE.irqMaskWrite.enable, VICE.interrupt.REU_REG_RW_INTERRUPT_INTERRUPTS_ENABLED);
  assert.equal(1 << ULTIMATE.irqMaskWrite.endOfBlock, VICE.interrupt.REU_REG_RW_INTERRUPT_END_OF_BLOCK_ENABLED);
  assert.equal(1 << ULTIMATE.irqMaskWrite.fault, VICE.interrupt.REU_REG_RW_INTERRUPT_VERIFY_ENABLED);
  assert.equal(1 << ULTIMATE.controlWrite.fixC64, VICE.addressControl.REU_REG_RW_ADDR_CONTROL_FIX_C64);
  assert.equal(1 << ULTIMATE.controlWrite.fixReu, VICE.addressControl.REU_REG_RW_ADDR_CONTROL_FIX_REC);
  assert.equal(ULTIMATE.nonExtendedBankReadsBits7to3AsOne, true);
  assert.equal(VICE.addressControl.REU_REG_RW_ADDR_CONTROL_UNUSED_MASK, 0x3f);
  assert.equal(VICE.interrupt.REU_REG_RW_INTERRUPT_UNUSED_MASK, 0x1f);
});

knowledgeTest(["REU-010", "REU-011", "REU-012", "REU-013", "REU-014", "REU-004"], "configuration items of the document match the firmware table", () => {
  const rows = new Map(tableRows(section(DOC, "## Configuration")).map((c) => [c[0].replace(/`/g, ""), c]));
  const items = ULTIMATE.config.items;
  const labels = ULTIMATE.config.reuSizeLabels;
  assert.deepEqual(rows.get("REU Size")[1].split(", "), labels);
  assert.equal(rows.get("REU Size")[2], labels[Number(items.size.default)]);
  assert.equal(items.size.max, labels.length - 1);
  assert.deepEqual(rows.get("REU Preload Offset")[1].split(", "), ULTIMATE.config.reuOffsetLabels);
  assert.equal(rows.get("REU Preload Offset")[2], ULTIMATE.config.reuOffsetLabels[Number(items.offset.default)]);
  assert.equal(ULTIMATE.config.reuOffsetLabels.length, items.offset.max + 1);
  assert.match(rows.get("REU Preload Image")[1], new RegExp(`max ${items.image.max} characters`));
  assert.equal(rows.get("REU Preload Image")[2], `\`${items.image.default.replace(/"/g, "")}\``);
  assert.equal(rows.get("RAM Expansion Unit")[1], "Disabled, Enabled, GeoRAM Mode (mutually exclusive with REU)");
  assert.equal(items.enable.default, "0");
  assert.equal(items.enable.max, 2);
  assert.equal(rows.get("RAM Expansion Unit")[2], "Disabled");
  assert.equal(items.preload.default, "0");
  assert.equal(rows.get("REU Preload")[2], "Disabled");
});

knowledgeTest(["REU-010", "REU-011"], "the configuration check fails for a wrong default or a missing size", () => {
  const wrong = DOC.replace("| 2 MB |", "| 4 MB |");
  const rows = new Map(tableRows(section(wrong, "## Configuration")).map((c) => [c[0].replace(/`/g, ""), c]));
  assert.notEqual(rows.get("REU Size")[2], ULTIMATE.config.reuSizeLabels[Number(ULTIMATE.config.items.size.default)]);
  const missing = DOC.replace("128 KB, 256 KB, 512 KB, 1 MB, 2 MB, 4 MB, 8 MB, 16 MB", "256 KB, 512 KB, 1 MB, 2 MB, 4 MB, 8 MB, 16 MB");
  const rows2 = new Map(tableRows(section(missing, "## Configuration")).map((c) => [c[0].replace(/`/g, ""), c]));
  assert.notEqual(rows2.get("REU Size")[1].split(", ").join("|"), ULTIMATE.config.reuSizeLabels.join("|"));
});

knowledgeTest(["REU-051", "REU-052", "REU-053"], "the extended registers and the g_extended option are as the document states", () => {
  const r = ULTIMATE.registers;
  assert.deepEqual([r.size_read, r.start_delay, r.rate_div, r.translen_x], [0x0c, 0x0d, 0x0e, 0x0f]);
  assert.match(DOC, /`\$DF0C-\$DF0F` \(size mask, start delay, rate divider, and length bits 23-16/);
  assert.equal(ULTIMATE.entity.gExtendedDefault, true, "the entity default is true: every top level must set the generic");
  assert.equal(ULTIMATE.slotServerGExtendedReuDefault, false);
  assert.equal(ULTIMATE.ultimateLogicGExtendedReuDefault, false);
  const u2 = ULTIMATE.gExtendedReuInstantiations.filter((i) => /\/u2[a-z0-9_]*\.vhd$/.test(i.file));
  assert.ok(u2.length >= 5, "several public U2 family top levels");
  assert.ok(u2.every((i) => i.value === "false"), JSON.stringify(u2));
  const trues = ULTIMATE.gExtendedReuInstantiations.filter((i) => i.value === "true").map((i) => i.file);
  assert.deepEqual(trues, ["fpga/fpga_top/ultimate_fpga/vhdl_sim/harness_v5.vhd"], "only a simulation harness enables the extended registers");
  assert.match(DOC, /U2, U2\+ and U2\+L images set the option to false/);
  assert.match(DOC, /U64, U64 Elite II and C64 Ultimate top levels are not public/);
});

knowledgeTest(["REU-051"], "the extended-register check fails when a public U2 top level enabled the option", () => {
  const mutated = [...ULTIMATE.gExtendedReuInstantiations, { file: "fpga/fpga_top/ultimate_fpga/vhdl_source/u2p_riscv_new.vhd", value: "true" }];
  const u2 = mutated.filter((i) => /\/u2[a-z0-9_]*\.vhd$/.test(i.file));
  assert.ok(!u2.every((i) => i.value === "false"));
});

knowledgeTest(["REU-022", "REU-072", "REU-074", "REU-075"], "address model: bits 23-19 stay at the written bank, bits 18-0 count; a size mask aliases", () => {
  // 1 MB and larger: a transfer from 0x7FFFC wraps inside its 512 KB block
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map((i) => ultimateOffset(1024, 0x7fffc, i)), [0x7fffc, 0x7fffd, 0x7fffe, 0x7ffff, 0x00000, 0x00001, 0x00002, 0x00003]);
  // the same crossing at the end of the second 512 KB block (0xFFFFC) wraps to the start of that block, not to 0x100000
  assert.deepEqual([3, 4].map((i) => ultimateOffset(2048, 0xffffc, i)), [0xfffff, 0x80000]);
  // the rule of the document: (addr & 0x7FFFF) + len <= 0x80000 means no wrap
  const wraps = (addr, len) => { const first = ultimateOffset(16384, addr, 0); const last = ultimateOffset(16384, addr, len - 1); return last - first !== len - 1; };
  assert.equal(wraps(0x7ff00, 0x100), false);
  assert.equal(wraps(0x7ff00, 0x101), true);
  assert.equal(wraps(0x1234567 & ~0x7ffff | 0x7fff0, 16), false);
  // the configured size masks the address: 256 KB aliases bank 4 onto bank 0 and bank 8 onto bank 0
  assert.equal(maskFor(256), 0x03);
  assert.equal(ultimateOffset(256, 0x040010, 0), 0x010);
  assert.equal(ultimateOffset(256, 0x080020, 0), 0x020);
  assert.equal(ultimateOffset(128, 0x020000 + 5, 0), 5);
  assert.equal(ultimateOffset(16384, 0xfffffc, 4), 0xf80000 | 0x00000 | 0);
  assert.match(DOC, /\(addr & \$07FFFF\) \+ len <= \$080000/);
});

knowledgeTest(["REU-072"], "the wrap rule fails for a boundary-crossing transfer that the model wraps", () => {
  const first = ultimateOffset(1024, 0x7fffe, 0);
  const last = ultimateOffset(1024, 0x7fffe, 3);
  assert.notEqual(last - first, 3, "a crossing transfer does not run on");
});
