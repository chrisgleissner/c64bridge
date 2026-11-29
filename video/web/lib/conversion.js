// The data of the SIDWave conversion view (ROUND2.md section 9), from the recorded `formats` result. Pure: the music
// component draws it and check 20 compares it with the recording.

/** SIDWave itself is the hub of the view. */
export const HUB = "sidwave";

/** One row per recorded format, with every field that the view draws. */
export function conversionView(formats) {
  return formats.map((format) => ({
    id: format.id,
    read: format.read,
    write: format.write,
    approximate: format.approximate === true,
    writeNeeds: format.writeNeeds ?? null,
    experimental: /^experimental/i.test(format.approximateNote ?? ""),
    // ROUND2.md section 9: every write except sid and prg is marked as lossy.
    lossy: format.write === true && format.id !== "sid" && format.id !== "prg",
    losses: format.losses ?? "",
  }));
}

/** The two columns: formats that are read (complete imports first, then experimental ones) and formats written. */
export function columnsOf(rows) {
  const others = rows.filter((row) => row.id !== HUB);
  const rank = (row) => (!row.approximate ? 0 : row.experimental ? 1 : 2);
  const driver = (row) => (row.writeNeeds ? 1 : 0);
  return {
    reads: others.filter((row) => row.read !== "no" && row.read !== false).sort((a, b) => rank(a) - rank(b)),
    writes: others.filter((row) => row.write === true).sort((a, b) => driver(a) - driver(b)),
  };
}
