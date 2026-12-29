// Machine run profile (roadmap T4): turbo, REU, Command Interface, SIDs and video standard for one run.
//
// A profile is planned for the active backend (Ultimate configuration items or VICE resources), the
// affected configuration categories are snapshotted to a file, the plan is applied, the run happens, and
// the snapshot is restored, also when the run fails. Entries that a backend cannot honour are returned
// as `unsupported` with the reason; they are never applied silently.
import fs from "node:fs";
import path from "node:path";
import { parseNumericLiteral } from "./numericArg.js";
import { ToolError, ToolExecutionError, ToolValidationError } from "./tools/errors.js";
import type { ToolExecutionContext, ToolRunResult } from "./tools/types.js";
import { itemsMissingFromSnapshot, writeConfigSnapshot, type KeptProfile } from "./tools/meta/config.js";
import { metaModule } from "./tools/meta/index.js";
import { normalizeConfigInventory } from "./tools/meta/configInventory.js";
import { refuseInputAsOutput, resolveHostPath } from "./hostPaths.js";
import { createDefaultRunDirectory } from "./runArtifacts.js";
import { ultimateSidSettings } from "./sidsourcePlaybackConfig.js";
import { machineResetInfo } from "./vice/resourcePolicy.js";

export interface MachineProfile {
  /** CPU speed in MHz; 1 switches the turbo off. */
  readonly turbo?: number;
  readonly reu?: { readonly sizeMb: number; readonly image?: string };
  readonly commandInterface?: boolean;
  readonly sids?: ReadonlyArray<{ readonly address: number; readonly model?: "6581" | "8580" }>;
  readonly videoStandard?: "PAL" | "NTSC";
}

export type ProfileSettings = Record<string, Record<string, string | number>>;
export interface UnsupportedEntry { readonly item: string; readonly reason: string }
export interface ProfilePlan { readonly settings: ProfileSettings; readonly unsupported: UnsupportedEntry[] }

/** Speeds the firmware offers; Ultimate 64 / Elite lack 64, Elite II and C64 Ultimate lack 5. Checked against the device when it reports its values. */
const TURBO_MHZ = [1, 2, 3, 4, 5, 6, 8, 10, 12, 14, 16, 20, 24, 32, 40, 48, 64];
const REU_SIZES_MB = [0.125, 0.25, 0.5, 1, 2, 4, 8, 16];
const MAX_SIDS = 10;

export const U64_STORES = ["U64 Specific Settings", "C64U Specific Settings"] as const;
export const CARTRIDGE_STORE = "C64 and Cartridge Settings";
const VICE_STORE = "VICE";

function invalid(message: string, field: string): never {
  throw new ToolValidationError(message, { path: `$.machine${field}` });
}

function parseAddress(value: unknown, field: string): number {
  const address = typeof value === "string" ? parseNumericLiteral(value, `$.machine${field}`) : value;
  const aligned = typeof address === "number" && Number.isInteger(address) && address % 0x20 === 0;
  // $D800-$DBFF is colour RAM and $DC00-$DDFF holds the CIAs; no SID can be mapped there.
  const mappable = aligned && ((address >= 0xd400 && address <= 0xd7e0) || (address >= 0xde00 && address <= 0xdfe0));
  if (!mappable) {
    invalid("SID address must be a multiple of $20 in $D400-$D7E0 or $DE00-$DFE0, as a number or a string such as \"$D420\".", field);
  }
  return address as number;
}

