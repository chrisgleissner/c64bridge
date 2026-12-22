/** The report that every debugger operation returns about the CPU: where it is, why it stopped, what ran last. */
import type { ToolExecutionContext, ToolRunResult } from "./types.js";
import { analyzeFlow, place } from "../debugger/flow.js";
import { describeCheckpointHit, describeMachine, readMachine, readDrive, registersLine, cpuRegisters, type DriveReport, type StopReport } from "../debugger/inspect.js";
import { cachedRegisterMetadata, ViceSessionLostError } from "../device.js";
import { JAM_OPCODES } from "../testing/crashDiagnosis.js";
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
  /** 1 to 4: VICE steps the CPU of drive 8 to 11, because its checkpoint stopped last. */
  readonly memspace?: ViceMemspace;
}

/** Current logical CPU state and stopping checkpoints reported by VICE. */
export async function cpuStateOf(ctx: ToolExecutionContext): Promise<CpuState> {
  try {
    const state = await ctx.client.viceWaitForStop(0);
    if (state.session && state.stopped) {
      return { cpu: "stopped", ...(state.checkpointIds?.length ? { checkpointIds: state.checkpointIds } : {}), ...(state.jammed ? { jammed: true } : {}), ...(state.memspace ? { memspace: state.memspace } : {}) };
    }
  } catch {
    // An unavailable monitor has no tracked stop.
  }
  return { cpu: "running" };
}

/** `atJam`: the next instruction is a JAM opcode, which halts the CPU; no step and no continue goes past it. */
export type CpuReport = Omit<CpuState, "memspace"> & Partial<StopReport> & { readonly steppedDrive?: DriveReport & { readonly note: string } } & { readonly reason?: string; readonly atJam?: true };

/** How many executed instructions the reader sees at a stop when nothing else is asked for. */
const LAST_AT_STOP = 6;

/**
 * Reads and describes the CPU. `last` is the number of history lines. The report explains a state, so a failed read
 * leaves out what it could not read and does not fail the operation. Only a lost machine is no detail: it is thrown.
 */
export async function reportCpu(ctx: ToolExecutionContext, options: { readonly last?: number; readonly state?: CpuState } = {}): Promise<CpuReport> {
  const { memspace, ...state } = options.state ?? await cpuStateOf(ctx);
  const last = options.last ?? LAST_AT_STOP;
  const symbols = getViceSymbols();
  try {
    const { view, drive } = await ctx.client.viceInspect(async (client) => ({
      view: await readMachine(client, await cachedRegisterMetadata(client, 0), {
        history: Math.max(64, last), ...(state.checkpointIds ? { checkpointIds: state.checkpointIds } : {}),
      }),
      drive: memspace ? await readDrive(client, await cachedRegisterMetadata(client, memspace), memspace) : undefined,
    }));
    // The other fields are those of the C64, which a step does not move then.
    const steppedDrive = drive ? { steppedDrive: { ...drive, note: `step and step_return follow the CPU of drive ${drive.drive} until a checkpoint of the C64 stops; the other values are those of the C64` } } : {};
    const labels = labelsOf(ctx.client);
    const executed = view.history?.length ? analyzeFlow(view.history.slice(-1), view.memory).steps[0] : undefined;
    const reason = state.jammed ? "the CPU executed a JAM opcode and halts until a reset"
      : view.checkpoints.map((checkpoint) => describeCheckpointHit(checkpoint, labels.get(checkpoint.id), executed, symbols)).join("; ");
    const atJam = JAM_OPCODES.has(view.memory[view.registers.pc]!) ? { atJam: true as const } : {};
    return { ...state, ...(reason ? { reason } : {}), ...atJam, ...steppedDrive, ...describeMachine(view, symbols, { last }) };
  } catch (error) {
    if (error instanceof ViceSessionLostError) throw error;
    ctx.logger.warn("Unable to read the CPU report", { error: error instanceof Error ? error.message : String(error) });
  }
  try {
    const [metadata, values] = await Promise.all([registerMetadata(ctx, 0), ctx.client.viceRegistersGet(0)]);
    const registers = cpuRegisters(values, metadata);
    if (!metadata.some((entry) => entry.name.toUpperCase() === "PC")) return state;
    return { ...state, pc: `$${registers.pc.toString(16).toUpperCase().padStart(4, "0")}`, regs: registersLine(registers) };
  } catch (error) {
    if (error instanceof ViceSessionLostError) throw error;
    return state;
  }
}

/** Enabled checkpoints that can stop the CPU, as text. A program start keeps them, so its result names them. */
export async function activeCheckpoints(ctx: ToolExecutionContext): Promise<string[]> {
  try {
    // Without a debug session no stopping checkpoint exists, and VICE is not asked.
    if (!(await ctx.client.viceWaitForStop(0)).session) return [];
    const symbols = getViceSymbols();
    return (await ctx.client.viceCheckpointList()).filter((entry) => entry.enabled && entry.stopOnHit).map((entry) => {
      const kinds = (["execute", "load", "store"] as const).filter((kind) => entry.operations[kind]).join("/");
      const label = labelsOf(ctx.client).get(entry.id);
      return `${entry.id} ${kinds} ${place(entry.start, symbols)}${entry.end === entry.start ? "" : `-$${entry.end.toString(16).toUpperCase().padStart(4, "0")}`}${label ? ` "${label}"` : ""}`;
    });
  } catch {
    return [];
  }
}

export function withActiveCheckpoints(result: ToolRunResult, active: readonly string[]): ToolRunResult {
  if (active.length === 0) return result;
  const note = `Checkpoints from before are still active: ${active.join(", ")}. Remove them with c64_debug delete_checkpoint.`;
  const { structuredContent } = result;
  const data = structuredContent?.data;
  return {
    ...result,
    content: [...result.content, { type: "text", text: note }],
    ...(structuredContent && data && typeof data === "object" ? { structuredContent: { ...structuredContent, data: { ...data, activeCheckpoints: active } } } : {}),
  };
}
