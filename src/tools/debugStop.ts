/** The report that every debugger operation returns about the CPU: where it is, why it stopped, what ran last. */
import type { ToolExecutionContext } from "./types.js";
import { analyzeFlow } from "../debugger/flow.js";
import { describeCheckpointHit, describeMachine, readMachine, registersLine, cpuRegisters, type StopReport } from "../debugger/inspect.js";
import { cachedRegisterMetadata } from "../device.js";
import type { ViceMemspace, ViceRegisterMetadata } from "../vice/viceClient.js";
import { getViceSymbols } from "./translation/symbolRegistry.js";

const checkpointLabels = new WeakMap<object, Map<number, string>>();

/** Labels given to checkpoints; VICE itself stores none. */
export function labelsOf(client: object): Map<number, string> {
  let labels = checkpointLabels.get(client);
  if (!labels) checkpointLabels.set(client, labels = new Map());
  return labels;
}

// Register metadata does not change while the emulator runs, so it is read once per client and
// memory space (HARD06 PROGMEM-13). nuclear_reset starts a new emulator and drops the cache.
export const registerMetadataCache = new WeakMap<object, Map<number, Promise<ViceRegisterMetadata[]>>>();

export function registerMetadata(ctx: ToolExecutionContext, memspace: number): Promise<ViceRegisterMetadata[]> {
  let perClient = registerMetadataCache.get(ctx.client);
  if (!perClient) {
    perClient = new Map();
    registerMetadataCache.set(ctx.client, perClient);
  }
  let pending = perClient.get(memspace);
  if (!pending) {
    pending = ctx.client.viceRegistersAvailable(memspace as ViceMemspace);
    perClient.set(memspace, pending);
    const cached = pending;
    pending.catch(() => { if (perClient!.get(memspace) === cached) perClient!.delete(memspace); });
  }
  return pending;
}

export interface CpuState {
  readonly cpu: "stopped" | "running";
  readonly checkpointIds?: readonly number[];
  readonly jammed?: boolean;
}

/** Current logical CPU state and stopping checkpoints reported by VICE. */
export async function cpuStateOf(ctx: ToolExecutionContext): Promise<CpuState> {
  try {
    const state = await ctx.client.viceWaitForStop(0);
    if (state.session && state.stopped) {
      return { cpu: "stopped", ...(state.checkpointIds?.length ? { checkpointIds: state.checkpointIds } : {}), ...(state.jammed ? { jammed: true } : {}) };
    }
  } catch {
    // An unavailable monitor has no tracked stop.
  }
  return { cpu: "running" };
}

export type CpuReport = CpuState & Partial<StopReport> & { readonly reason?: string };

/** How many executed instructions the reader sees at a stop when nothing else is asked for. */
const LAST_AT_STOP = 6;

/**
 * Reads and describes the CPU. `last` is the number of history lines. The report explains a state, so a failed read
 * leaves out what it could not read and does not fail the operation.
 */
export async function reportCpu(ctx: ToolExecutionContext, options: { readonly last?: number; readonly state?: CpuState } = {}): Promise<CpuReport> {
  const state = options.state ?? await cpuStateOf(ctx);
  const last = options.last ?? LAST_AT_STOP;
  const symbols = getViceSymbols();
  try {
    const view = await ctx.client.viceInspect(async (client) => readMachine(client, await cachedRegisterMetadata(client, 0), {
      history: Math.max(64, last), ...(state.checkpointIds ? { checkpointIds: state.checkpointIds } : {}),
    }));
    const labels = labelsOf(ctx.client);
    const executed = view.history?.length ? analyzeFlow(view.history.slice(-1), view.memory).steps[0] : undefined;
    const reason = state.jammed ? "the CPU executed a JAM opcode and halts until a reset"
      : view.checkpoints.map((checkpoint) => describeCheckpointHit(checkpoint, labels.get(checkpoint.id), executed, symbols)).join("; ");
    return { ...state, ...(reason ? { reason } : {}), ...describeMachine(view, symbols, { last }) };
  } catch (error) {
    ctx.logger.warn("Unable to read the CPU report", { error: error instanceof Error ? error.message : String(error) });
  }
  try {
    const [metadata, values] = await Promise.all([registerMetadata(ctx, 0), ctx.client.viceRegistersGet(0)]);
    const registers = cpuRegisters(values, metadata);
    if (!metadata.some((entry) => entry.name.toUpperCase() === "PC")) return state;
    return { ...state, pc: `$${registers.pc.toString(16).toUpperCase().padStart(4, "0")}`, regs: registersLine(registers) };
  } catch {
    return state;
  }
}
