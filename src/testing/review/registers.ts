/** What a program can tell from a register: the bits that the chip does not have read as 1, or as anything. */

const VIC: Readonly<Record<number, number>> = { 0x16: 0x3f, 0x18: 0xfe, 0x19: 0x8f, 0x1a: 0x0f };

/** The bits that an address has; all 8 outside of the VIC-II and the colour RAM. */
export function usedBits(address: number): number {
  if (address >= 0xd000 && address < 0xd400) {
    const register = address & 0x3f;
    return register >= 0x20 && register <= 0x2e ? 0x0f : VIC[register] ?? 0xff;
  }
  return address >= 0xd800 && address < 0xdc00 ? 0x0f : 0xff;
}
