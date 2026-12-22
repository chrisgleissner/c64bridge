/** What the program itself stored, per instruction, so that a wrong range or value shows at one look. */
import { hex2, hex4, instructionText, place, shortPlace, type Executed, type Flow } from "./flow.js";
import { isSystemCode, type Symbols } from "./findings.js";

interface Store {
  readonly step: Executed;
  count: number;
  readonly addresses: Set<number>;
  readonly values: Set<number>;
}

export interface WriteSummary {
  /** Most important first: loops over memory, then chip registers, then single variables. */
  readonly lines: readonly string[];
  /** Every address that the program stored to. */
  readonly addresses: ReadonlySet<number>;
}

const isChip = (address: number, port: number) => address >= 0xd000 && address < 0xe000 && (port & 4) !== 0 && (port & 3) !== 0;

function valueText(values: ReadonlySet<number>): string {
  if (values.size === 0) return "";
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

export function summarizeWrites(flow: Flow, symbols: Symbols, options: { readonly before?: Uint8Array; readonly now?: Uint8Array; readonly loops: number; readonly chips: number; readonly single: number }): WriteSummary {
  const { before, loops: limit } = options;
  const stores = new Map<number, Store>();
  const addresses = new Set<number>();
  for (const step of flow.steps) {
    if (!step.access || step.access === "load" || step.ea === undefined || isSystemCode(step.pc, flow.port)) continue;
    addresses.add(step.ea);
    const store = stores.get(step.pc) ?? { step, count: 0, addresses: new Set(), values: new Set() };
    store.count += 1;
    store.addresses.add(step.ea);
    if (step.value !== undefined) store.values.add(step.value);
    stores.set(step.pc, store);
  }
  const all = [...stores.values()];
  const loops = all.filter((store) => store.addresses.size > 1).sort((a, b) => b.addresses.size - a.addresses.size || b.count - a.count);
  const lines = loops.slice(0, limit).map((store) => `${instructionText(store.step, symbols)} at ${shortPlace(store.step.pc, symbols)}: ${rangeText(store, symbols)}${valueText(store.values)}`);
  if (loops.length > limit) lines.push(`... and ${loops.length - limit} more storing loops`);
  // Single addresses are grouped by address: the last value is what counts.
  const single = new Map<number, { count: number; value?: number }>();
  for (const store of all) {
    if (store.addresses.size > 1) continue;
    const address = store.step.ea ?? [...store.addresses][0]!;
    const known = single.get(address) ?? { count: 0 };
    single.set(address, { count: known.count + store.count });
  }
  for (const step of flow.steps) if (step.ea !== undefined && step.access !== "load" && single.has(step.ea) && step.value !== undefined && !isSystemCode(step.pc, flow.port)) single.get(step.ea)!.value = step.value;
  const describe = (entries: Array<[number, { count: number; value?: number }]>, chip: boolean) => {
    const shown = entries.slice(0, chip ? options.chips : options.single).map(([address, { count, value: seen }]) => {
      // An INC of a byte whose old value the history does not show: memory holds the result.
      const value = seen ?? (chip ? undefined : options.now?.[address]);
      const name = chip ? `$${hex4(address)}` : place(address, symbols).replace(/ \(.*\)$/, "");
      const old = !chip && before && value !== undefined && before[address] !== value ? `$${hex2(before[address]!)}->` : "";
      return `${name}=${value === undefined ? "?" : `${old}$${hex2(value)}`}${count > 1 ? ` (${count}x)` : ""}`;
    });
    return shown.join(" ") + (entries.length > shown.length ? ` ... and ${entries.length - shown.length} more` : "");
  };
  const chips = [...single].filter(([address]) => isChip(address, flow.port)).sort((a, b) => a[0] - b[0]);
  const variables = [...single].filter(([address]) => !isChip(address, flow.port)).sort((a, b) => b[1].count - a[1].count);
  if (chips.length) lines.push(`chips: ${describe(chips, true)}`);
  if (variables.length) lines.push(`single: ${describe(variables, false)}`);
  return { lines, addresses };
}

