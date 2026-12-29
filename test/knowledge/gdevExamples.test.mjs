// examples/starfall/README.md and examples/pulse-guard/README.md: the documented build commands are run and the numbers
// of the READMEs are compared with the build outputs, the manifest, the scenarios and the sources.
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { toolRegistry } from "../../src/tools/registry/index.js";
import { defaultTapeAddress } from "../../src/testing/scenarioRunnerHardware.js";
import { parseSymbolFile } from "../../src/tools/translation/symbolRegistry.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const starfallReadme = read("examples/starfall/README.md").replace(/ ?<!--.*?-->/g, "");
const pulseReadme = read("examples/pulse-guard/README.md").replace(/ ?<!--.*?-->/g, "");
const manifest = JSON.parse(read("examples/starfall/c64project.json"));
const ctx = { client: { getAvailableBackends: () => ["vice"] }, platform: { id: "vice", features: [], limitedFeatures: [] }, rag: {}, logger: { info() {}, warn() {}, error() {}, debug() {} }, setPlatform() {} };

async function buildStarfall() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gdev-starfall-"));
  fs.cpSync(path.join(root, "examples/starfall"), dir, { recursive: true });
  const result = await toolRegistry.invoke("c64_project", { op: "build", dir }, ctx);
  assert.equal(result.isError, undefined, JSON.stringify(result.content));
  const data = JSON.parse(result.content[0].text);
  return { dir, build: data.data ?? data };
}

