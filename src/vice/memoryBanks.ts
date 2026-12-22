/*
 * Which memory a VICE monitor access means.
 *
 * - Bank 0 ("cpu") is what the CPU reads with the current $01. It is the default of the memory tools, because an
 *   Ultimate answers its REST memory calls through the same configuration. A write under ROM reaches the RAM.
 * - "ram" is the RAM under ROM and I/O. It is what the VIC-II displays, and where a loaded program belongs: the
 *   Ultimate loads a PRG with $01 = $34, so bytes for $D000-$DFFF go to RAM and not into the chips.
 * - "io" is the VIC-II, SID, colour RAM and CIA registers at $D000-$DFFF, also while $01 banks them out. It is used
 *   wherever a caller means the registers.
 */

export interface ViceBankIds {
  readonly ram: number;
  readonly io: number;
}

/** The part of the monitor client this module needs. */
export interface ViceBankClient {
  memGet(start: number, end: number): Promise<Buffer>;
  memGetBank?(start: number, end: number, bankId: number): Promise<Buffer>;
  banksAvailable?(): Promise<ReadonlyArray<{ readonly id: number; readonly name: string }>>;
}

const CPU_BANK = 0;
const banksByClient = new WeakMap<object, Promise<ViceBankIds>>();

/**
 * The bank numbers of "ram" and "io" as the running VICE reports them, read once per monitor connection. A VICE that
 * does not list a name, or does not answer the question, gets the CPU's view for it.
 */
export function viceBankIds(client: ViceBankClient): Promise<ViceBankIds> {
  let pending = banksByClient.get(client);
  if (!pending) {
    pending = (async () => {
      const banks = typeof client.banksAvailable === "function" ? await client.banksAvailable() : [];
      const id = (name: string) => banks.find((bank) => bank.name === name)?.id ?? CPU_BANK;
      return { ram: id("ram"), io: id("io") };
    })().catch(() => {
      banksByClient.delete(client);
      return { ram: CPU_BANK, io: CPU_BANK };
    });
    banksByClient.set(client, pending);
  }
  return pending;
}

/** Reads the RAM under ROM and I/O, or the chip registers. */
export async function readViceBank(client: ViceBankClient, bank: keyof ViceBankIds, start: number, end: number): Promise<Buffer> {
  const id = (await viceBankIds(client))[bank];
  return id === CPU_BANK || typeof client.memGetBank !== "function"
    ? await client.memGet(start, end)
    : await client.memGetBank(start, end, id);
}

/** Writes program bytes to RAM, whatever $01 maps over it. */
export async function loadIntoViceRam(
  client: ViceBankClient & { memSet(start: number, payload: Buffer, bankId?: number): Promise<void> },
  start: number,
  bytes: Buffer,
): Promise<void> {
  const { ram } = await viceBankIds(client);
  await client.memSet(start, bytes, ram);
}
