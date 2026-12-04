#!/usr/bin/env node
// Extracts the luminance of the built-in VICE 3.10 VIC-II palette into vice-3.10-palette.json (the oracle for the luminance table of
// data/graphics/petscii-style-guide.md). Nothing is copied except numbers and names.
//   src/viciisc/vicii-color.c   which colour table is compiled (TOBIAS_COLORS), vicii_colors_6569r5 and vicii_colors_8565r2 (luma per colour),
//                               and the chip models that select each palette in vicii_color_update_palette
//   src/video/video-resources.c factory value of ${CHIP}ExternalPalette (0: the built-in palette is used, not a palette file)
// Usage: node extract-vice-palette.mjs [--vice-src /path/to/vice-3.10]   (writes next to this script)
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const i = process.argv.indexOf("--vice-src");
const src = i > 0 ? process.argv[i + 1] : "/home/chris/dev/c64/vice-src/vice-3.10";
const read = (p) => fs.readFileSync(path.join(src, p), "utf8");
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

const color = read("src/viciisc/vicii-color.c");
const active = (name) => new RegExp(`^#define ${name}\\s*$`, "m").test(color);
const defines = { PEPTO_COLORS: active("PEPTO_COLORS"), COLODORE_COLORS: active("COLODORE_COLORS"), TOBIAS_COLORS: active("TOBIAS_COLORS") };
if (!defines.TOBIAS_COLORS || defines.PEPTO_COLORS || defines.COLODORE_COLORS) throw new Error("expected only TOBIAS_COLORS to be defined");

const tobias = color.slice(color.indexOf("#ifdef TOBIAS_COLORS"));
const table = (name) => {
  const m = new RegExp(`static video_cbm_color_t ${name}\\[VICII_NUM_COLORS\\] =\\s*\\{([\\s\\S]*?)\\};`).exec(tobias);
  const rows = [...m[1].matchAll(/\{\s*([0-9.]+) \* 256\.0,[^"]*"([^"]+)"/g)].map((r) => ({ name: r[2], luma: Number(r[1]) }));
  if (rows.length !== 16) throw new Error(`${name}: ${rows.length} colours`);
  return rows;
};
const t5 = table("vicii_colors_6569r5");
const t8565 = table("vicii_colors_8565r2");
if (JSON.stringify(t5) !== JSON.stringify(t8565)) throw new Error("6569R5 and 8565R2 differ in luma: record both");
const t1 = table("vicii_colors_6569r1");

const sw = /#ifdef TOBIAS_COLORS\s+switch \(vicii_resources\.model\) \{([\s\S]*?)default:/.exec(color)[1];
const models = {};
for (const m of sw.matchAll(/((?:case VICII_MODEL_\w+:[^\n]*\n\s*)+)cp = &(vicii_palette_\w+);/g)) {
  for (const c of m[1].matchAll(/case VICII_MODEL_(\w+):/g)) models[c[1]] = m[2];
}
const res = read("src/video/video-resources.c");
const ext = /resources_chip_palette_int\[\] =\s*\{\s*\{ NULL, (\d+),/.exec(res)[1];

const out = {
  schema: 1, generator: "test/fixtures/knowledge/vic-io/extract-vice-palette.mjs", source: "VICE 3.10 (registered as VICE in doc/knowledge/sources.md)",
  files: { "src/viciisc/vicii-color.c": sha(color), "src/video/video-resources.c": sha(res) },
  colorTableDefines: defines, externalPaletteFactoryValue: Number(ext), paletteByModel: models,
  luma6569r5: t5.map((r) => ({ colour: t5.indexOf(r), name: r.name, luma: r.luma })), luma6569r1: t1.map((r, n) => ({ colour: n, name: r.name, luma: r.luma })),
};
fs.writeFileSync(path.join(here, "vice-3.10-palette.json"), JSON.stringify(out, null, 1) + "\n");
console.log("wrote vice-3.10-palette.json", models);
