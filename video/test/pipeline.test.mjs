import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cacheKey, createCache, determinismFrames, parseFlags, scriptPrograms } from "../build.mjs";
import { encodeArguments } from "../lib/encode.mjs";
import { captureCalls, crossCheckCounts, installCommands, resourceBreakdown } from "../lib/facts.mjs";
import { chapters, redactRecord } from "../lib/package.mjs";

test("flags select cuts, scenes and a range of stages", () => {
  assert.deepEqual(parseFlags([]).cuts, ["full", "short"]);
  const options = parseFlags(["--cut", "short", "--from", "derive", "--draft", "--check", "--no-cache", "--upload-master", "--server", "npx"]);
  assert.deepEqual([options.cuts, options.from, options.to, options.draft, options.check, options.noCache, options.uploadMaster, options.server],
    [["short"], "derive", "package", true, true, true, true, "npx"]);
  assert.equal(parseFlags(["--scene", "S06"]).to, "frames");
  assert.equal(parseFlags(["--to", "audio-render"]).to, "audio-render");
  for (const bad of [["--cut", "both"], ["--from", "nothing"], ["--from", "mix", "--to", "capture"], ["--wrong"], ["--cut"]]) {
    assert.throws(() => parseFlags(bad), undefined, bad.join(" "));
  }
});

test("a stage runs once per key, again with noCache, and fails when a required result is absent", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-video-cache-"));
  try {
    let runs = 0;
    const work = () => ({ runs: ++runs });
    const cache = createCache({ root, log: () => {} });
    assert.equal((await cache.step("mix", "k1", work)).result.runs, 1);
    assert.equal((await cache.step("mix", "k1", work)).cached, true);
    assert.equal((await cache.step("mix", "k2", work)).result.runs, 2);
    const fresh = createCache({ root, noCache: true, log: () => {} });
    assert.equal((await fresh.step("mix", "k1", work)).result.runs, 3);
    assert.equal((await fresh.step("mix", "k1", work, { mustExist: true })).cached, true);
    await assert.rejects(cache.step("mix", "k3", work, { mustExist: true }), /no cached result/);
    await assert.rejects(cache.step("mix", "k4", () => { throw new Error("broke"); }), /broke/);
    await assert.rejects(cache.step("mix", "k4", work, { mustExist: true }), /no cached result/, "a failed stage leaves no result");
    assert.throws(() => cache.latest("capture"), /run it first/);
    cache.remember("capture", { a: 1 });
    assert.deepEqual(cache.latest("capture"), { a: 1 });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a cache key does not depend on the order of properties, which parallel recordings change", () => {
  assert.equal(cacheKey({ shots: { a: "1", b: "2" }, n: [1, 2] }), cacheKey({ n: [1, 2], shots: { b: "2", a: "1" } }));
  assert.notEqual(cacheKey({ n: [1, 2] }), cacheKey({ n: [2, 1] }));
});

test("the BASIC probe takes its programs from SCRIPT.md", () => {
  const programs = scriptPrograms(fs.readFileSync(new URL("../SCRIPT.md", import.meta.url), "utf8"));
  assert.equal(programs.length, 3);
  assert.equal(programs.filter((p) => p.program.includes("PRONT")).length, 1);
});

test("determinism frames are rendered frames in a draft", () => {
  const timeline = { frames: 1000, scenes: [{ start: 0, frames: 225 }, { start: 225, frames: 775 }] };
  assert.deepEqual(determinismFrames(timeline, false), [0, 777, 999]);
  assert.deepEqual(determinismFrames(timeline, true), [0, 777, 999]);
  assert.deepEqual(determinismFrames({ frames: 1000, scenes: [{ start: 0, frames: 1000 }] }, true), [0, 776, 998]);
});

test("facts: install commands come from the README table and counts must agree with it", () => {
  const readme = fs.readFileSync(new URL("../../README.md", import.meta.url), "utf8");
  assert.match(installCommands(readme).claudeCode.vice, /^claude mcp add .*C64_MODE=vice/);
  assert.throws(() => installCommands("no table"), /no VICE install command/);
  const names = ["c64://basic/spec", "c64://skills/a", "c64://platform/status"];
  assert.deepEqual(resourceBreakdown(names), { knowledge: 1, skills: 1, status: 1 });
  const facts = { tools: 2, prompts: 3, resourceBreakdown: resourceBreakdown(names) };
  const sentence = (tools) => `exposes **${tools} tools**, **1 resources**, and **3 prompts**`;
  crossCheckCounts(facts, sentence(2));
  assert.throws(() => crossCheckCounts(facts, sentence(9)), /tools: README.md says 9/);
});

test("facts: capture calls are counted in direct calls and batches that succeeded", () => {
  const capture = { op: "capture_frame", includePixels: true };
  const call = (id, name, args) => ({ ch: "mcp", kind: "request", id, method: "tools/call", raw: JSON.stringify({ params: { name, arguments: args } }) });
  const done = (id, isError = false) => ({ ch: "mcp", kind: "response", id, isError });
  const records = [call(1, "c64_graphics", capture), done(1), call(2, "c64_batch", { commands: [{ tool: "c64_graphics", args: capture }, { tool: "c64_debug", args: {} }] }), done(2),
    call(3, "c64_graphics", capture), done(3, true)];
  assert.equal(captureCalls(records), 2);
});

test("encode: every segment is cut to its length and the upload master doubles the pixels", () => {
  const args = encodeArguments({ segments: [{ file: "a.mkv", frames: 225 }, { file: "b.mkv", frames: 100 }], audio: "m.wav", out: "o.mp4", cut: "short", fps: 50, scale: 2 });
  const filter = args[args.indexOf("-filter_complex") + 1];
  assert.match(filter, /trim=end_frame=225/);
  assert.match(filter, /scale=iw\*2:ih\*2:flags=neighbor/);
  assert.equal(args[args.indexOf("-crf") + 1], "17");
  assert.equal(args[args.indexOf("-map") + 3], "2:a");
  const draft = encodeArguments({ segments: [{ file: "a.mkv", frames: 2 }], audio: "m.wav", out: "o.mp4", cut: "full", fps: 50, draft: true });
  assert.equal(draft[draft.indexOf("-crf") + 1], "28");
});

test("package: chapters are at least 10 s apart and traces lose host paths", () => {
  const timeline = { fps: 50, scenes: [{ start: 0, title: "a" }, { start: 400, title: "b" }, { start: 700, title: "c" }, { start: 1200, title: "d" }] };
  assert.deepEqual(chapters(timeline).map((c) => c.title), ["a", "c", "d"]);
  const paths = { repo: "/home/someone/repo", home: "/home/someone" };
  const hex = Buffer.from("/home/someone/repo/x").toString("hex");
  const record = redactRecord({ raw: { elided: { head: "/home/someone/y" } }, hex: { elided: { bytes: 9000, head: hex } } }, paths);
  assert.equal(record.raw.elided.head, "~/y");
  assert.equal(Buffer.from(record.hex.elided.head, "hex").toString(), "<repo>/x");
  assert.equal(record.hex.elided.bytes, 9000);
  assert.equal(Buffer.from(redactRecord({ hex }, paths).hex, "hex").toString(), "<repo>/x");
});