/** Rows `| \`name\` | $A-$B | n bytes ... |` of the segment table. */
export function segmentRows(markdown) {
  return markdown.split("\n").filter((l) => /^\| `(stub|sprites|code|music|screen_b|charset)` \|/.test(l)).map((l) => {
    const c = l.replace(/<!--.*?-->/g, "").split("|").slice(1, -1).map((x) => x.trim());
    const range = /`\$([0-9A-F]{4})-\$([0-9A-F]{4})`/.exec(c[1]);
    return { name: c[0].replace(/`/g, ""), start: parseInt(range[1], 16), end: parseInt(range[2], 16), used: c[2], content: c[3] };
  });
}

knowledgeTest(["GDEV-656", "GDEV-657", "GDEV-658", "GDEV-603", "GDEV-674"], "the Starfall build of the README works: 8.6 KB PRG, BASIC line 10 SYS 2061, segment table, labels, and the default tape addresses $2B00 and $4100", async () => {
  const { dir, build } = await buildStarfall();
  try {
    const prg = fs.readFileSync(build.prgPath);
    assert.equal((prg.length / 1000).toFixed(1), "8.6");
    assert.deepEqual([...prg.subarray(0, 12)], [0x01, 0x08, 0x0b, 0x08, 0x0a, 0x00, 0x9e, 0x32, 0x30, 0x36, 0x31, 0x00], "10 SYS 2061 at $0801");
    assert.match(starfallReadme, /`10 SYS 2061` at `\$0801`/);
    const labels = parseSymbolFile(fs.readFileSync(build.labelsPath, "utf8"));
    assert.equal(labels.get("start"), 0x0980);
    // Segment table: ranges from the manifest, used bytes from the build.
    const rows = segmentRows(starfallReadme);
    assert.equal(rows.length, 6);
    const used = Object.fromEntries(build.memoryMap.segments.map((s) => [s.name, s]));
    for (const row of rows) {
      const seg = used[row.name];
      assert.equal(seg.start, row.start, `${row.name} start`);
      assert.equal(seg.end, row.end, `${row.name} end`);
      const m = /^([\d,.]+)( KB| bytes)?/.exec(row.used);
      if (row.name === "music") assert.equal((seg.used / 1000).toFixed(1), m[1], "music size in KB");
      else assert.equal(seg.used, Number(m[1].replace(",", "")), `${row.name} used bytes`);
    }
    // the free bytes stated in the segment table and in the text are those of the build
    const free = Number(/\| `code` \| [^|]+ \| [\d,]+ bytes \((\d+) free\) \|/.exec(starfallReadme)?.[1]);
    assert.equal(used.code.free, free, `the code segment has ${free} free bytes`);
    assert.match(starfallReadme, new RegExp(`The code segment has ${used.code.free} bytes free`));
    assert.equal(used.music.start + 0x2991 - 0x1900, 0x2991);
    // Default input tape address of the hardware runner.
    const end = 0x0801 + prg.length - 2;
    assert.equal(defaultTapeAddress(end), 0x2b00);
    assert.equal(defaultTapeAddress(end, used.charset.end), 0x4100);
    assert.match(starfallReadme, /default tape address after the end of the PRG is `\$2B00`/);
    assert.match(starfallReadme, /goes after the highest segment end instead \(`\$4100`\)/);
    // Not in the PRG: screen B at $3000, the character set at $3800, the crash record at $CFF0, screen A at $0400.
    assert.equal(labels.get("crash_record"), 0xcff0);
    assert.equal(manifest.segments.find((s) => s.name === "screen_b").start, "$3000");
    assert.equal(manifest.segments.find((s) => s.name === "charset").start, "$3800");
    assert.ok(starfallReadme.includes("the crash record at `$CFF0`"));
    // Negative case: the old statement "one page after the page in which the PRG ends" would give $2A00.
    assert.notEqual(defaultTapeAddress(end), 0x2a00);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

knowledgeTest(["GDEV-659", "GDEV-661", "GDEV-662"], "the raster lines 30, 121 and 251 and the zone limits 108 and 136 of the README are the constants of main.asm", () => {
  const main = read("examples/starfall/src/main.asm");
  const constant = (name) => Number(new RegExp(`^${name}\\s*=\\s*(\\d+)`, "m").exec(main)[1]);
  assert.deepEqual([constant("LINE_A"), constant("LINE_B"), constant("LINE_C")], [30, 121, 251]);
  assert.deepEqual([constant("ZONE1_MAX"), constant("ZONE2_MIN")], [108, 136]);
  assert.match(starfallReadme, /\| `irq_a` \| 30 \|/);
  assert.match(starfallReadme, /\| `irq_b` \| 121 \|/);
  assert.match(starfallReadme, /\| `irq_c` \| 251 \|/);
  assert.match(starfallReadme, /Y up to 108/);
  assert.match(starfallReadme, /Y 136 or more/);
  assert.ok(constant("LINE_C") < 256 && constant("LINE_A") < 256 && constant("LINE_B") < 256, "all lines below 256");
});

knowledgeTest(["GDEV-675", "GDEV-676"], "the scenario table of the README lists the frame counts of the scenario files, and every scenario except the picture-hash ones asserts race_count = 0", () => {
  const frames = (name) => {
    const steps = JSON.parse(read(`examples/starfall/scenarios/${name}.json`));
    return Math.max(...steps.map((s) => s.frame)) + 1;
  };
  for (const [name, count] of [["start", 301], ["play", 209], ["gameover", 1771], ["soak", 3000], ["frames-pal", 401], ["frames-ntsc", 401]]) {
    assert.equal(frames(name), count, name);
  }
  assert.match(starfallReadme, /\| `start` \| 301 \|/);
  assert.match(starfallReadme, /\| `play` \| 209 \|/);
  assert.match(starfallReadme, /\| `gameover` \| 1771 \|/);
  assert.match(starfallReadme, /\| `soak` \| 3000 \|/);
  assert.match(starfallReadme, /\| `frames-pal`, `frames-ntsc` \| 401 \|/);
  for (const name of ["start", "play", "gameover", "soak"]) {
    const steps = JSON.parse(read(`examples/starfall/scenarios/${name}.json`));
    const raceChecks = steps.flatMap((s) => s.assert ?? []).filter((a) => a.memory?.at === "race_count" && a.memory.equals === 0);
    assert.ok(raceChecks.length > 0, `${name} asserts race_count = 0`);
  }
  assert.deepEqual(manifest.scenarios.sort(), ["scenarios/frames-ntsc.json", "scenarios/frames-pal.json", "scenarios/gameover.json", "scenarios/play.json", "scenarios/soak.json", "scenarios/start.json"]);
});

// ---------------------------------------------------------------------------------------------- Pulse Guard
knowledgeTest(["GDEV-690", "GDEV-691", "GDEV-693"], "node examples/pulse-guard/build.mjs works and reproduces the sizes and the player cycles of the README", () => {
  const run = spawnSync(process.execPath, ["examples/pulse-guard/build.mjs"], { cwd: root, encoding: "utf8", timeout: 120_000 });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const info = JSON.parse(read("examples/pulse-guard/out/pulse_guard.build.json"));
  const prg = fs.statSync(path.join(root, "examples/pulse-guard/out/pulse_guard.prg")).size;
  assert.equal(prg, 29_262);
  assert.equal(info.programBytes, 4748);
  assert.equal(info.player.imageBytes, 14_925);
  assert.equal(info.player.origin, 0x4000);
  assert.equal(info.player.end, 0x7a4c, "the player image ends at $7A4C");
  const labels = JSON.parse(read("examples/pulse-guard/out/pulse_guard.labels.json"));
  assert.equal(labels.sidsource_ram_end - labels.sidsource_ram, 413, "413 bytes of RAM behind the player image");
  assert.equal(labels.sidsource_ram, info.player.end + 1);
  assert.match(pulseReadme, /plus 413 bytes of RAM behind them/);
  assert.equal(info.effects.length, 9);
  assert.equal(info.cycles.worst, 5392);
  assert.equal(Math.round(info.cycles.average), 2245);
  assert.equal(info.cycles.worstWithEffects, 5507);
  assert.equal(info.cycles.sfxWorst, 395);
  assert.equal(info.cycles.upperBound, 7729);
  assert.equal((info.cycles.worst / 19_656 * 100).toFixed(0), "27");
  for (const text of ["| Average, SIDSource emulator, all songs | 2245 |", "| Worst, SIDSource emulator, music only | 5392 (27 % of a frame) |", "| Worst, SIDSource emulator, with an effect started on every call | 5507 |", "| Static upper bound reported by the compiler | 7729 |", "14 925\nbytes at `$4000`-`$7A4C`", "4748 bytes", "29 262 bytes", "A `sidsource_sfx` call costs at most 395 cycles"]) {
    assert.ok(pulseReadme.includes(text), `README: ${text}`);
  }
  // Negative case: a README with another worst case would be reported.
  assert.ok(!pulseReadme.replace("5392 (27 %", "5393 (27 %").includes("| Worst, SIDSource emulator, music only | 5392"));
});

knowledgeTest(["GDEV-695"], "the effect voices and the song tempi named in the Pulse Guard README are those of the score", () => {
  const yaml = read("examples/pulse-guard/pulse_guard.yaml");
  const voices = (name) => {
    const block = new RegExp(`^  ${name}:[^\\n]*\\n[\\s\\S]*?^    voices: \\[([^\\]]*)\\]`, "m").exec(yaml);
    return block[1].split(",").map((v) => Number(v.trim()));
  };
  assert.deepEqual(["shot", "ping", "bomb", "pickup"].map(voices), [[2], [2], [2], [2]]);
  assert.deepEqual(voices("explode"), [2, 1]);
  assert.deepEqual(voices("hurt"), [2, 1]);
  assert.deepEqual(voices("alarm"), [3, 2]);
  assert.deepEqual(voices("start"), [3]);
  assert.deepEqual(voices("blast"), [1, 2, 3]);
  assert.match(yaml, /name: title, tempo: 93\.98/);
  assert.match(yaml, /150\.37 BPM, 4\/4, A minor/);
  assert.match(yaml, /150\.37 BPM, 7\/8/);
  assert.match(pulseReadme, /Atmospheric, 94 BPM, E minor/);
  assert.match(pulseReadme, /Driving, 150 BPM, A minor/);
  assert.match(pulseReadme, /Boss fight, 7\/8 at 150 BPM, E Phrygian/);
});

knowledgeTest(["GDEV-662", "GDEV-678"], "the barrier lines of rows 9-10 follow from the screen geometry, and the headroom column of the Starfall README follows from its own cycle columns (arithmetic only: the cycle maxima have no retained raw data)", () => {
  // Text screen with Y scroll 3: row r covers lines 51 + 8r .. 58 + 8r (first display line of the 25-row window is 51).
  const rowLines = (r) => [51 + 8 * r, 58 + 8 * r];
  assert.deepEqual([rowLines(9)[0], rowLines(10)[1]], [123, 138]);
  // A hidden sprite with Y 109-135 and 12 used lines shows in lines Y+1 .. Y+12: 110-147; the barrier covers 16 of those 38 lines.
  const band = [109 + 1, 135 + 12];
  assert.deepEqual(band, [110, 147]);
  assert.equal(band[1] - band[0] + 1, 38);
  assert.match(starfallReadme, /\(lines 123-138\)/);
  assert.match(starfallReadme, /lines 110-147, and the barrier covers 16 of those 38 lines/);
  // Headroom of the main loop = frame cycles - wall time with irq_a and irq_b - irq_c, from the table's measured maxima.
  const frame = { pal: 63 * 312, ntsc: 65 * 263 };
  // The cycle figures are read from the README table rows, so the check follows a change of the table.
  const cells = (label) => {
    const section = starfallReadme.split("## Measured raster headroom")[1].split("\n## ")[0];
    const line = section.split("\n").find((l) => l.startsWith(`| ${label}`));
    assert.ok(line, `README row ${label}`);
    return line.split("|").slice(1, -1).map((c) => c.trim());
  };
  const num = (text) => Number(text.replace(/,/g, ""));
  const mainRow = cells("main loop, frame with a shift part");
  const irqRow = cells("`irq_c`");
  const wall = { pal: num(mainRow[1]), ntsc: num(mainRow[2]) };
  assert.equal(num(irqRow[1]), num(irqRow[2]), "irq_c costs the same on PAL and NTSC");
  const irqC = num(irqRow[1]);
  const head = (k) => frame[k] - wall[k] - irqC;
  const rounded = (k) => (Math.round(head(k) / 100) * 100).toLocaleString("en-US");
  assert.equal(mainRow[5], `about ${rounded("pal")} / ${rounded("ntsc")} cycles`);
});
