/** What the program itself stored, per instruction, so that a wrong range or value shows at one look. */
import { hex2, hex4, instructionText, place, seesChips, seesRam, shortPlace, type Executed, type Flow } from "./flow.js";
import { isSystemCode, type Symbols } from "./findings.js";

interface Store {
  readonly step: Executed;
  count: number;
  readonly addresses: Set<number>;
  readonly values: Set<number>;
  /** Times that the history shows no address, and whether it shows every value. */
  unknown: number;
  allValues: boolean;
}

export interface WriteSummary {
  /** Most important first: loops over memory, then chip registers, then single variables. */
  readonly lines: readonly string[];
  /** Every address that the program stored to. */
  readonly addresses: ReadonlySet<number>;
}

function valueText({ values, allValues }: Store): string {
  if (values.size === 0 || !allValues) return "";
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length <= 4) return `, value ${[...values].map((value) => `$${hex2(value)}`).join(" ")}`;
  return `, ${sorted.length} values $${hex2(sorted[0]!)}-$${hex2(sorted[sorted.length - 1]!)}`;
}

/** `256 addresses $6000-$60FF, 4x each`. */
function rangeText(store: Store, symbols: Symbols): string {
  const sorted = [...store.addresses].sort((a, b) => a - b);
  const [low, high] = [sorted[0]!, sorted[sorted.length - 1]!];
  // Far apart ranges are named one by one: a stray one shows at once.
  const runs: Array<[number, number]> = [];
  for (const address of sorted) {
    const run = runs[runs.length - 1];
    if (run && address - run[1] < 256) run[1] = address;
    else runs.push([address, address]);
  }
  const shown = runs.slice(0, 4).map(([from, to]) => `${symbols.has(from) ? `${symbols.get(from)} ` : ""}$${hex4(from)}${to > from ? `-$${hex4(to)}` : ""}`).join(" ");
  const ranges = runs.length > 4 ? `${shown} ... $${hex4(high)}` : shown;
  const gaps = high - low + 1 === sorted.length || runs.length > 1 ? "" : `${sorted.length} addresses in `;
  const each = store.count / sorted.length;
  return `${store.count}x to ${gaps}${ranges}${each >= 2 ? `, ${Number.isInteger(each) ? "" : "about "}${Math.round(each)}x each` : ""}`;
}

/** The stores to one address. The chip and the RAM below it are two places. */
interface Single {
  readonly address: number;
  readonly chip: boolean;
  count: number;
  /** What the last of them stored, when the history shows it. */
  value?: number;
  port: number;
}

/**
 * Counts, values and ranges are those of `flow`, which has to be the whole run or be named as a part of it. `before` is
 * the memory at the start, and `now` the memory after the last instruction, both as the CPU saw them.
 */
export function summarizeWrites(flow: Flow, symbols: Symbols, options: { readonly before?: Uint8Array; readonly now?: Uint8Array; readonly loops: number; readonly chips: number; readonly single: number }): WriteSummary {
  const { before, now, loops: limit } = options;
  const stores = new Map<number, Store>();
  const places = new Map<number, Single>();
  const addresses = new Set<number>();
  for (const step of flow.steps) {
    const port = step.port ?? flow.port;
    if (!step.access || step.access === "load" || isSystemCode(step.pc, port)) continue;
    const store = stores.get(step.pc) ?? { step, count: 0, addresses: new Set(), values: new Set(), unknown: 0, allValues: true };
    stores.set(step.pc, store);
    if (step.value === undefined) store.allValues = false;
    else store.values.add(step.value);
    if (step.ea === undefined) { store.unknown += 1; continue; }
    store.count += 1;
    store.addresses.add(step.ea);
    addresses.add(step.ea);
    const chip = step.ea >= 0xd000 && step.ea < 0xe000 && seesChips(port);
    const key = step.ea + (chip ? 0x10000 : 0);
    const single = places.get(key) ?? { address: step.ea, chip, count: 0, port };
    single.count += 1;
    single.value = step.value;
    single.port = port;
    places.set(key, single);
  }
  const all = [...stores.values()];
  const loops = all.filter((store) => store.addresses.size > 1 || store.unknown > 0).sort((a, b) => b.addresses.size - a.addresses.size || b.count - a.count);
  // An address that a loop reaches as well is named when another instruction stores to it alone.
  const alone = new Set(all.filter((store) => !loops.includes(store)).flatMap((store) => [...store.addresses]));
  const lines = loops.slice(0, limit).map((store) => {
    const where = store.addresses.size ? rangeText(store, symbols) : "";
    const hidden = store.unknown ? `${where ? " and " : ""}${store.unknown}x to an address that the history does not show` : "";
    return `${instructionText(store.step, symbols)} at ${shortPlace(store.step.pc, symbols)}: ${where}${hidden}${valueText(store)}`;
  });
  if (loops.length > limit) lines.push(`... and ${loops.length - limit} more storing loops`);
  // Memory shows the result of an INC whose old value the history does not show. The CPU reads the RAM at the address only when neither a ROM nor a chip is there.
  const memoryAt = (memory: Uint8Array | undefined, { address, chip, port }: Single) => (memory && !chip && seesRam(address, port) && seesRam(address, memory[1]!) ? memory[address] : undefined);
  const describe = (entries: readonly Single[], shownAtMost: number) => {
    const shown = entries.slice(0, shownAtMost).map((single) => {
      const value = single.value ?? memoryAt(now, single);
      const name = single.chip ? `$${hex4(single.address)}` : place(single.address, symbols).replace(/ \(.*\)$/, "");
      const first = memoryAt(before, single);
      const old = first !== undefined && value !== undefined && first !== value ? `$${hex2(first)}->` : "";
      return `${name}=${value === undefined ? "?" : `${old}$${hex2(value)}`}${single.count > 1 ? ` (${single.count}x)` : ""}`;
    });
    return shown.join(" ") + (entries.length > shown.length ? ` ... and ${entries.length - shown.length} more` : "");
  };
  const singles = [...places.values()].filter(({ address }) => alone.has(address));
  const chips = singles.filter(({ chip }) => chip).sort((a, b) => a.address - b.address);
  const variables = singles.filter(({ chip }) => !chip).sort((a, b) => b.count - a.count);
  if (chips.length) lines.push(`chips: ${describe(chips, options.chips)}`);
  if (variables.length) lines.push(`single: ${describe(variables, options.single)}`);
  return { lines, addresses };
}
