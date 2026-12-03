// A small model of the Ultimate REU gateware (fpga/cart_slot/vhdl_source/reu.vhd at 1541ultimate 8094c166, build without
// the extended registers), written from the VHDL by reading it. It is the oracle for what the document says about
// address masking, wrap and the registers after a verify mismatch. Hardware has not been used to check the model.
import { readJson } from "./knowledgeDocs.mjs";

export const ULTIMATE = readJson("test/fixtures/knowledge/ultimate-b/reu-ultimate-8094c166.json");

/** Mask bits for a size in KB (128 to 16384), as chosen by the three size control bits. */
export function maskFor(sizeKb) {
  const ctrl = Math.log2(sizeKb / 128);
  if (!Number.isInteger(ctrl) || ctrl < 0 || ctrl > 7) throw new Error(`bad REU size ${sizeKb}`);
  return ULTIMATE.sizeMask[ctrl.toString(2).padStart(3, "0")] ?? ULTIMATE.sizeMask.others;
}

/** SDRAM offset (below the REU base) used for byte `index` of a transfer that starts at REU address `base` (non-extended build). */
export function ultimateOffset(sizeKb, base, index) {
  const mask = maskFor(sizeKb);
  const running = (base + index) & 0xffffff; // reu_addr counts over all 24 bits
  const upper = ((base >> 19) & (mask >> 3)) << 19; // bits 23-19 come from the written base, masked
  const bank = (running >> 16) & 7 & (mask & 7); // bits 18-16 count and are masked
  return upper | (bank << 16) | (running & 0xffff);
}

/** Registers after a verify of `length` bytes whose byte `k` (0-based) differs, with no autoload. */
export function ultimateVerifyMismatch({ c64, reu, length, k }) {
  return { c64: (c64 + k) & 0xffff, reu: reu + k, length: length - k, status: 0x20 | 0 };
}
