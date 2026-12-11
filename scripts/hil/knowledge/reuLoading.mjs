// Programs and helpers of the case reu-loading: LOAD_REU through UCI DOS and UCI Control, the REU read back by C64 DMA.
import fs from "node:fs";
import path from "node:path";
import { BASIC_STUB } from "./device.mjs";
import { ascii, uciProgram } from "./uci-asm.mjs";
import { dma, hex } from "./reuProgram.mjs";

export const DIR = "/Temp/_kc-scratch";
export const nm = (file) => [...ascii(`${DIR}/${file}`), 0];
/** Bytes of the test files: f32.bin (32 bytes), f128k.bin (131,072 + 64 bytes), f1m.bin (1 MB). */
export const fileBytes = (name) => {
  const n = { "f32.bin": 32, "f128k.bin": 131072 + 64, "f1m.bin": 1 << 20 }[name];
  return Buffer.from(Array.from({ length: n }, (_, i) => ((i * 7 + 5 + (i >> 8) * 13) ^ (i >= 131072 ? 0x5a : 0)) & 255)); // the xor makes bytes past 128 KB differ from those at offset 0, so a wrap would show
};
export const le32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
export const openRead = (file) => [0x01, 0x02, 0x01, ...nm(file)];
export const CLOSE = [0x01, 0x03];
/** DOS LOAD_REU: `01 21 <addr:32 LE> <len:32 LE>`. */
export const loadReu = (addr, len) => [0x01, 0x21, ...le32(addr), ...le32(len)];
/** UCI Control LOAD_REU `04 08` with three filler bytes. */
export const CONTROL_LOAD = [0x04, 0x08, 0, 0, 0];

/** Assembler: fetch `len` bytes from REU `reu` to C64 `c64` (cmd $91, immediate, no autoload). */
export const fetch = (c64, reu, len) => dma({ cmd: 0x91, c64, reu, len });
/** Assembler: stash `len` bytes of C64 `c64` filled with `value` to REU `reu`. */
export const fillReu = (value, scratch, reu, len, tag) => ` lda #$${hex(value)}
 ldx #${len - 1}
${tag}: sta $${hex(scratch, 4)},x
 dex
 bpl ${tag}
${dma({ cmd: 0x90, c64: scratch, reu, len })}`;
/** Copy the exchange timeout counter `tmo` ($02-$04) to `dst` (3 bytes). */
export const saveTmo = (dst) => ` lda $02
 sta $${hex(dst, 4)}
 lda $03
 sta $${hex(dst + 1, 4)}
 lda $04
 sta $${hex(dst + 2, 4)}`;
/** Cycles of one pass of the busy-wait loop of UCI_ROUTINE (jsr utick 38, bcc 2, lda $DF1C 4, and 2, cmp 2, beq taken 3). */
export const POLL_CYCLES = 51;
export const TMO_START = 0x20ffff;

export const program = (cmds, opts) => uciProgram(cmds, { stub: BASIC_STUB, ...opts });

/** Decode the 4-byte little-endian signed count at the start of a reply. */
export const countOf = (resp) => Buffer.from(resp, "latin1").readInt32LE(0);
/** The text after the 4-byte count. */
export const textOf = (resp) => Buffer.from(resp, "latin1").subarray(4).toString("latin1");

/** A minimal 4-channel MOD: one pattern, one 2,000-byte sample; returns the file bytes. */
export function modFile() {
  const b = Buffer.alloc(1084 + 1024 + 2000);
  b.write("KC REU MODPLAY TEST", 0, "latin1");
  b.write("sample", 20, "latin1");
  b.writeUInt16BE(1000, 42); // length in words
  b[45] = 64; // volume
  b.writeUInt16BE(0, 46);
  b.writeUInt16BE(1, 48); // loop length 1 = no loop
  b[950] = 1; // song length
  b.write("M.K.", 1080, "latin1");
  b.writeUInt16BE(428, 1084); // first note: period; sample 1 in the high nibble of the first byte and the third
  b[1084] |= 0x00; b[1086] = 0x10;
  for (let i = 0; i < 2000; i++) b[2108 + i] = (i * 3 + 1) & 255;
  return b;
}

