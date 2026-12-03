#!/usr/bin/env node
// Regenerates the pinned source extracts in this directory (facts only, no source text copied).
//   node extract-facts.mjs <1541ultimate-clone> <vice-3.10-src-dir>
// Needs the revision 8094c1661e492b82603607576c771bbf354ca039 and the tag v3.15a in the clone.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [repo, viceSrc] = process.argv.slice(2);
if (!repo || !viceSrc) { console.error("usage: extract-facts.mjs <1541ultimate> <vice-src>"); process.exit(2); }
const here = path.dirname(fileURLToPath(import.meta.url));
const REV = "8094c1661e492b82603607576c771bbf354ca039";
const show = (rev, file) => execFileSync("git", ["-C", repo, "show", `${rev}:${file}`], { encoding: "utf8", maxBuffer: 1 << 26 });
const out = (name, value) => fs.writeFileSync(path.join(here, name), JSON.stringify(value, null, 1) + "\n");

// ---- REU gateware
const pkg = show(REV, "fpga/cart_slot/vhdl_source/reu_pkg.vhd");
const reuVhd = show(REV, "fpga/cart_slot/vhdl_source/reu.vhd");
const registers = {};
for (const m of pkg.matchAll(/constant\s+c_(\w+)\s*:\s*unsigned\(7 downto 0\)\s*:=\s*X"([0-9A-Fa-f]{2})"/g)) registers[m[1]] = parseInt(m[2], 16);
const modes = {};
for (const m of pkg.matchAll(/constant\s+c_mode_(\w+)\s*:\s*std_logic_vector\(1 downto 0\)\s*:=\s*"(\d\d)"/g)) modes[m[1]] = m[2];
const sizeMask = {};
for (const m of reuVhd.matchAll(/"(\d{8})" when "(\d{3})"/g)) sizeMask[m[2]] = parseInt(m[1], 2);
for (const m of reuVhd.matchAll(/"(\d{8})" when others/g)) sizeMask.others = parseInt(m[1], 2);
const bit = (re) => { const m = reuVhd.match(re); return m ? Number(m[1]) : null; };
const statusRead = {
  irq: bit(/io_rdata\((\d)\) <= irq_pend/), endOfBlock: bit(/io_rdata\((\d)\) <= trans_done/),
  fault: bit(/io_rdata\((\d)\) <= verify_error/), sizeBit: bit(/io_rdata\((\d)\) <= mask\(1\)/),
};
const commandWrite = {
  execute: bit(/command\.execute\s*<= io_wdatau\((\d)\)/), autoload: bit(/command\.autoload\s*<= io_wdatau\((\d)\)/),
  ff00: bit(/command\.ff00\s*<= io_wdatau\((\d)\)/),
};
const controlWrite = { fixReu: bit(/control\.fix_reu\s*<= io_wdatau\((\d)\)/), fixC64: bit(/control\.fix_c64\s*<= io_wdatau\((\d)\)/) };
const irqMaskWrite = { enable: bit(/control\.irq_en\s*<= io_wdatau\((\d)\)/), endOfBlock: bit(/control\.irq_done\s*<= io_wdatau\((\d)\)/), fault: bit(/control\.irq_error\s*<= io_wdatau\((\d)\)/) };
const entityDefault = (name) => { const m = reuVhd.match(new RegExp(`${name}\\s*:\\s*boolean\\s*:=\\s*(true|false)`)); return m ? m[1] === "true" : null; };
const nonExtendedBankRead = /io_rdata <= "11111" & std_logic_vector\(reu_addr\(18 downto 16\)\)/.test(reuVhd);
const upperBitsFromBase = /masked_reu_addr\(23 downto 19\) <= \(reu_base\(23 downto 19\) and mask\(7 downto 3\)\) when not g_extended/.test(reuVhd);
const lengthWrapNonExtended = /count\(15 downto 0\) = 1 and not g_extended/.test(reuVhd);
const verifyMismatchGoesIdle = /dma_resp\.data \/= reu_read_reg then\s*verify_error <= '1';\s*state <= idle;/.test(reuVhd);
const resetLength = reuVhd.match(/length_reg\s*<= X"([0-9A-F]+)"/)?.[1] ?? null;
const grepOut = execFileSync("git", ["-C", repo, "grep", "-n", "g_extended_reu\\s*=>", REV, "--", "fpga"], { encoding: "utf8" });
const instantiations = grepOut.trim().split("\n").map((l) => {
  const m = l.match(/^[0-9a-f]+:(.+?):\d+:\s*g_extended_reu\s*=>\s*(\w+)/); return m ? { file: m[1], value: m[2] } : null;
}).filter(Boolean);
const slotDefault = show(REV, "fpga/cart_slot/vhdl_source/slot_server_v4.vhd").match(/g_extended_reu\s*:\s*boolean\s*:=\s*(true|false)/)?.[1];
const logicDefault = show(REV, "fpga/fpga_top/ultimate_fpga/vhdl_source/ultimate_logic_32.vhd").match(/g_extended_reu\s*:\s*boolean\s*:=\s*(true|false)/)?.[1];
const cfgC = show(REV, "software/io/c64/c64.cc");
const list = (name) => cfgC.match(new RegExp(`static const char \\*${name}\\[\\] = \\{([^}]*)\\}`))?.[1].split(",").map((s) => s.trim().replace(/^"|"$/g, ""));
const item = (label, names) => { const m = cfgC.match(new RegExp(`"${label}",\\s*"%s",\\s*(\\w+|NULL),\\s*(\\d+),\\s*(\\d+),\\s*(\\(int\\)"[^"]*"|\\d+)`)); return m ? { list: m[1], min: +m[2], max: +m[3], default: m[4].replace(/^\(int\)/, "") } : null; };
const reuSizeItem = item("REU Size");
out("reu-ultimate-8094c166.json", {
  source: "GideonZ/1541ultimate", revision: REV,
  note: "facts read from fpga/cart_slot/vhdl_source/reu_pkg.vhd and reu.vhd by extract-facts.mjs; no VHDL text is copied",
  registers, modes, sizeMask, statusRead, commandWrite, controlWrite, irqMaskWrite,
  entity: { gExtendedDefault: entityDefault("g_extended"), gNoDmaDelayDefault: entityDefault("g_no_dma_delay") },
  slotServerGExtendedReuDefault: slotDefault === "true", ultimateLogicGExtendedReuDefault: logicDefault === "true",
  gExtendedReuInstantiations: instantiations,
  nonExtendedBankReadsBits7to3AsOne: nonExtendedBankRead, nonExtendedUpperBitsFromBase: upperBitsFromBase,
  nonExtendedLengthIs16Bit: lengthWrapNonExtended, verifyMismatchGoesIdleWithoutAutoloadOrAdvance: verifyMismatchGoesIdle,
  resetLengthRegister: resetLength,
  config: { reuSizeLabels: list("reu_size"), reuOffsetLabels: list("reu_offset"), items: { enable: item("RAM Expansion Unit"), size: reuSizeItem, preload: item("REU Preload"), image: item("REU Preload Image"), offset: item("REU Preload Offset") } },
});

