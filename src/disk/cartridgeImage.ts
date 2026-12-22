/*
 * CRT files of the cartridge types that need no other hardware than ROM: 8 KB, 16 KB and Magic Desk (banks of 8 KB, selected
 * at $DE00). The bytes are those that `cartconv` of VICE writes.
 */
const BANK = 0x2000;
const HEADER_BYTES = 0x40;
const MAGIC_DESK = 19;
/** Magic Desk cartridges have 4, 8 or 16 banks. */
const MAX_BANKS = 16;

export interface CartridgeRom {
  /** Host file name, for messages. */
  readonly name: string;
  readonly bytes: Uint8Array;
  /** The bytes begin with a load address; without it the name decides. */
  readonly prg?: boolean;
}

export interface CartridgeImage {
  readonly bytes: Buffer;
  readonly type: "8 KB" | "16 KB" | "Magic Desk";
  readonly banks: number;
  /** Whether the KERNAL starts the cartridge at reset: "CBM80" at $8004. */
  readonly startsItself: boolean;
}

export function checkCartridgeName(name: string): void {
  if (!/^[\x20-\x7e]{1,32}$/.test(name)) throw new Error("The cartridge name needs 1 to 32 ASCII characters");
}

/**
 * One cartridge from ROM files in bank order. Each file begins a new bank and is filled up with $FF; a PRG loses its load
 * address, which must be that of its bank.
 */
export function buildCartridge(name: string, files: readonly CartridgeRom[]): CartridgeImage {
  checkCartridgeName(name);
  if (files.length === 0) throw new Error("A cartridge needs at least one ROM file");
  const roms: Buffer[] = [];
  const wrongPlace = (file: string, load: number) => new Error(`${file} is assembled for $${load.toString(16).toUpperCase().padStart(4, "0")}, but its bank appears at $8000`);
  let banks = 0;
  /** The file for the upper half of a 16 KB cartridge. With a third bank the cartridge becomes a Magic Desk, which shows each bank at $8000. */
  let upperHalf: string | undefined;
  for (const { name: file, bytes, prg = /\.prg$/i.test(file) } of files) {
    const data = bytes.subarray(prg ? 2 : 0);
    if (data.length === 0) throw new Error(`${file} is empty`);
    if (prg) {
      const load = bytes[0]! | (bytes[1]! << 8);
      if (load === 0xa000 && banks === 1) upperHalf = file;
      else if (load !== 0x8000) throw wrongPlace(file, load);
    }
    const count = Math.ceil(data.length / BANK);
    banks += count;
    if (banks > MAX_BANKS) throw new Error(`The files need more than ${MAX_BANKS} banks of 8 KB`);
    roms.push(Buffer.concat([data, Buffer.alloc(count * BANK - data.length, 0xff)]));
  }
  const magicDesk = banks > 2;
  if (magicDesk && upperHalf !== undefined) throw wrongPlace(upperHalf, 0xa000);
  while (magicDesk && banks !== 4 && banks !== 8 && banks !== MAX_BANKS) {
    roms.push(Buffer.alloc(BANK, 0xff));
    banks += 1;
  }
  const rom = Buffer.concat(roms);
  const header = Buffer.alloc(HEADER_BYTES);
  header.write("C64 CARTRIDGE   ", 0, "latin1");
  header.writeUInt32BE(HEADER_BYTES, 0x10);
  header.writeUInt16BE(0x0100, 0x14); // version 1.0
  header.writeUInt16BE(magicDesk ? MAGIC_DESK : 0, 0x16);
  header[0x19] = banks === 2 ? 0 : 1; // the GAME line; EXROM at $18 is active in all three types
  header.write(name, 0x20, "latin1");
  const chipBytes = magicDesk ? BANK : rom.length;
  const chips = Array.from({ length: rom.length / chipBytes }, (_unused, bank) => {
    const chip = Buffer.alloc(0x10);
    chip.write("CHIP", 0, "latin1");
    chip.writeUInt32BE(chip.length + chipBytes, 4);
    chip.writeUInt16BE(bank, 0x0a);
    chip.writeUInt16BE(0x8000, 0x0c);
    chip.writeUInt16BE(chipBytes, 0x0e);
    return Buffer.concat([chip, rom.subarray(bank * chipBytes, (bank + 1) * chipBytes)]);
  });
  return {
    bytes: Buffer.concat([header, ...chips]),
    type: magicDesk ? "Magic Desk" : banks === 2 ? "16 KB" : "8 KB",
    banks,
    startsItself: rom.toString("hex", 4, 9) === "c3c2cd3830",
  };
}
