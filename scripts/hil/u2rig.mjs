// The U2 rig: an Ultimate II-family cartridge in the cartridge port of a C64 Ultimate (the host). Shared by the release
// gate (scripts/hil/run.mjs) and the knowledge runner (scripts/hil/knowledge/run.mjs).
//
// While the U2 runs, the host's "C64 and Cartridge Settings / Cartridge Preference" is External: with Auto the U2
// runners are reported to fail (TOOL-009). The value is set at runtime only (a REST PUT, never saved to flash) and set
// back afterwards; the host's configuration is then compared with a snapshot taken before the change.

import { productTarget } from "../knowledge.mjs";
import { BASIC_STUB, makeContext } from "./knowledge/device.mjs";
import { FRAMES_50, parseSlot, uciProgram } from "./knowledge/uci-asm.mjs";

export const CARTRIDGE_PREFERENCE = Object.freeze({ category: "C64 and Cartridge Settings", item: "Cartridge Preference", value: "External" });

/**
 * Switches the host to the external cartridge. `host` is an adapter over the host's configuration:
 *   get(category, item) -> current value; set(category, item, value) (throws on failure); snapshot() -> handle;
 *   diff(handle) -> list of differences (empty when the configuration equals the snapshot); reset() (optional).
 * The snapshot is taken and the original value read before anything is written; when the value cannot be read this throws
 * and nothing was written. When the preference is not External yet, it is set and, with `reset`, the host machine is reset
 * so that the C64 starts with the U2 on the bus. Returns { snapshot, original, changed, setError? }: a failed set is
 * reported in setError (leaveU2Rig still sets the original value back and compares the snapshot).
 */
export async function enterU2Rig(host) {
  const { category, item, value } = CARTRIDGE_PREFERENCE;
  const snapshot = await host.snapshot();
  const original = await host.get(category, item);
  if (typeof original !== "string" || !original) throw new Error(`cannot read the host's ${category} / ${item} (got ${JSON.stringify(original)}); nothing was written`);
  const rig = { snapshot, original, changed: false };
  if (original === value) return rig;
  try {
    rig.changed = true;
    await host.set(category, item, value);
    const configured = await host.get(category, item);
    if (configured !== value) throw new Error(`expected ${item} ${value}, got ${JSON.stringify(configured)}`);
    if (host.reset) await host.reset();
  } catch (e) { rig.setError = String(e?.message ?? e); }
  return rig;
}

/**
 * Sets the original Cartridge Preference back (and resets the host when it was changed and `reset` is given), then
 * compares the host's configuration with the snapshot of enterU2Rig. Returns { clean, diff, problems }; clean only when
 * every step succeeded and the diff is empty.
 */
export async function leaveU2Rig(host, rig) {
  const { category, item } = CARTRIDGE_PREFERENCE;
  const problems = [];
  if (rig.changed) {
    try {
      await host.set(category, item, rig.original);
      if (host.reset) await host.reset();
    } catch (e) { problems.push(`setting ${item} back to ${rig.original} failed: ${e?.message ?? e}`); }
  } else if (rig.resetOnLeave && host.reset) {
    // A failed preflight leaves its probe program in its end loop and no case resets the machine afterwards.
    try { await host.reset(); } catch (e) { problems.push(`resetting the host after the failed preflight failed: ${e?.message ?? e}`); }
  }
  let diff = [];
  try { diff = await host.diff(rig.snapshot); }
  catch (e) { problems.push(`comparing the host configuration with the snapshot failed: ${e?.message ?? e}`); }
  return { clean: !problems.length && !diff.length, diff, problems };
}


export function diffSnapshots(a, b) {
  const d = [];
  for (const c of new Set([...Object.keys(a), ...Object.keys(b)])) {
    for (const k of new Set([...Object.keys(a[c] ?? {}), ...Object.keys(b[c] ?? {})])) {
      if (JSON.stringify(a[c]?.[k]) !== JSON.stringify(b[c]?.[k])) d.push(`${c}/${k}: ${JSON.stringify(a[c]?.[k])} -> ${JSON.stringify(b[c]?.[k])}`);
    }
  }
  return d;
}

/**
 * Write every item that differs between `before` and `after` back to its value in `before`. A failed case can leave
 * an item changed that it never registered through configSet; the next run would then take that state as its
 * baseline. Items present on only one side are reported, not written. Returns { restored, failed }.
 */