// ---- VICE 3.10 REU
const vice = fs.readFileSync(path.join(viceSrc, "src/c64/cart/reu.c"), "utf8");
const enumVals = (prefix) => Object.fromEntries([...vice.matchAll(new RegExp(`(${prefix}\\w+)\\s*=\\s*(0x[0-9A-Fa-f]+)`, "g"))].map((m) => [m[1], parseInt(m[2], 16)]));
out("reu-vice-3.10.json", {
  source: "VICE 3.10 src/c64/cart/reu.c",
  registers: Object.fromEntries([...vice.matchAll(/^\s*(REU_REG_(?:R_STATUS|RW_COMMAND|RW_BASEADDR_LOW|RW_BASEADDR_HIGH|RW_RAMADDR_LOW|RW_RAMADDR_HIGH|RW_BANK|RW_BLOCKLEN_LOW|RW_BLOCKLEN_HIGH|RW_INTERRUPT|RW_ADDR_CONTROL|RW_UNUSED|LAST_REG))\s*=\s*(0x[0-9A-Fa-f]+)/gm)].map((m) => [m[1], parseInt(m[2], 16)])),
  status: enumVals("REU_REG_R_STATUS_"), command: enumVals("REU_REG_RW_COMMAND_"), interrupt: enumVals("REU_REG_RW_INTERRUPT_"),
  addressControl: enumVals("REU_REG_RW_ADDR_CONTROL_"),
  wrapAroundBytes512K: /rec_options\.wrap_around = 0x80000/.test(vice), wrapAround1700Bytes: /rec_options\.wrap_around = 0x20000/.test(vice),
  sizesKb: [...vice.matchAll(/^\s*case (\d+):/gm)].map((m) => +m[1]).filter((n) => n >= 128).filter((n, i, a) => a.indexOf(n) === i),
  clockPerByte: { stash: "reu_clk_inc_post_read x1", fetch: "reu_clk_inc_post_write x1", swap: "post_read + post_write", verify: "post_read x1 (+1 on a mismatch before the last byte)" },
});