/** Validates the `machine` argument; unknown keys are rejected so that a misspelt entry is not ignored. */
export function parseMachineProfile(value: unknown): MachineProfile {
  if (value === null || typeof value !== "object" || Array.isArray(value)) invalid("machine must be an object.", "");
  const input = value as Record<string, unknown>;
  const known = ["turbo", "reu", "commandInterface", "sids", "videoStandard"];
  for (const key of Object.keys(input)) if (!known.includes(key)) invalid(`Unknown machine entry "${key}". Known: ${known.join(", ")}.`, `.${key}`);
  const profile: { -readonly [K in keyof MachineProfile]: MachineProfile[K] } = {};
  if (input.turbo !== undefined) {
    if (typeof input.turbo !== "number" || !TURBO_MHZ.includes(input.turbo)) invalid(`turbo is a CPU speed in MHz (1 = off): ${TURBO_MHZ.join(", ")}.`, ".turbo");
    profile.turbo = input.turbo;
  }
  if (input.reu !== undefined) {
    const reu = input.reu as Record<string, unknown> | null;
    if (reu === null || typeof reu !== "object" || Array.isArray(reu)) invalid("reu must be an object { sizeMb, image? }.", ".reu");
    for (const key of Object.keys(reu)) if (key !== "sizeMb" && key !== "image") invalid(`Unknown reu entry "${key}". Known: sizeMb, image.`, `.reu.${key}`);
    if (typeof reu.sizeMb !== "number" || !REU_SIZES_MB.includes(reu.sizeMb)) invalid(`reu.sizeMb is one of ${REU_SIZES_MB.join(", ")}.`, ".reu.sizeMb");
    if (reu.image !== undefined && (typeof reu.image !== "string" || reu.image.length === 0 || reu.image.length > 4096)) invalid("reu.image must be a non-empty path string.", ".reu.image");
    profile.reu = { sizeMb: reu.sizeMb, ...(reu.image !== undefined ? { image: reu.image as string } : {}) };
  }
  if (input.commandInterface !== undefined) {
    if (typeof input.commandInterface !== "boolean") invalid("commandInterface must be true or false.", ".commandInterface");
    profile.commandInterface = input.commandInterface;
  }
  if (input.sids !== undefined) {
    if (!Array.isArray(input.sids) || input.sids.length === 0 || input.sids.length > MAX_SIDS) invalid(`sids is a list of 1 to ${MAX_SIDS} entries { address, model? }.`, ".sids");
    const seen = new Set<number>();
    profile.sids = input.sids.map((entry, index) => {
      const field = `.sids[${index}]`;
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) invalid("A sids entry is { address, model? }.", field);
      const sid = entry as Record<string, unknown>;
      for (const key of Object.keys(sid)) if (key !== "address" && key !== "model") invalid(`Unknown sids entry "${key}". Known: address, model.`, `${field}.${key}`);
      const address = parseAddress(sid.address, `${field}.address`);
      if (seen.has(address)) invalid(`SID address $${address.toString(16).toUpperCase()} appears twice.`, `${field}.address`);
      seen.add(address);
      if (sid.model !== undefined && sid.model !== "6581" && sid.model !== "8580") invalid("model is \"6581\" or \"8580\".", `${field}.model`);
      return { address, ...(sid.model !== undefined ? { model: sid.model as "6581" | "8580" } : {}) };
    });
  }
  if (input.videoStandard !== undefined) {
    if (input.videoStandard !== "PAL" && input.videoStandard !== "NTSC") invalid("videoStandard is \"PAL\" or \"NTSC\".", ".videoStandard");
    profile.videoStandard = input.videoStandard;
  }
  if (Object.keys(profile).length === 0) invalid("machine is empty; name at least one of " + known.join(", ") + ".", "");
  return profile;
}

const reuSizeLabel = (sizeMb: number) => (sizeMb < 1 ? `${sizeMb * 1024} KB` : `${sizeMb} MB`);
const hex = (address: number) => `$${address.toString(16).toUpperCase()}`;

const REU_IMAGE_ULTIMATE = "the firmware loads REU Preload Image only when its volume is mounted, not when a profile is applied; load the image from the program with UCI LOAD_REU (c64://ultimate/reu)";
const SID_MODEL_ULTIMATE = "the Ultimate has no SID model item; it has a filter curve per UltiSID in store UltiSID Configuration (c64://ultimate/multisid)";

