// The skill promises a tune as a program for one call. This runs the call of the skill as it stands.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toolRegistry } from "../src/tools/registry/index.js";
import { publishedInputSchema } from "../src/tools/types.js";
import { realViceSession } from "./helpers/gd1Vice.mjs";
import { gateVice, withViceLock } from "./helpers/knowledgeVice.mjs";

const skill = fs.readFileSync(".github/skills/sid-music/SKILL.md", "utf8");
const score = /```yaml\n([\s\S]*?)```/.exec(skill)[1];
const quiet = () => {};
async function compile(outputPath, sidsource = score) {
  const call = new Function(`return (${/`c64_sidsource (\{op:"compile".*?\})`/.exec(skill)[1]})`)();
  const result = await toolRegistry.invoke("c64_sidsource", { ...call, sidsource, outputPath }, {
    client: {}, rag: {}, logger: { debug: quiet, info: quiet, warn: quiet, error: quiet }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {},
  });
  assert.ok(!result.isError, result.content[0].text);
  return JSON.parse(result.content[0].text);
}

test("the score in the skill compiles without a warning, and the answer has its length and sections", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tune-"));
  const answer = await compile(path.join(dir, "song.prg"));
  assert.deepEqual(answer.warnings ?? [], []);
  assert.ok(answer.durationSeconds > 30 && answer.arrangement.length === 5, JSON.stringify(answer));
});

test("the small score that every client sees in the listing compiles without a warning", async () => {
  const tool = toolRegistry.list().find(({ name }) => name === "c64_sidsource");
  const text = publishedInputSchema(tool.inputSchema, { tool: tool.name, verbose: false }).properties.sidsource.description;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tune-"));
  const answer = await compile(path.join(dir, "song.prg"), text);
  // One section has one loudness, so FLAT is true of it.
  assert.deepEqual((answer.warnings ?? []).filter((warning) => !warning.startsWith("FLAT")), []);
});

test("[A:TOOL-996a] a corrected score replaces the program of the first one; a file that somebody changed is kept", async () => {
  const song = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tune-")), "song.prg");
  const first = await compile(song);
  const second = await compile(song, score.replace("tempo: 150", "tempo: 90"));
  assert.ok(second.durationSeconds > first.durationSeconds);
  fs.appendFileSync(song, "x");
  await assert.rejects(compile(song), /exists; pass overwrite/);
});

test("[A:SWV-312] real VICE: the compiled tune plays all three voices while BASIC takes a command", async (t) => {
  const vice = gateVice(t, { display: true });
  if (!vice) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tune-vice-"));
  const prg = path.join(dir, "song.prg");
  await compile(prg);
  await withViceLock(() => realViceSession({ port: 6652, display: ":164", vice }, async (_call, request) => {
    const code = `run(150); type("PRINT 6*7{RETURN}"); run(150);
      const voices = [0, 7, 14].map((o) => word(0xd400 + o));
      run(25);
      return { ok: voices.every((v) => v > 0) && String(voices) !== String([0, 7, 14].map((o) => word(0xd400 + o))), text: screen() };`;
    const text = (await request("c64_program", { op: "run_js", path: prg, code })).content[0].text;
    assert.match(text, /READY\.[\s\S]*PRINT 6\*7[\s\S]{0,40}42/);
    assert.match(text, /"?ok"?: ?true/, text);
  }));
});