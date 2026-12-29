/** Fields that the SIDSource conversion view must show for each recorded format. */
export function conversionFormats(formats) {
  if (!Array.isArray(formats)) throw new TypeError("formats must be an array");
  return formats.map((format) => ({
    id: format.id,
    read: format.read,
    write: format.write,
    approximate: format.approximate === true,
    writeNeeds: format.writeNeeds ?? null,
  }));
}

/** Check 20: compare the conversion view with the recorded `formats` result. */
export function checkFormats(recorded, view) {
  // The registry can run before the music shot and view are present.
  if (recorded === undefined && view === undefined) return [];
  if (!Array.isArray(recorded) || !Array.isArray(view)) return ["formats: recorded result and view must both be arrays"];
  const failures = [];
  const expected = conversionFormats(recorded);
  const actual = conversionFormats(view);
  const ids = (rows) => rows.map((row) => row.id);
  for (const [label, rows] of [["recorded", expected], ["view", actual]]) {
    if (rows.some((row) => typeof row.id !== "string" || !row.id)) failures.push(`formats: ${label} has an invalid id`);
    if (new Set(ids(rows)).size !== rows.length) failures.push(`formats: ${label} has duplicate ids`);
  }
  const byId = new Map(actual.map((row) => [row.id, row]));
  for (const row of expected) {
    const match = byId.get(row.id);
    if (!match) { failures.push(`formats: view is missing ${row.id}`); continue; }
    for (const field of ["read", "write", "approximate", "writeNeeds"]) {
      if (match[field] !== row[field]) failures.push(`formats: ${row.id}.${field} differs from the recorded formats result`);
    }
  }
  for (const row of actual) if (!expected.some((item) => item.id === row.id)) failures.push(`formats: view has extra ${row.id}`);
  return failures;
}
