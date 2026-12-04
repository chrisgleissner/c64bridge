// The U2 rig: an Ultimate II-family cartridge in the cartridge port of a C64 Ultimate (the host). Shared by the release
// gate (scripts/hil/run.mjs) and the knowledge runner (scripts/hil/knowledge/run.mjs).
//
// While the U2 runs, the host's "C64 and Cartridge Settings / Cartridge Preference" is External: with Auto the U2
// runners are reported to fail (TOOL-009). The value is set at runtime only (a REST PUT, never saved to flash) and set
// back afterwards; the host's configuration is then compared with a snapshot taken before the change.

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
  }
  let diff = [];
  try { diff = await host.diff(rig.snapshot); }
  catch (e) { problems.push(`comparing the host configuration with the snapshot failed: ${e?.message ?? e}`); }
  return { clean: !problems.length && !diff.length, diff, problems };
}
