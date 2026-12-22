export * from "6502-toolkit/ioRange";

/** True when the VIC-II sees the character ROM, not RAM, at this address (offsets $1000-$1FFF of banks 0 and 2). */
export function vicSeesCharRom(address: number): boolean {
  const bank = address >> 14;
  const offset = address & 0x3FFF;
  return (bank === 0 || bank === 2) && offset >= 0x1000 && offset < 0x2000;
}
