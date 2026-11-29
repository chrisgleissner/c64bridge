import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { checkArchitecture } from "../lib/architecture-check.mjs";
import { round2Checks } from "../lib/checks.mjs";
import { ARCHITECTURE_FRAMES, STEP_FRAMES, TIMES, architectureFrame, pixelPicture, screenMemory, waveShape } from "../web/lib/architecture.js";
import { ARCHITECTURE, TOOL_GROUPS } from "../web/lib/architecture-model.js";
import { ICON_SET } from "../web/lib/icons.js";
import { beatsFrom } from "../web/components/architecture.js";

const toolNames = ARCHITECTURE.layers.find((layer) => layer.names).names;
const broken = (change) => {
  const model = structuredClone(ARCHITECTURE);
  change(model);
  return checkArchitecture({ model, toolNames }).join("\n");
};

test("check 23 passes on the repository", () => {
  assert.equal(toolNames.length, 17);
  assert.deepEqual(checkArchitecture({ toolNames: [...toolNames].reverse() }), []);
});

test("check 23 fails on an unsupported element", () => {
  assert.match(broken((model) => { model.edges[1].source[0].pattern = "no such text in the file"; }), /mcp: .* does not match/);
  assert.match(broken((model) => { delete model.layers[1].source; }), /safety: no source/);
  assert.match(broken((model) => { model.targets[0].source = "structure"; }), /vice: only .* may be structure/);
  assert.match(broken((model) => { model.layers[0].files = ["src/nowhere/"]; }), /file label src\/nowhere\//);
  assert.match(checkArchitecture({ toolNames, readText: () => "" }).join("\n"), /agent: README\.md does not match/);
});

test("check 23 fails when the tool names differ from tools/list", () => {
  assert.match(checkArchitecture({ toolNames: [...toolNames, "c64_new"] }).join(), /missing c64_new/);
  assert.match(checkArchitecture({ toolNames: toolNames.slice(1) }).join(), /extra c64_program/);
  assert.match(checkArchitecture({}).join(), /no recorded tools\/list/);
});

test("the frame is a pure function of its arguments", () => {
  for (const t of [0, 200, 700, 860, 1500, ARCHITECTURE_FRAMES - 1]) assert.equal(architectureFrame(t), architectureFrame(t));
  assert.notEqual(architectureFrame(700), architectureFrame(701));
  for (const t of [0, 100, 600, 700, 920, 1200, 1480]) assert.doesNotMatch(architectureFrame(t), /NaN|undefined|Infinity/);
});

test("the camera is 2.2 inside c64bridge and 1 outside", () => {
  assert.match(architectureFrame(STEP_FRAMES[3]), /scale\(2\.2\)/);
  for (const step of [1, 2, 4, 5, 6]) assert.doesNotMatch(architectureFrame(0, { step }), /scale\(2\.2\)/);
  assert.match(architectureFrame(0, { zoom: 1, step: 3 }), /src\/tools\/access\.ts/);
});

test("the request, the layers and the results appear in order", () => {
  assert.doesNotMatch(architectureFrame(TIMES.hop1 - 20), />your request</);
  assert.match(architectureFrame(TIMES.hop2 + 30), />your request</);
  const inside = architectureFrame(STEP_FRAMES[3]);
  for (const label of ["checked", "tool c64_program", "backend vice"]) assert.ok(inside.includes(`>${label}<`), label);
  assert.doesNotMatch(architectureFrame(TIMES.results - 1), />sound</);
  for (const label of ["screen", "memory", "sound"]) assert.ok(architectureFrame(ARCHITECTURE_FRAMES - 1).includes(`>${label}<`), label);
});

test("reduced motion shows the finished diagram, standing still", () => {
  const still = architectureFrame(0, { reducedMotion: true });
  assert.equal(architectureFrame(900, { reducedMotion: true }), still);
  assert.ok(still.includes(">sound<"));
});

test("zoom 0 draws only the outer nodes, in the given size", () => {
  const rail = architectureFrame(10, { width: 736, height: 112, zoom: 0, nodes: ["agent", "bridge", "vice"], step: 0 });
  assert.match(rail, /viewBox="0 0 736 112"/);
  for (const label of ["Your AI agent", "c64bridge", "VICE emulator"]) assert.ok(rail.includes(`>${label}<`), label);
  assert.doesNotMatch(rail, /Safety checks|REST API|>You</);
  assert.throws(() => architectureFrame(0, { zoom: 0, nodes: ["nothing"] }), /no node nothing/);
  assert.throws(() => architectureFrame(0, { step: 7 }), /no step 7/);
});

test("pictures, screen bytes and samples come from the data", () => {
  const picture = pixelPicture(3, 2, (x, y) => (x === 1 && y === 1 ? "#fff" : "#000"));
  assert.deepEqual(picture, { width: 3, height: 2, background: "#000", fills: [["#fff", "M1 1h1v1h-1z"]] });
  const bytes = new Uint8Array(1016);
  bytes.set([8, 5, 12, 12, 15], 14 + 440);
  const frame = { dir: "s2c", name: "memory get", len: 1002, bytes, known: bytes.length };
  assert.deepEqual(screenMemory([frame]), { address: 0x05b8, bytes: [8, 5, 12, 12, 15] });
  assert.throws(() => screenMemory([{ ...frame, known: 100 }]), /does not hold HELLO/);
  assert.deepEqual(waveShape([[-2, 4]]), [[-0.5, 1]]);
  const names = ARCHITECTURE.layers.find((layer) => layer.names).names;
  assert.deepEqual(TOOL_GROUPS.flatMap((group) => group.tools).sort(), [...names].sort());
  for (const name of [...names, "user", "c64u", "u64", "u2"]) assert.ok(ICON_SET[name], `icon ${name}`);
});

test("beats follow the music and keep their distance", () => {
  const every = (period) => (frame) => Math.round(frame / period) * period;
  assert.deepEqual(beatsFrom(every(30), 1100, 3), [1110, 1140, 1170]);
  assert.deepEqual(beatsFrom(every(10), 1100, 3), [1100, 1130, 1160]);
});

test("the captions of S02 fit the clock of the diagram", () => {
  const scene = parse(fs.readFileSync(new URL("../timeline.yaml", import.meta.url), "utf8"), { merge: true }).scenes.find((entry) => entry.id === "S02");
  assert.equal(scene.full.frames, ARCHITECTURE_FRAMES);
  assert.equal(scene.short, undefined);
  const from = scene.captions.map((caption) => caption.full[0]);
  assert.ok(from[2] <= TIMES.zoomIn && from[3] <= TIMES.zoomOut && from[4] <= TIMES.targets && from[5] <= TIMES.results);
});

test("check 23 is registered and receives the recorded tool names", async () => {
  const entry = (names) => round2Checks({ timeline: { scenes: [] }, toolNames: names }).find(({ id }) => id === 23);
  assert.deepEqual(await entry(toolNames).run(), []);
  assert.match((await entry(["c64_program"]).run()).join(), /extra c64_memory/);
});

test("reduced form: targets that follow one another stand together without the beam between them", () => {
  const row = architectureFrame(0, { width: 1824, height: 140, zoom: 0, nodes: ["agent", "bridge", "vice", "c64u"] });
  const [vice, c64u] = ["VICE emulator", "C64 Ultimate"].map((label) => Number(new RegExp(`<text x="([0-9.]+)"[^>]*>${label}<`).exec(row)[1]));
  assert.ok(c64u > vice && c64u - vice < 450);
});

test("no text of the diagram is smaller than 16 px on screen", () => {
  const sizes = (svg) => [...svg.matchAll(/font-size="([0-9.]+)"/g)].map((found) => Number(found[1]));
  for (const step of [1, 2, 4, 5, 6]) assert.ok(Math.min(...sizes(architectureFrame(0, { step }))) >= 16, `step ${step}`);
  // Inside c64bridge the camera scales by 2.2.
  assert.ok(Math.min(...sizes(architectureFrame(STEP_FRAMES[3]))) * 2.2 >= 16);
  // A result travels at three quarters of its size.
  const data = { memory: { address: 0x05e0, bytes: [8, 5, 12, 12, 15] } };
  const token = architectureFrame(TIMES.results + TIMES.spacing + 1, { data }).split('data-tile="memory"')[1];
  assert.ok(Math.min(...sizes(token)) * 0.75 >= 16);
});
