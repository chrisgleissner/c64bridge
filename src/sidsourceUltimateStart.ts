import { Buffer } from "node:buffer";
import type { C64Facade } from "./device.js";
import { SIDSOURCE_PLAYER, isSidSourceIrqHandler } from "sidsource/compiler";

export const BASIC_IRQ = 0xea31;
const KEY_BUFFER = 0x0277;
const KEY_COUNT = 0xc6;

export async function irqVector(facade: C64Facade): Promise<number> {
  const bytes = await facade.readMemory(0x0314, 2);
  return (bytes[0] ?? 0) | ((bytes[1] ?? 0) << 8);
}

/** Recognize the original SIDSOURCE IRQ stub, including players loaded outside this session. */
export async function isSidSourceIrq(facade: C64Facade, handler: number): Promise<boolean> {
  if (handler < 0x0816 || handler > 0xcffa || handler === BASIC_IRQ) return false;
  const code = await facade.readMemory(handler, SIDSOURCE_PLAYER.irqHandler.length);
  const vector = await facade.readMemory(SIDSOURCE_PLAYER.playAddress, SIDSOURCE_PLAYER.playVectorLength);
  return isSidSourceIrqHandler(code, vector);
}

/** The installer of a player lies in the first bytes behind the BASIC line. */
const INSTALLER_BYTES = 512;
/** `LDA #$35 / STA $01 / CLI / LDA stopped / BEQ -5`: the program waits with the ROMs off until its song ends. */
const OWN_MACHINE = [0xa9, 0x35, 0x85, 0x01, 0x58, 0xad, null, null, 0xf0, 0xfb];

/**
 * Whether a SIDSOURCE player (its bytes from the load address on) keeps the CPU while it plays. The sample methods
 * `volume_fast` and `oscillator` do: their interrupts enter through $FFFA and $FFFE with the KERNAL off, so a change of
 * $0314 or $0318 does not stop them, and BASIC does not return.
 */
export function ownsMachine(player: Uint8Array): boolean {
  const last = Math.min(INSTALLER_BYTES, player.length) - OWN_MACHINE.length;
  for (let at = 0; at <= last; at += 1) if (OWN_MACHINE.every((byte, i) => byte === null || player[at + i] === byte)) return true;
  return false;
}

/** {@link ownsMachine} of the player in memory. */
export async function loadedPlayerOwnsMachine(facade: C64Facade): Promise<boolean> {
  return ownsMachine(await facade.readMemory(SIDSOURCE_PLAYER.loadAddress, INSTALLER_BYTES));
}

export async function keyboardIdle(facade: C64Facade): Promise<boolean> {
  return (await facade.readMemory(KEY_COUNT, 1))[0] === 0;
}

export async function basicReady(facade: C64Facade): Promise<boolean> {
  // CURLIN+1 ($3A) is $FF in direct mode after a direct command, and $00 at the READY prompt that follows a
  // reset (measured on the Ultimate 64 Elite, firmware reported as 3.15a, 2026-11-20). The READY line and the idle
  // editor state below separate both from a running program.
  const curlinHigh = (await facade.readMemory(0x3a, 1))[0];
  const direct = curlinHigh === 0xff || curlinHigh === 0x00;
  const editor = await facade.readMemory(0xc5, 0x12);
  // LSTX = no key held, NDX = no pending input, PNTR = left margin.
  const cursor = editor[0xd6 - 0xc5] ?? 0;
  if (!direct || editor[0] !== 0x40 || editor[1] !== 0 || editor[0xd3 - 0xc5] !== 0 || cursor < 1 || cursor > 24) {
    return false;
  }
  const page = (await facade.readMemory(0x0288, 1))[0] ?? 0;
  if (page < 4 || page > 0xfc) return false;
  const screen = await facade.readMemory(page * 256 + (cursor - 1) * 40, 80);
  const ready = [18, 5, 1, 4, 25, 46];
  return screen.length === 80 && ready.every((code, i) => (screen[i]! & 0x7f) === code)
    && screen.subarray(ready.length).every((code) => (code & 0x7f) === 0x20);
}

export async function dmaStartSidSource(facade: C64Facade, prg: Buffer, entry: number): Promise<void> {
  const keys = Buffer.from(`SYS ${entry}\r`, "ascii");
  if (keys.length > 10) throw new Error("SIDSOURCE SYS command does not fit the KERNAL queue");
  await facade.writeMemory(prg.readUInt16LE(0), prg.subarray(2));
  if (!await keyboardIdle(facade)) throw new Error("The BASIC keyboard queue became busy during SIDSOURCE upload");
  await facade.writeMemory(KEY_BUFFER, keys);
  await facade.writeMemory(KEY_COUNT, Uint8Array.of(keys.length));
}
