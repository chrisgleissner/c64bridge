import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { badTurboClockPoints } from "../scripts/hil/knowledge/cases/turbo-clock.mjs";
import { dependencyFiles } from "../scripts/hil/knowledge/run.mjs";

const loadPoints = (file) => {
  const url = new URL(`../data/ultimate/bench/results/${file}`, import.meta.url);
  const { points } = JSON.parse(fs.readFileSync(url, "utf8")).runs["cpu-regs-all"];
  return points.filter((point) => point.cond === "screen blank" && point.load === "RAM lda");
};
const points = loadPoints("ultimate-64-2026-11-13.json");

test("turbo clock verification expects all 16 speed indices and the two top speed deficits", () => {
  assert.deepEqual(badTurboClockPoints(points, "u64"), []);
  assert.deepEqual(badTurboClockPoints(loadPoints("c64u-2026-11-13.json"), "c64u"), []);
  assert.notDeepEqual(badTurboClockPoints(points.slice(1), "u64"), []);
  assert.notDeepEqual(badTurboClockPoints(points.map((p) => ({ ...p, multiple: p.mhz })), "u64"), []);
  assert.notDeepEqual(badTurboClockPoints(points, "c64u"), []);
});

test("turbo clock verification rejects another workload, interference, and speeds that never took effect", () => {
  for (const change of [{ cond: "screen on" }, { load: "VIC lda $D012" }, { interference: 1 }, { status: 255 }]) {
    const wrong = [{ ...points[0], ...change }, ...points.slice(1)];
    assert.notDeepEqual(badTurboClockPoints(wrong, "u64"), []);
  }
});

test("turbo clock evidence depends on the exact assembly and decoder", () => {
  const [entry, asm, decoder] = [
    "../scripts/hil/knowledge/cases/turbo-clock.mjs",
    "../data/ultimate/bench/turbo-cpu.asm",
    "../scripts/turbo-bench.mjs",
  ].map((file) => fileURLToPath(new URL(file, import.meta.url)));
  const paths = dependencyFiles([entry]);
  assert.ok(paths.includes(asm));
  assert.ok(paths.includes(decoder));
});