// ---- port 64 (Ultimate DMA Service) and the ACIA modem
const TAG = "v3.15a";
const sd = show(REV, "software/network/socket_dma.cc");
const sd315 = show(TAG, "software/network/socket_dma.cc");
const sdh = show(REV, "software/network/socket_dma.h");
const cmds = {};
for (const m of sd.matchAll(/#define SOCKET_CMD_(\w+)\s+0x(FF[0-9A-Fa-f]{2})/g)) cmds[m[1]] = m[2].toUpperCase();
const u64Only = [...sd.slice(sd.indexOf("Only available on U64"), sd.indexOf("Undocumented")).matchAll(/SOCKET_CMD_(\w+)/g)].map((m) => m[1]);
const modem = show(REV, "software/io/acia/modem.cc");
const modemItems = [...modem.matchAll(/\{ CFG_MODEM_(\w+),\s*CFG_TYPE_(\w+),\s*"([^"]+)",\s*"[^"]*",\s*(\w+|NULL),\s*(\d+),\s*(\d+),\s*(\(int\)"[^"]*"|\d+)/g)]
  .map((m) => ({ id: m[1], type: m[2], label: m[3], list: m[4], min: +m[5], max: +m[6], default: m[7].replace(/^\(int\)/, "") }));
const arr = (name) => modem.match(new RegExp(`static const (?:char \\*|int )${name}\\[\\] = \\{([^}]*)\\}`))?.[1].split(",").map((x) => x.trim().replace(/^"|"$/g, ""));
const netCfg = show(REV, "software/network/network_config.cc");
out("net-8094c166.json", {
  source: "GideonZ/1541ultimate", revision: REV, comparedTag: TAG,
  note: "facts read from software/network/socket_dma.cc, socket_dma.h, network_config.cc and software/io/acia/modem.cc by extract-facts.mjs",
  socketCommands: cmds, u64OnlyCommands: u64Only,
  port: Number(sd.match(/portno = (\d+)/)?.[1]), bufferSizeBytes: Number(sdh.match(/SOCKET_BUFFER_SIZE (\d+)/)?.[1]),
  stallMs: Number(sd.match(/SOCKET_DMA_STALL_MS (\d+)/)?.[1]),
  dmaServiceDefaultEnabled: /"Ultimate DMA Service",\s*"%s",\s*en_dis,\s*0,\s*1,\s*1/.test(netCfg),
  masterKeepsAuthenticatedClientIdle: /readSocket\(newsockfd, buf, 2, &daemon->dmaEnabled, authenticated\)/.test(sd),
  v315ClosesIdleClientAfterReceiveTimeout: /n = recv\(newsockfd, buf, 2, 0\);\s*if \(n <= 0\)/.test(sd315) || (/SO_RCVTIMEO/.test(sd315) && /n = recv\(newsockfd, buf, 2, 0\)/.test(sd315)),
  v315ReceiveTimeoutSeconds: Number(sd315.match(/tv\.tv_sec = (\d+)/)?.[1]),
  v315OversizePayloadIsTruncated: /len32 = SOCKET_BUFFER_SIZE;/.test(sd315), masterSkipsOversizePayload: /too large for command/.test(sd),
  reuWriteOffsetMask: sd.match(/offs32\+i-3\)&(0x[0-9a-f]+)/)?.[1] ?? null,
  waitCommandUsesLengthAsTicks: /case SOCKET_CMD_WAIT:\s*vTaskDelay\(len\);/.test(sd),
  keyboardWriteAt0277WithoutLimit: /SOCKET_CMD_KEYB:\s*sys_command = new SubsysCommand\(NULL, SUBSYSID_C64, C64_DMA_RAW_WRITE, 0x0277, buf, len\)/.test(sd),
  modem: { items: modemItems, aciaMapping: arr("acia_mode"), hardwareMode: arr("hw_mode"), aciaBase: arr("acia_base"), dialDefaultPort: Number(modem.match(/int portno = (\d+);/)?.[1]),
    ringMax: Number(modem.match(/rings=0; rings < (\d+)/)?.[1]), ringWaitTicks: Number(modem.match(/xQueueReceive\(commandQueue, &modemCommand, (\d{3,})\)/)?.[1]),
    dialSkipsTwoCharacters: /for\(int j=i\+2; j < cmd->length; j\+\+\)/.test(modem) },
});
console.log("written");
