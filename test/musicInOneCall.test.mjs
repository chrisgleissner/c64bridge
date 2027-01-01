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
const context = { client: {}, rag: {}, logger: { debug: quiet, info: quiet, warn: quiet, error: quiet }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {} };
async function compile(outputPath, sidsource = score, more = {}) {
  const call = new Function(`return (${/`c64_sidsource (\{op:"compile".*?\})`/.exec(skill)[1]})`)();
  const result = await toolRegistry.invoke("c64_sidsource", { ...call, sidsource, outputPath, ...more }, context);
  assert.ok(!result.isError, result.content[0].text);
  return JSON.parse(result.content[0].text);
}

test("the score in the skill compiles without a warning, and the answer has its length and sections", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tune-"));
  const answer = await compile(path.join(dir, "song.prg"));
  assert.deepEqual([...answer.warnings ?? [], ...answer.lint], []);
  assert.ok(answer.durationSeconds > 30 && answer.arrangement.length === 5, JSON.stringify(answer));
});

test("[A:TOOL-996e] the 6/8 example compiles without a warning, and its bar lasts three quarter notes of the tempo", async () => {
  const jobs = fs.readFileSync("data/sound/music-jobs.md", "utf8");
  const jig = /## Metre\n[\s\S]*?```yaml\n([\s\S]*?)```/.exec(jobs)[1];
  const answer = await compile(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tune-")), "jig.prg"), jig);
  assert.deepEqual([...answer.warnings ?? [], ...answer.lint], []);
  const tempo = Number(/^tempo: (\d+)$/m.exec(jig)[1]);
  assert.ok(Math.abs(answer.durationSeconds - (24 * 3 * 60) / tempo) < 0.1, String(answer.durationSeconds));
  // Two beats are felt in a bar, so their rate is two thirds of the tempo.
  assert.match(jobs, /120 felt beats per minute are `tempo: 180`/);
});

test("the small score that every client sees in the listing compiles without a warning", async () => {
  const tool = toolRegistry.list().find(({ name }) => name === "c64_sidsource");
  const text = publishedInputSchema(tool.inputSchema, { tool: tool.name, verbose: false }).properties.sidsource.description;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tune-"));
  const answer = await compile(path.join(dir, "song.prg"), text);
  // One section has one loudness, so FLAT is true of it.
  assert.deepEqual([...answer.warnings ?? [], ...answer.lint.map(({ code }) => code)].filter((warning) => !warning.startsWith("FLAT")), []);
});

test("[A:TOOL-996a] a corrected score replaces the program of the first one; a file that somebody changed is kept", async () => {
  const song = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tune-")), "song.prg");
  const first = await compile(song);
  const second = await compile(song, score.replace("tempo: 150", "tempo: 90"));
  assert.ok(second.durationSeconds > first.durationSeconds);
  fs.appendFileSync(song, "x");
  await assert.rejects(compile(song), /exists; pass overwrite/);
});

test("loop in the score counts as the argument of compile, which wins when both are given", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tune-"));
  const looped = (answer) => answer.loop;
  const compileWith = (loop, more) => compile(path.join(dir, `${loop}-${String(more.loop)}.prg`), `${score.trimEnd()}\nloop: ${loop}\n`, more);
  assert.equal(looped(await compileWith(false, { loop: undefined })), false);
  assert.equal(looped(await compileWith(true, { loop: undefined })), true);
  assert.equal(looped(await compileWith(false, { loop: true })), true);
});

test("the first question about a score is answered with the whole recipe, the next one with a search", async () => {
  const rag = { retrieve: async () => [] };
  const ask = async (q) => (await toolRegistry.invoke("c64_rag", { op: "docs", q }, { ...context, rag })).content[0].text;
  assert.match(await ask("sprite multiplexer"), /Nothing found/);
  const first = await ask("SIDSource score syntax compile PRG");
  assert.ok(first.includes(score.trim()) && first.length < 4000, `${first.length} characters`);
  assert.match(await ask("SIDSource filter table"), /Nothing found/);
});

test("[A:TOOL-996b] the answer says how the program behaves, and a hint of the lint is no warning", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tune-"));
  const answer = await compile(path.join(dir, "song.prg"), score.replace("tempo: 150", "tempo: 152").replace(/level: \w+, /g, ""));
  assert.match(answer.program, /RUN .*READY.*BASIC/);
  assert.ok(answer.lint.some(({ code }) => code === "TEMPO-GRID") && !answer.warnings.some((text) => text.startsWith("TEMPO-GRID")), "an exact tempo is a hint, no warning");
});

test("[A:TOOL-996c] what models write beside the format is understood: key, and a SID with a number as its model", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tune-"));
  const plain = path.join(dir, "plain.prg"), other = path.join(dir, "other.prg");
  await compile(plain, `${score.trimEnd()}\nsids: [{ id: 1, address: "$D400", model: "8580" }]\n`);
  const answer = await compile(other, `key: G major\n${score.trimEnd()}\nsids:\n  - model: 8580\n`);
  assert.ok(fs.readFileSync(plain).equals(fs.readFileSync(other)));
  assert.match(answer.warnings.join(" "), /key/);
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