export async function restoreSnapshot(be, before, after) {
  const restored = [], failed = [];
  for (const c of new Set([...Object.keys(before), ...Object.keys(after)])) {
    for (const k of new Set([...Object.keys(before[c] ?? {}), ...Object.keys(after[c] ?? {})])) {
      const a = before[c]?.[k], b = after[c]?.[k];
      if (JSON.stringify(a) === JSON.stringify(b)) continue;
      if (a === undefined || b === undefined) { failed.push(`${c}/${k}: present on one side only`); continue; }
      const value = a && typeof a === "object" ? a.current : a;
      try { await be.configPut(c, k, value); restored.push(`${c}/${k}`); }
      catch (e) { failed.push(`${c}/${k}: ${e?.message ?? e}`); }
    }
  }
  return { restored, failed };
}

/** Adapt the verified C64U backend to the rig configuration lifecycle. */
export function rigAdapter(hostBe) {
  return {
    get: (category, item) => hostBe.configGet(category, item),
    set: (category, item, value) => hostBe.configPut(category, item, value),
    reset: () => hostBe.reset(),
    snapshot: () => hostBe.snapshot(),
    diff: async (snap) => diffSnapshots(snap, await hostBe.snapshot()),
  };
}

const UCI = "Command Interface";
const DONE = 0xcfff;
const detectDisabled = `${FRAMES_50}
 ldx #0
nextProbe: lda $df1d
 and #$7f
 cmp #$49
 beq probeResult
 inx
 bne nextProbe
 lda #0
probeResult: sta $c000
`;

/** Require an open UCI bus with the U2 disabled and a U2 response with it enabled. */
export async function verifyU2Rig(ctx) {
  const { category } = CARTRIDGE_PREFERENCE;
  const original = await ctx.configGet(category, UCI);
  if (!["Disabled", "Enabled"].includes(original)) throw new Error(`cannot read the U2's ${UCI} setting (got ${JSON.stringify(original)})`);
  const probe = async (src, length) => {
    await ctx.writemem(DONE, [0]);
    await ctx.runPrg(src);
    await ctx.waitByte(DONE, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
    const bytes = await ctx.readmem(0xc000, length);
    if (bytes.length !== length) throw new Error(`U2 rig: short command-interface probe read (${bytes.length}/${length})`);
    return bytes;
  };
  const setInterface = async (value) => {
    const current = await ctx.configGet(category, UCI);
    if (current !== value) await ctx.configSet(category, UCI, value);
    const observed = await ctx.configGet(category, UCI);
    if (observed !== value) throw new Error(`U2 rig: expected ${value} for ${UCI}, got ${JSON.stringify(observed)}`);
  };
  let failure;
  try {
    await setInterface("Disabled");
    const [disabled] = await probe(uciProgram([], { stub: BASIC_STUB, recover: false, pre: detectDisabled }), 1);
    if (disabled !== 0) throw new Error("U2 rig: another command interface answers with the U2 disabled");

    await setInterface("Enabled");
    const slot = parseSlot(await probe(uciProgram([[0x04, 0x28, 0]], { stub: BASIC_STUB, recover: true }), 128));
    if (slot.timeout || !slot.status.startsWith("00") || productTarget(slot.resp) !== "u2") {
      throw new Error(`U2 rig: GET_HWINFO did not identify the cartridge (${JSON.stringify({ response: slot.resp, status: slot.status, timeout: slot.timeout })})`);
    }
  } catch (e) {
    failure = e;
  }
  // A failed restore is reported together with the preflight error, which it must not replace.
  try { await setInterface(original); }
  catch (e) {
    if (!failure) throw e;
    failure = new Error(`${failure.message}; restoring ${UCI} to ${original} also failed: ${e?.message ?? e}`, { cause: failure });
  }
  if (failure) throw failure;
}

/**
 * Runs the command-interface preflight `check` of an entered rig before any case. On failure the rig state is marked so
 * that leaveU2Rig resets the C64U, also when its Cartridge Preference was already External, and the error is rethrown.
 */
export async function preflightU2Rig(state, check) {
  try { await check(); }
  catch (e) { state.resetOnLeave = true; throw e; }
}

/** Run the U2 bus probe through the same REST-backed program and memory helpers as the knowledge cases. */
export async function checkU2Rig(backend, paths) {
  await verifyU2Rig(makeContext("u2", backend, paths).ctx);
}
