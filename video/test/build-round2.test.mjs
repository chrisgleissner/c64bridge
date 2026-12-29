import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { round2BuildChecks } from "../build.mjs";
import { runChecks } from "../lib/checks.mjs";
import { ARCHITECTURE } from "../web/lib/architecture-model.js";

const landing = "chrisgleissner.github.io/c64bridge";
const titles = ["How it works", "Set it up", "First program", "Toolbox", "A whole game", "Music"];
const resultOf = async (input, id) => (await runChecks(round2BuildChecks(input))).find((result) => result.id === id);

test("the build passes compiled titles, recorded formats, generated descriptions and end cards to Round 2", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-round2-"));
  try {
    const sidsource = path.join(root, "sidsource");
    fs.mkdirSync(sidsource);
    const recorded = [{ id: "midi", read: true, write: true, approximate: false }];
    fs.writeFileSync(path.join(sidsource, "formats.json"), JSON.stringify({ formats: recorded }));
    for (const cut of ["full", "short"]) fs.writeFileSync(path.join(root, `youtube-${cut}.md`), `# YouTube\n\n## Description\n\nhttps://${landing}\n`);

    const scenes = [{ id: "S00", chapter: 0, start: 0, frames: 500, beats: [{ do: "overview", rows: [...titles] }], audio: { bed: "drive" } }];
    for (let index = 0; index < titles.length; index += 1) {
      scenes.push({ id: `C${index + 1}`, chapter: index + 1, card: true, layout: "chapter", title: titles[index],
        start: 500 + index * 500, frames: 500, beats: [], audio: { bed: "sting" } });
    }
    scenes.push({ id: "S11", start: 3500, frames: 500, beats: [{ do: "end-panel", lines: [{ text: landing }] }] });
    const full = { cut: "full", fps: 50, scenes };
    const short = { cut: "short", fps: 50, scenes: [{ id: "S11", start: 0, frames: 500,
      captions: [{ text: "Run a C64 program." }], beats: [{ do: "end-panel", lines: [{ text: landing }] }] }] };
    const toolNames = ARCHITECTURE.layers.find((layer) => layer.names).names;
    const input = { timelines: { full, short }, facts: { toolNames, toolOps: [], formats: recorded }, thumbnailText: "AI AGENT MEETS C64",
      shots: { index: { sidsource } }, out: root };

    assert.equal((await resultOf(input, 16)).passed, true);
    assert.equal((await resultOf(input, 20)).passed, true);
    assert.equal((await resultOf(input, 21)).passed, true);
    assert.equal((await resultOf(input, 23)).passed, true);

    input.thumbnailText = "An AI agent wrote this game.";
    assert.match((await resultOf(input, 18)).failures.join(), /thumbnail: AI credit omits c64bridge/);
    input.thumbnailText = "AI AGENT MEETS C64";

    scenes[0].beats[0].rows[0] = "Wrong chapter";
    assert.match((await resultOf(input, 16)).failures.join(), /overview titles differ/);
    scenes[0].beats[0].rows[0] = titles[0];

    input.facts.formats = [{ ...recorded[0], write: false }];
    assert.match((await resultOf(input, 20)).failures.join(), /midi.write differs/);
    input.facts.formats = recorded;

    input.facts.toolNames = ["c64_program"];
    assert.match((await resultOf(input, 23)).failures.join(), /tool names differ from tools\/list/);
    input.facts.toolNames = toolNames;

    short.scenes[0].beats[0].lines[0].text = "https://example.org";
    assert.match((await resultOf(input, 21)).failures.join(), /short end card: first URL/);
    short.scenes[0].beats[0].lines[0].text = landing;

    fs.writeFileSync(path.join(root, "youtube-full.md"), `https://example.org\nhttps://${landing}\n`);
    assert.match((await resultOf(input, 21)).failures.join(), /full description: first URL/);
    fs.writeFileSync(path.join(root, "youtube-full.md"), `https://${landing}\n`);

    short.scenes[0].captions[0].text = "Just run it!";
    assert.match((await resultOf(input, 22)).failures.join(), /short S11 caption: forbidden tone/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
