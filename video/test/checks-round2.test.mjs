import test from "node:test";
import assert from "node:assert/strict";
import { chapters } from "../lib/package.mjs";
import * as checks from "../lib/checks.mjs";

const titles = ["How it works", "Set it up", "First program", "Toolbox", "A whole game", "Music"];
function chapterTimeline() {
  const scenes = [{ id: "S00", title: "Old title", chapter: 0, start: 0, frames: 300, audio: { bed: "drive" } }];
  let start = 300;
  for (let i = 0; i < 6; i += 1) {
    scenes.push({ id: `C${i + 1}`, title: titles[i], chapter: i + 1, card: true, layout: "chapter", start,
      frames: 260, audio: { bed: "sting" } });
    start += 260;
    scenes.push({ id: `S${i + 1}`, title: `scene ${i + 1}`, chapter: i + 1, layout: "flow", start,
      frames: 500, audio: { bed: ["calm", "drive", "basic", "tour", "game", "music"][i] } });
    start += 500;
  }
  scenes.push({ id: "S11", title: "End", start, frames: 300, audio: { bed: "music" } });
  return { cut: "full", fps: 50, frames: start + 300, scenes };
}

test("check 1: only the Short has a fixed frame count, and the full cut lasts 7:00 to 9:30", () => {
  assert.equal(checks.EXPECTED.full.frames, undefined);
  assert.equal(checks.EXPECTED.short.frames, 2990);
  for (const seconds of [420, 570]) assert.deepEqual(checks.checkTimelineDuration({ cut: "full", frames: seconds * 50, fps: 50 }), []);
  for (const seconds of [419, 571]) assert.match(checks.checkTimelineDuration({ cut: "full", frames: seconds * 50, fps: 50 }).join(), /outside 420-570/);
});

test("check 8: only overview and chapter titles can be structure claims", () => {
  const timelineDoc = { scenes: [
    { id: "S01b", captions: [{ text: "Six chapters" }] },
    { id: "C1", card: true, title: "How it works" },
    { id: "S03", captions: [{ text: "Another claim" }] },
  ] };
  const claim = (id, text) => ({ id, text, kind: "structure", evidence: [] });
  const run = (claims) => checks.checkAllClaims({ claims, timelineDoc, readText: () => "", facts: {} });
  assert.deepEqual(run([claim("overview", "Six chapters"), claim("card", "How it works")]), []);
  assert.match(run([claim("bad", "Another claim")]).join(), /not an allowed structure claim/);
  assert.match(run([{ id: "bad", text: "Another claim", evidence: [] }]).join(), /no evidence/);
});

test("check 16: card order, titles, sting and bed boundaries", () => {
  const good = chapterTimeline();
  assert.deepEqual(chapters(good).map((chapter) => chapter.title), ["Intro", ...titles, "Get started"]);
  assert.deepEqual(checks.checkChapters(good, { indicatorTitles: titles, overviewTitles: titles }), []);
  const broken = structuredClone(good);
  broken.scenes.find((scene) => scene.id === "C2").audio = { bed: "drive" };
  broken.scenes.find((scene) => scene.id === "S3").audio = { bed: "wrong" };
  assert.match(checks.checkChapters(broken, { indicatorTitles: ["wrong", ...titles.slice(1)], overviewTitles: titles }).join(), /sting/);
  assert.match(checks.checkChapters(broken, { indicatorTitles: ["wrong", ...titles.slice(1)], overviewTitles: titles }).join(), /indicator titles/);
  const missing = structuredClone(good);
  missing.scenes.find((scene) => scene.id === "C4").card = false;
  assert.match(checks.checkChapters(missing, { indicatorTitles: titles, overviewTitles: titles }).join(), /chapter 4/);
  const bed = structuredClone(good);
  bed.scenes.splice(2, 0, { id: "extra", chapter: 1, layout: "flow", start: 600, frames: 50, audio: { bed: "other" } });
  assert.match(checks.checkChapters(bed, { indicatorTitles: titles, overviewTitles: titles }).join(), /outside a card/);
});

test("check 17: split rail and panel are present from frame 40", () => {
  const timeline = { scenes: [{ id: "S03", layout: "split", frames: 100, beats: [
    { do: "rail", at: 0 }, { do: "command", at: 0, text: "run" },
  ] }] };
  assert.deepEqual(checks.checkRightColumn(timeline), []);
  timeline.scenes[0].beats[0].until = 60;
  assert.match(checks.checkRightColumn(timeline).join(), /frame 60.*rail/);
});

test("check 18: AI authorship needs c64bridge in the sentence", () => {
  assert.deepEqual(checks.checkCredit([{ name: "caption", text: "An AI agent wrote this with c64bridge." }]), []);
  assert.match(checks.checkCredit([{ name: "thumbnail", text: "An AI agent wrote this game." }]).join(), /omits c64bridge/);
  assert.match(checks.checkCredit([{ name: "YouTube", text: "Music by AI." }]).join(), /omits c64bridge/);
});

test("check 21: the landing page is the first URL in both kinds of text", () => {
  const landing = "https://chrisgleissner.github.io/c64bridge";
  const input = { descriptions: [{ name: "full description", text: `${landing} then https://example.org` },
    { name: "short description", text: landing }],
  endCards: [{ name: "short end", text: "chrisgleissner.github.io/c64bridge" },
    { name: "full end", text: landing }] };
  assert.deepEqual(checks.checkLandingPage(input), []);
  input.descriptions[0].text = `https://example.org then ${landing}`;
  assert.match(checks.checkLandingPage(input).join(), /full description: first URL/);
  assert.match(checks.checkLandingPage({ descriptions: [], endCards: [] }).join(), /both descriptions/);
});

test("check 22: banned tone and exclamation marks", () => {
  assert.deepEqual(checks.checkTone([{ name: "caption", text: "Run a C64 program." }]), []);
  assert.match(checks.checkTone([{ name: "panel", text: "Just run it!" }]).join(), /forbidden tone/);
});

test("S2 registers stubs as checks 19 and 20", async () => {
  const entries = checks.round2Checks({ timeline: chapterTimeline(), indicatorTitles: titles, overviewTitles: titles });
  assert.deepEqual(entries.map(({ id }) => id), [16, 17, 18, 19, 20, 21, 22, 23]);
  assert.deepEqual(await entries.find(({ id }) => id === 19).run(), []);
  assert.deepEqual(await entries.find(({ id }) => id === 20).run(), []);
  const broken = chapterTimeline();
  broken.scenes[0].captions = [{ text: "An AI agent wrote this game. Just ask!" }];
  const active = checks.round2Checks({ timeline: broken, indicatorTitles: titles, overviewTitles: titles });
  assert.match(active.find(({ id }) => id === 18).run().join(), /omits c64bridge/);
  assert.match(active.find(({ id }) => id === 22).run().join(), /forbidden tone/);
});
