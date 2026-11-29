import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

const source = fs.readFileSync(new URL("../build.mjs", import.meta.url), "utf8");
const releaseVersion = new Function(`return ${source.match(/export const releaseVersion = (.*);\n/)[1]}`)();

test("the manifest records a tool release without the operating system package suffix", () => {
  assert.equal(releaseVersion("ffmpeg version 8.0.1-1distro1 Copyright (c) 2000-2025"), "ffmpeg version 8.0.1");
  assert.equal(releaseVersion("something else"), "something else");
});
