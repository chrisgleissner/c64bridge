// c64_project (offline) and c64_test matrix (VICE)
import fs from "node:fs";
import path from "node:path";
import { assemble, assert, repoFile } from "../lib.mjs";

const J = (v) => JSON.stringify(v);

function makeProject(c, name, manifestPatch = {}, main) {
  const dir = path.join(c.work, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src/main.asm"), main ?? " .segment code\nstart: lda #1\n sta $d020\n jmp start\n .segment sprites\nspr: .fill 64, $ff\n");
  fs.writeFileSync(path.join(dir, "c64project.json"), JSON.stringify({
    name,
    toolchain: { kind: "builtin" },
    sources: ["src/main.asm"],
    entry: "src/main.asm",
    segments: [
      { name: "code", start: 0xc000, end: 0xc0ff, kind: "code" },
      { name: "sprites", start: 0x2000, end: 0x203f, kind: "sprites" },
    ],
    vicBank: 0,
    ...manifestPatch,
  }));
  return dir;
}

export default {
  "c64_project.init": {
    async run(c) {
      const dir = path.join(c.work, "proj-init");
      fs.rmSync(dir, { recursive: true, force: true });
      const r = await c.must("c64_project", { op: "init", dir, name: "hilgame", toolchain: "builtin" });
      assert.ok(fs.existsSync(path.join(dir, "c64project.json")), "manifest not written");
      const m = JSON.parse(fs.readFileSync(path.join(dir, "c64project.json"), "utf8"));
      assert.equal(m.name, "hilgame");
      assert.ok(J(r.val).length > 20);
      // A second init must not overwrite the project.
      const again = await c.call("c64_project", { op: "init", dir, name: "other", toolchain: "builtin" });
      assert.ok(!again.ok || JSON.parse(fs.readFileSync(path.join(dir, "c64project.json"), "utf8")).name === "hilgame", "init overwrote an existing project");
    },
  },
  "c64_project.build": {
    async run(c) {
      const dir = makeProject(c, "proj-build");
      const ok = (await c.must("c64_project", { op: "build", dir, listing: true })).val;
      assert.equal(ok.ok, true, J(ok).slice(0, 400));
      assert.ok(fs.existsSync(ok.prgPath), "PRG missing");
      assert.ok(fs.existsSync(ok.labelsPath), "label file missing");
      assert.equal(ok.memoryMap.findings.length, 0, J(ok.memoryMap.findings));
      const prg = fs.readFileSync(ok.prgPath);
      assert.ok(prg.length > 64);
      // Overlapping segments fail and name both segments.
      const bad = makeProject(c, "proj-overlap", { segments: [{ name: "code", start: 0xc000, end: 0xc0ff, kind: "code" }, { name: "sprites", start: 0xc080, end: 0xc17f, kind: "data" }] });
      const r = await c.call("c64_project", { op: "build", dir: bad });
      const d = r.data ?? JSON.parse(r.text);
      assert.equal(d.ok, false);
      assert.match(J(d.memoryMap?.findings ?? d), /code and sprites overlap/);
      // A source error is reported with file and line.
      const err = makeProject(c, "proj-error", {}, " .segment code\nstart: lda #1\n bogus\n jmp start\n .segment sprites\nspr: .fill 64, $ff\n");
      const e = await c.call("c64_project", { op: "build", dir: err });
      const ed = e.data ?? JSON.parse(e.text);
      assert.equal(ed.ok, false);
      assert.match(J(ed), /main\.asm/);
      assert.match(J(ed), /"line":\s*3|:3\b/);
      // The built program runs: labels load with it and the border colour changes on a device or VICE.
      if (!c.runnerBroken) {
        await c.must("c64_program", { op: "load_prg", path: ok.prgPath, symbolsFile: ok.labelsPath, ...(c.isVice ? {} : { location: "host" }) });
        const dis = await c.must("c64_memory", { op: "disassemble", address: "start", instructionCount: 2 });
        assert.match(J(dis.val), /LDA/i);
      }
    },
  },
  "c64_project.status": {
    async run(c) {
      const dir = makeProject(c, "proj-status");
      await c.must("c64_project", { op: "build", dir });
      const s = (await c.must("c64_project", { op: "status", dir })).val;
      assert.match(J(s), /proj-status/);
      assert.match(J(s), /builtin/);
    },
  },
  "c64_test.matrix": {
    skip: { hw: "unsupported per c64://platform/status (the matrix runs on VICE)" },
    timeoutMs: 400000,
    async run(c) {
      const file = repoFile("test/fixtures/gd2/scenario/sprite.asm");
      const built = await assemble(fs.readFileSync(file, "utf8"), { dir: path.join(c.work, "mx"), name: "sprite", fileName: file });
      const scenarioPath = path.join(c.work, "mx", "scenario.json");
      fs.writeFileSync(scenarioPath, JSON.stringify([
        { frame: 10, input: { joy2: ["fire"] } },
        { frame: 50, assert: [{ sprite: { index: 0, x: 64 } }] },
        { frame: 100, input: { joy2: [] } },
        { frame: 120, input: { joy2: ["fire"] } },
        { frame: 150, assert: [{ sprite: { index: 0, x: 144 } }] },
      ]));
      const run = (extra = {}) => c.must("c64_test", { op: "matrix", scenarioPath, program: { prgPath: built.prgPath, symbolsFile: built.symbolsFile }, frameClock: { label: "frame_tick" }, maxFrames: 151, axes: { videoStandard: ["PAL", "NTSC"], sidModel: ["6581", "8580"] }, ...extra }, { timeoutMs: 380000 });
      const r = (await run()).val;
      const t = J(r);
      assert.match(t, /PAL/); assert.match(t, /NTSC/); assert.match(t, /6581/); assert.match(t, /8580/);
      const configs = r.configurations ?? r.results ?? r.configs;
      assert.equal(configs?.length, 4, `expected 4 configurations: ${t.slice(0, 400)}`);
      assert.ok(configs.every((x) => x.passed === true || x.status === "passed" || x.pass === true), t.slice(0, 600));
      // A scenario that fails only on one axis value names it.
      fs.writeFileSync(scenarioPath, JSON.stringify([{ frame: 5, assert: [{ memory: { at: "$02A6", type: "u8", equals: 1 } }] }]));
      const f = (await run({ maxFrames: 10, axes: { videoStandard: ["PAL", "NTSC"] } })).val;
      assert.match(J(f), /failsOnlyOn/, J(f).slice(0, 500));
      assert.match(J(f.failsOnlyOn ?? f), /NTSC/);
    },
  },
};