/** Write `bytes` to `<dir>/<name>`; returns the path. */
export function writeLocal(dir, name, bytes) {
  const f = path.join(dir, name);
  fs.writeFileSync(f, bytes);
  return f;
}

/** A program that writes `bytes` to $C800.. and stashes them to REU $000000. */
export const stashProgram = (bytes) => `${BASIC_STUB}
start: sei
 lda #0
 sta $cfff
${Array.from(bytes, (b, i) => ` lda #$${hex(b)}\n sta $${hex(0xc800 + i, 4)}`).join("\n")}
${dma({ cmd: 0x90, c64: 0xc800, reu: 0x000000, len: bytes.length })}
 lda #$a5
 sta $cfff
hang: jmp hang
`;
/** A program that fetches 32 bytes of REU $000000 to $C900. */
export const fetchProgram = () => `${BASIC_STUB}
start: sei
 lda #0
 sta $cfff
${dma({ cmd: 0x91, c64: 0xc900, reu: 0x000000, len: 32 })}
 lda #$a5
 sta $cfff
hang: jmp hang
`;

/** The MOD of modFile() padded to 200,000 bytes with a counting pattern, larger than a 128 KB REU. */
export function modBig() {
  const b = Buffer.alloc(200000);
  modFile().copy(b);
  for (let i = 4108; i < b.length; i++) b[i] = (i * 5 + 3) & 255;
  return b;
}
/** Fetch 64 bytes of REU offsets $000000, $00083C (MOD byte 2,108) and $030000 to $C900, $CA00 and $CB00. */
export const modFetchProgram = () => `${BASIC_STUB}
start: sei
 lda #0
 sta $cfff
${dma({ cmd: 0x91, c64: 0xc900, reu: 0x000000, len: 64 })}
${dma({ cmd: 0x91, c64: 0xca00, reu: 0x00083c, len: 64 })}
${dma({ cmd: 0x91, c64: 0xcb00, reu: 0x030000, len: 64 })}
 lda #$a5
 sta $cfff
hang: jmp hang
`;

const same = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

/**
 * Share of the elapsed cycles of a command that the C64 spent in the 51-cycle poll loop of the UCI routine. The loop counts
 * one pass per iteration, so a C64 that the firmware halts for part of the command counts no passes in that time. A C64 halted
 * for the whole command has a share of 0; the threshold 0.5 means that at least half of the elapsed cycles ran C64 code.
 */
export const RUNNING_SHARE_MIN = 0.5;
export const runningShare = (passes, cycles) => (cycles > 0 ? (passes * POLL_CYCLES) / cycles : 0);
export function judgeRunning(passes, cycles) {
  const share = runningShare(passes, cycles);
  return { share, ok: share >= RUNNING_SHARE_MIN, detail: `${passes} passes x ${POLL_CYCLES} = ${passes * POLL_CYCLES} of ${cycles} cycles (${share.toFixed(3)}, at least ${RUNNING_SHARE_MIN} needed)` };
}

/** Control 04 08 into a 128 KB REU: the count is REU Size (131,072), the first and last 16 REU bytes are file bytes, no wrap to offset 0. */
export function judgeControl128k(resp, low, high, file) {
  const count = countOf(resp);
  return count === 131072 && same(low, file.subarray(0, 16)) && same(high, file.subarray(131056, 131072));
}

/** REST range probes: reads (all targets) and writes (only where probed): every request past $FFFF is refused with 400 and the RAM is unchanged. */
export function judgeRestReads(r) {
  return r.readLast === 200 && r.over === 400 && r.above === 400;
}
export function judgeRestWrites(r) {
  return r.writeOver === 400 && r.writeAbove === 400 && same(r.tailAfter, r.tail) && same(r.zeroAfter, r.zero);
}

/** modplay: the MOD is at REU offset 0 and its samples at offset 2,108 (REU-115). */
export const judgeModAtZero = (http, head, samples, mod) => http === 200 && same(head, mod.subarray(0, 64)) && same(samples, mod.subarray(2108, 2172));
/** modplay with REU Size 128 KB: the MOD bytes at $030000, beyond 128 KB, are in the REU (REU-161). */
export const judgeModBeyond = (http, high, mod) => http === 200 && same(high, mod.subarray(0x30000, 0x30040));
