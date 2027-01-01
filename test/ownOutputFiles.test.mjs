// A corrected drawing replaces the files of the first one without overwrite; files of others and captures are kept.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkOutputTargets, writeOutputFiles } from "../src/assets/output.js";

const folder = () => fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "own-"));
const refused = (run) => assert.throws(run, /already exist/);

test("[A:TOOL-998q] a file that the server computed is replaced without overwrite while nobody changed it", () => {
  const dir = folder();
  const file = path.join(dir, "x.bin");
  writeOutputFiles(dir, [{ name: "x.bin", data: "one" }]);
  checkOutputTargets(dir, ["x.bin"]);
  writeOutputFiles(dir, [{ name: "x.bin", data: "two" }]);
  assert.equal(fs.readFileSync(file, "utf8"), "two");
  // Changed by somebody, also with the same length: kept.
  fs.writeFileSync(file, "TWO");
  refused(() => writeOutputFiles(dir, [{ name: "x.bin", data: "three" }]));
  assert.equal(fs.readFileSync(file, "utf8"), "TWO");
});

test("[A:TOOL-998q] a file of somebody else is kept, and then none of the files is written", () => {
  const dir = folder();
  writeOutputFiles(dir, [{ name: "x.bin", data: "one" }]);
  fs.writeFileSync(path.join(dir, "x.inc"), "mine");
  refused(() => writeOutputFiles(dir, [{ name: "x.bin", data: "two" }, { name: "x.inc", data: "two" }]));
  assert.equal(fs.readFileSync(path.join(dir, "x.bin"), "utf8"), "one");
  assert.equal(fs.readFileSync(path.join(dir, "x.inc"), "utf8"), "mine");
});

test("[A:TOOL-998q] a link in place of the file is not followed, and captures are always kept", () => {
  const dir = folder();
  writeOutputFiles(dir, [{ name: "x.bin", data: "one" }]);
  fs.renameSync(path.join(dir, "x.bin"), path.join(dir, "moved.bin"));
  fs.symlinkSync(path.join(dir, "moved.bin"), path.join(dir, "x.bin"));
  refused(() => writeOutputFiles(dir, [{ name: "x.bin", data: "two" }]));
  writeOutputFiles(dir, [{ name: "shot.png", data: "one" }], { keep: true });
  refused(() => writeOutputFiles(dir, [{ name: "shot.png", data: "two" }], { keep: true }));
});

test("a file that the call reads is never replaced", () => {
  const dir = folder();
  writeOutputFiles(dir, [{ name: "x.png", data: "one" }]);
  assert.throws(() => writeOutputFiles(dir, [{ name: "x.png", data: "two" }], { inputs: [path.join(dir, "x.png")] }));
});