/** Stores of an Ultimate configuration that the plan needs. Absent stores make their entries unsupported. */
export interface UltimateStores {
  /** Name of the store with Turbo Control, CPU Speed and System Mode; undefined when the device has none. */
  readonly u64?: string;
  readonly cartridge?: string;
  /** Names of all stores, for the SID address stores. */
  readonly all: readonly string[];
  /** CPU Speed labels exactly as the device reports them (for example " 4" with a leading space), when it reports them. */
  readonly speeds?: readonly string[];
}

export function planUltimateProfile(profile: MachineProfile, stores: UltimateStores): ProfilePlan {
  const settings: ProfileSettings = {};
  const unsupported: UnsupportedEntry[] = [];
  const put = (store: string, item: string, value: string | number) => { (settings[store] ??= {})[item] = value; };
  const missing = (item: string, store: string) => unsupported.push({ item, reason: `store "${store}" is not present on this device` });

  if (profile.turbo !== undefined) {
    if (stores.u64 === undefined) missing("turbo", U64_STORES[0]);
    else if (profile.turbo === 1) put(stores.u64, "Turbo Control", "Off");
    else {
      const label = stores.speeds === undefined ? String(profile.turbo) : stores.speeds.find((entry) => entry.trim().replace(/\s*MHz$/i, "") === String(profile.turbo));
      if (label === undefined) {
        unsupported.push({ item: "turbo", reason: `this device offers CPU Speed ${stores.speeds!.map((entry) => entry.trim()).join(", ")}, not ${profile.turbo}` });
      } else {
        // Manual plus CPU Speed works on every product; the registers mode label differs by product.
        // The label is sent as the device reports it, including padding.
        put(stores.u64, "Turbo Control", "Manual");
        put(stores.u64, "CPU Speed", label);
      }
    }
  }
  if (profile.videoStandard !== undefined) {
    if (stores.u64 === undefined) missing("videoStandard", U64_STORES[0]);
    else put(stores.u64, "System Mode", profile.videoStandard);
  }
  if (profile.commandInterface !== undefined) {
    if (stores.cartridge === undefined) missing("commandInterface", CARTRIDGE_STORE);
    else put(stores.cartridge, "Command Interface", profile.commandInterface ? "Enabled" : "Disabled");
  }
  if (profile.reu !== undefined) {
    if (stores.cartridge === undefined) missing("reu", CARTRIDGE_STORE);
    else {
      put(stores.cartridge, "RAM Expansion Unit", "Enabled");
      put(stores.cartridge, "REU Size", reuSizeLabel(profile.reu.sizeMb));
      if (profile.reu.image !== undefined) unsupported.push({ item: "reu.image", reason: REU_IMAGE_ULTIMATE });
    }
  }
  if (profile.sids !== undefined) {
    for (const sid of profile.sids) if (sid.model !== undefined) unsupported.push({ item: `sids ${hex(sid.address)} model`, reason: SID_MODEL_ULTIMATE });
    try {
      const map = ultimateSidSettings(profile.sids.map((sid) => sid.address));
      const actual = (store: string) => stores.all.find((name) => name.toLowerCase() === store.toLowerCase());
      const absent = Object.keys(map).find((store) => actual(store) === undefined);
      if (absent !== undefined) unsupported.push({ item: "sids", reason: `store "${absent}" is not present on this device` });
      else for (const [store, items] of Object.entries(map)) for (const [item, value] of Object.entries(items)) put(actual(store)!, item, value);
    } catch (error) {
      unsupported.push({ item: "sids", reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { settings, unsupported };
}

export function planViceProfile(profile: MachineProfile): ProfilePlan {
  const items: Record<string, string | number> = {};
  const unsupported: UnsupportedEntry[] = [];
  if (profile.turbo !== undefined && profile.turbo !== 1) {
    unsupported.push({ item: "turbo", reason: "VICE has no Ultimate turbo registers or CPU speed setting" });
  }
  if (profile.commandInterface !== undefined) {
    unsupported.push({ item: "commandInterface", reason: "VICE has no Ultimate Command Interface (UCI)" });
  }
  if (profile.videoStandard !== undefined) items.MachineVideoStandard = profile.videoStandard === "PAL" ? 1 : 2;
  if (profile.reu !== undefined) {
    items.REU = 1;
    items.REUsize = profile.reu.sizeMb * 1024;
    if (profile.reu.image !== undefined) {
      unsupported.push({ item: "reu.image", reason: "REUfilename names a host file, which the resource policy refuses (c64://vice/binary-monitor-spec); the REU starts empty" });
    }
  }
  if (profile.sids !== undefined) {
    if (!profile.sids.some((sid) => sid.address === 0xd400)) invalid("VICE needs a primary SID at $D400.", ".sids");
    const extras = profile.sids.filter((sid) => sid.address !== 0xd400);
    items.SidStereo = extras.length;
    extras.forEach((sid, index) => { items[`Sid${index + 2}AddressStart`] = sid.address; });
    const models = profile.sids.filter((sid) => sid.model !== undefined);
    if (models.length > 0) {
      const first = models[0]!.model!;
      items.SidModel = first === "6581" ? 0 : 1;
      if (models.some((sid) => sid.model !== first)) {
        unsupported.push({ item: "sids model", reason: `C64 Bridge sets one VICE SidModel for all SIDs; ${first} is applied to all` });
      }
    }
  }
  return { settings: Object.keys(items).length > 0 ? { [VICE_STORE]: items } : {}, unsupported };
}

/** Renders the sidecar `.cfg` (data/gamedev/toolchain.md section 7). The text names no device, so it holds only items valid on every product, plus warnings. */
export function renderCfg(profile: MachineProfile): { text: string; warnings: string[]; unsupported: UnsupportedEntry[] } {
  const warnings: string[] = [];
  const plan = planUltimateProfile(profile, { u64: U64_STORES[0], cartridge: CARTRIDGE_STORE, all: ["SID Addressing", "SID Sockets Configuration", "Audio Mixer"] });
  if (profile.turbo !== undefined && profile.turbo > 48) {
    warnings.push(`CPU Speed=${profile.turbo} exists on Ultimate 64 Elite II and C64 Ultimate only; on an Ultimate 64 (MK1) the line is skipped as an error.`);
  }
  if (profile.turbo !== undefined && profile.turbo === 5) {
    warnings.push("CPU Speed=5 exists on Ultimate 64 (MK1) only; on Elite II and C64 Ultimate the line is skipped as an error.");
  }
  const lines = ["# Written by c64bridge c64_config write_cfg (the store name U64 Specific Settings also matches a C64 Ultimate)"];
  for (const [store, items] of Object.entries(plan.settings)) {
    lines.push(`[${store}]`);
    for (const [item, value] of Object.entries(items)) lines.push(`${item}=${value}`);
  }
  return { text: `${lines.join("\n")}\n`, warnings, unsupported: plan.unsupported };
}

/** The sidecar path: the program's file name with the extension `.cfg`, in the same directory. */
export function sidecarCfgPath(prgPath: string): string {
  const parsed = path.parse(prgPath);
  return path.join(parsed.dir, `${parsed.name}.cfg`);
}

export function writeCfgFile(prgPath: string, profile: MachineProfile, overwrite = false) {
  const source = resolveHostPath(prgPath, { purpose: "read" });
  if (!fs.existsSync(path.dirname(source))) throw new ToolValidationError(`Directory of prgPath does not exist: ${path.dirname(source)}`, { path: "$.prgPath" });
  if (!fs.existsSync(source) || !fs.statSync(source).isFile()) throw new ToolValidationError(`prgPath does not name an existing file: ${source}`, { path: "$.prgPath" });
  const target = resolveHostPath(sidecarCfgPath(source), { purpose: "write" });
  refuseInputAsOutput([target], [source], "$.prgPath");
  const rendered = renderCfg(profile);
  try {
    fs.writeFileSync(target, rendered.text, { encoding: "utf8", flag: overwrite ? "w" : "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new ToolValidationError(`${target} exists; pass overwrite: true to replace it.`, { path: "$.overwrite" });
    }
    throw error;
  }
  return { path: target, text: rendered.text, warnings: rendered.warnings, unsupported: rendered.unsupported };
}

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

async function planFor(profile: MachineProfile, ctx: ToolExecutionContext): Promise<ProfilePlan> {
  if (ctx.platform.id === "vice") return planViceProfile(profile);
  const names = normalizeConfigInventory(await ctx.client.configsList()).map(({ category }) => category);
  const find = (...wanted: readonly string[]) => names.find((name) => wanted.some((w) => w.toLowerCase() === name.toLowerCase()));
  const u64 = find(...U64_STORES);
  let speeds: string[] | undefined;
  if (profile.turbo !== undefined && u64 !== undefined) {
    // The firmware reports the labels of an enum item next to its current value.
    const reply = object(await ctx.client.configGet(u64, "CPU Speed").catch(() => undefined));
    const entry = object(object(reply?.[u64])?.["CPU Speed"]);
    if (Array.isArray(entry?.values)) speeds = entry.values.map((value) => String(value));
  }
  return planUltimateProfile(profile, { ...(u64 ? { u64 } : {}), ...(find(CARTRIDGE_STORE) ? { cartridge: find(CARTRIDGE_STORE)! } : {}), all: names, ...(speeds ? { speeds } : {}) });
}

export interface ProfileSession {
  readonly snapshotPath: string;
  readonly applied: ProfileSettings;
  readonly unsupported: readonly UnsupportedEntry[];
  /** Set when VICE power-cycled the C64 for the profile, with a note for the caller. */
  readonly reset: ReturnType<typeof machineResetInfo>;
  /** Restores every item of the snapshot that differs from the device now. Safe to call twice. */
  restore(): Promise<void>;
  /** Deletes the snapshot directory when this session created it; call only after a successful restore. */
  discard(): void;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

function failed(result: ToolRunResult, what: string): never {
  const text = result.content.map((entry) => (entry.type === "text" ? entry.text : "")).join(" ").slice(0, 500);
  throw new ToolExecutionError(`${what} failed: ${text}`);
}

/**
 * Error path: restores the snapshot. Returns an error that names the original failure and, when the
 * restore failed too, says so and gives the snapshot path. `snapshotPath` is in the details either way.
 */
async function restoreAfterFailure(session: ProfileSession, original: unknown, ctx: ToolExecutionContext): Promise<ToolExecutionError> {
  let restoreFailure: string | undefined;
  try {
    await session.restore();
    session.discard();
  } catch (error) {
    restoreFailure = messageOf(error);
    ctx.logger.error("Machine profile restore failed", { snapshotPath: session.snapshotPath, error: restoreFailure });
  }
  const base = original instanceof ToolError ? original.details ?? {} : {};
  const message = restoreFailure === undefined
    ? `${messageOf(original)} (the configuration was restored)`
    : `${messageOf(original)}. Restoring the configuration also failed: ${restoreFailure}. Restore it with c64_config restore from ${session.snapshotPath}.`;
  return new ToolExecutionError(message, {
    details: { ...base, snapshotPath: session.snapshotPath, restored: restoreFailure === undefined, ...(restoreFailure ? { restoreError: restoreFailure } : {}) },
    cause: original,
  });
}

/** The profile that stays on a backend after the call, per client: its values are not the original ones for the next snapshot. */
const keptProfiles = new WeakMap<object, Map<string, KeptProfile>>();

/**
 * Applies a profile that stays after the call. Its snapshot holds the values from before an earlier kept profile that is
 * still in effect, so that restoring the last handle returns to the original configuration.
 */
export async function openKeptProfile(profile: MachineProfile, ctx: ToolExecutionContext): Promise<ProfileSession> {
  const backend = ctx.platform?.id ?? "vice";
  const perBackend = keptProfiles.get(ctx.client) ?? new Map<string, KeptProfile>();
  keptProfiles.set(ctx.client, perBackend);
  const earlier = perBackend.get(backend);
  const session = await openMachineProfile(profile, ctx, undefined, earlier);
  const applied: ProfileSettings = { ...(earlier?.applied as ProfileSettings | undefined) };
  for (const [category, items] of Object.entries(session.applied)) applied[category] = { ...applied[category], ...items };
  perBackend.set(backend, { path: session.snapshotPath, applied });
  return session;
}

/**
 * Snapshots the affected categories to `snapshotPath` (default: a new run directory) and applies the
 * profile. Nothing is written to the backend when the snapshot lacks the value of an item that the
 * profile changes, because that item could not be restored.
 */
export async function openMachineProfile(profile: MachineProfile, ctx: ToolExecutionContext, snapshotPath?: string, kept?: KeptProfile): Promise<ProfileSession> {
  const plan = await planFor(profile, ctx);
  const categories = [...new Set([...Object.keys(plan.settings), ...Object.keys(kept?.applied ?? {})])];
  const generated = snapshotPath === undefined;
  const file = generated
    ? path.join(await createDefaultRunDirectory("profile"), "snapshot.json")
    : resolveHostPath(snapshotPath, { purpose: "write" });
  // A profile with nothing to apply still writes a snapshot, so that the handle is uniform.
  const discard = () => {
    if (generated) fs.rmSync(path.dirname(file), { recursive: true, force: true });
  };
  let missing: string[];
  try {
    const saved = await writeConfigSnapshot(ctx.client, file, { categories, ...(kept ? { kept } : {}) });
    missing = itemsMissingFromSnapshot(plan.settings, saved.categories);
  } catch (error) {
    discard();
    throw error;
  }
  if (missing.length > 0) {
    discard();
    const needs = missing.some((item) => /Sid(9|10)AddressStart/.test(item)) ? `${profile.sids!.length} SIDs need VICE 3.11 or later; this VICE supports at most 8. ` : "";
    throw new ToolExecutionError(`${needs}The machine profile was not applied and no setting was changed: the current value of these settings could not be read, so they could not be restored: ${missing.join("; ")}`, {
      details: { unreadable: missing },
    });
  }
  let restored = false;
  let reset: ProfileSession["reset"] = {};
  const session: ProfileSession = {
    get reset() { return reset; },
    snapshotPath: file,
    applied: plan.settings,
    unsupported: plan.unsupported,
    async restore() {
      if (restored) return;
      const result = await metaModule.invoke("config_snapshot_and_restore", { action: "restore", path: file }, ctx);
      if (result.isError) failed(result, `Restoring the configuration from ${file}`);
      restored = true;
    },
    discard,
  };
  if (Object.keys(plan.settings).length > 0) {
    let failure: unknown;
    try {
      const outcome = await ctx.client.configBatchUpdate(plan.settings);
      reset = machineResetInfo(outcome.details);
      if (!outcome.success) failure = new ToolExecutionError("The device refused the machine profile", { details: { result: outcome.details as Record<string, unknown> | undefined } });
    } catch (error) {
      failure = error;
    }
    if (failure !== undefined) throw await restoreAfterFailure(session, failure, ctx);
  }
  return session;
}

export interface MachineRunInfo {
  readonly applied: ProfileSettings;
  readonly unsupported: readonly UnsupportedEntry[];
  readonly restored: boolean;
  /** Snapshot path to pass to c64_config restore; present when the profile was kept. */
  readonly restoreHandle?: string;
}

/**
 * Applies the profile, runs `start`, and keeps the profile while the started program runs. The
 * result carries `restoreHandle`, the snapshot path for `c64_config restore`. The configuration is
 * restored here only when the start throws or returns an error result.
 */
export async function keepMachineProfile(
  profile: MachineProfile,
  ctx: ToolExecutionContext,
  start: () => Promise<ToolRunResult>,
): Promise<ToolRunResult> {
  const session = await openKeptProfile(profile, ctx);
  let result: ToolRunResult;
  try {
    result = await start();
  } catch (error) {
    throw await restoreAfterFailure(session, error, ctx);
  }
  if (result.isError) {
    const outcome = await restoreAfterFailure(session, new ToolExecutionError("The program did not start"), ctx);
    const note = (outcome.details as { restored: boolean }).restored
      ? "Machine profile: the start was not confirmed and the configuration was restored."
      : `Machine profile: the start was not confirmed and restoring the configuration failed (${(outcome.details as { restoreError: string }).restoreError}). Restore it with c64_config restore from ${session.snapshotPath}.`;
    return { ...result, content: [...result.content, { type: "text", text: note }], metadata: { ...(result.metadata ?? {}), machine: { snapshotPath: session.snapshotPath, restored: (outcome.details as { restored: boolean }).restored } } };
  }
  return attachMachineInfo(result, { applied: session.applied, unsupported: session.unsupported, restored: false, restoreHandle: session.snapshotPath });
}

/**
 * Runs `run` with the profile applied. The configuration is restored afterwards, also when `run` throws
 * or returns an error result. When the restore itself fails, the error names the snapshot file.
 */
export async function withMachineProfile(
  profile: MachineProfile,
  ctx: ToolExecutionContext,
  run: () => Promise<ToolRunResult>,
): Promise<ToolRunResult> {
  const session = await openMachineProfile(profile, ctx);
  let result: ToolRunResult;
  try {
    result = await run();
  } catch (error) {
    throw await restoreAfterFailure(session, error, ctx);
  }
  try {
    await session.restore();
  } catch (error) {
    ctx.logger.error("Machine profile restore failed", { snapshotPath: session.snapshotPath, error: messageOf(error) });
    throw new ToolExecutionError(`The run finished, but restoring the configuration failed: ${messageOf(error)}. Restore it with c64_config restore from ${session.snapshotPath}.`, {
      details: { snapshotPath: session.snapshotPath, restored: false, restoreError: messageOf(error) },
    });
  }
  session.discard();
  return attachMachineInfo(result, { applied: session.applied, unsupported: session.unsupported, restored: true });
}

function attachMachineInfo(result: ToolRunResult, info: MachineRunInfo): ToolRunResult {
  const data = object(result.structuredContent?.data);
  const count = Object.values(info.applied).reduce((sum, items) => sum + Object.keys(items).length, 0);
  const note = `Machine profile: ${count} item(s) applied${info.restored ? " and restored" : `; call c64_config restore with path ${info.restoreHandle} when done (restoreHandle)`}`
    + (info.unsupported.length > 0 ? `; unsupported: ${info.unsupported.map((entry) => entry.item).join(", ")}` : "") + ".";
  return {
    ...result,
    content: [...result.content, { type: "text", text: note }],
    ...(data ? { structuredContent: { type: "json", data: { ...data, machine: info } } } : {}),
    metadata: { ...(result.metadata ?? {}), machine: info },
    wire: { ...result.wire, shown: { ...result.wire?.shown, machine: { ...info, restoreHandle: undefined } } }, // the note names the file
  };
}

/** Splits `machine` from the arguments of an operation that accepts it. */
export function takeMachineArg<T extends Record<string, unknown>>(args: T): { rest: Omit<T, "machine">; profile?: MachineProfile } {
  const { machine, ...rest } = args;
  return { rest, ...(machine !== undefined ? { profile: parseMachineProfile(machine) } : {}) };
}
