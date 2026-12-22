// c64_disk and c64_extract fs_stats with a device that drops connections or refuses requests, and the options of an unverified mount.
import test from "#test/runner";
import assert from "#test/assert";
import { context } from "./helpers/gd2Mocks.mjs";
import { withFaultProxy } from "./helpers/faultProxy.mjs";
import { diskModuleGroup } from "../src/tools/registry/disk.js";
import { extractModule } from "../src/tools/registry/extract.js";

const disk = (client, args) => diskModuleGroup.invoke("c64_disk", args, context(client, "c64u"));
const extract = (client, args) => extractModule.invoke("c64_extract", args, context(client, "c64u"));
const data = (result) => result.structuredContent.data;
const forbidden = { status: 403, body: { errors: ["Forbidden."] } };

test("a verified mount sends its next attempt to the device after a dropped connection", async () => {
  await withFaultProxy(async ({ client, control }) => {
    // Every mount in the first 1.5 s is dropped, because Bun sends a request again by itself when a reused connection closes.
    let firstMount;
    control.fault = (method, url) => (url.includes("a:mount") && Date.now() - (firstMount ??= Date.now()) < 1500 ? "drop" : undefined);
    const result = await disk(client, { op: "mount", drive: "a", image: "/USB0/x.d64", verify: true });
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
    assert.equal(data(result).attempts, 2);
    assert.ok(control.log.filter((line) => line.includes("a:mount")).length >= 2);
  });
});

test("an unverified mount sets driveMode before it mounts, and stops when that fails", async () => {
  await withFaultProxy(async ({ client, control }) => {
    const args = { op: "mount", drive: "drive8", image: "/USB0/work.d64", driveMode: "1571" };
    const result = await disk(client, args);
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
    const puts = control.log.filter((line) => line.startsWith("PUT")).map((line) => line.replace(/^PUT \/v1\/drives\//, ""));
    assert.equal(puts.length, 2, puts.join(", "));
    assert.match(puts[0], /^a:set_mode\?mode=1571$/);
    assert.match(puts[1], /^a:mount\?/);

    control.log.length = 0;
    control.fault = (method, url) => (url.includes(":set_mode") ? { status: 400, body: { errors: ["no"] } } : undefined);
    assert.equal((await disk(client, args)).isError, true);
    assert.equal(control.log.some((line) => line.includes(":mount")), false);
  });
});

test("find_and_run and fs_stats report an access error instead of an empty result", async () => {
  await withFaultProxy(async ({ client, control }) => {
    control.fault = (method, url) => (url.includes(":info") ? forbidden : undefined);
    for (const [run, args] of [[disk, { op: "find_and_run", root: "/games", nameContains: "demo" }], [extract, { op: "fs_stats", root: "/games" }]]) {
      const result = await run(client, args);
      assert.equal(result.isError, true, args.op);
      assert.match(result.content[0].text, /403/, args.op);
      assert.equal(/No matching program/.test(result.content[0].text), false, args.op);
    }
  });
});

test("fs_stats names the patterns that failed next to the files it found", async () => {
  await withFaultProxy(async ({ client, control }) => {
    control.fault = (method, url) => {
      if (url.includes(".crt:info")) return forbidden;
      if (url.includes(".prg:info")) return { status: 200, body: { files: { path: "/games/*.prg", filename: "demo.prg", size: 10, extension: "PRG" }, errors: [] } };
      return undefined;
    };
    const result = data(await extract(client, { op: "fs_stats", root: "/games", extensions: ["prg", "crt"] }));
    assert.equal(result.totals.files, 1);
    assert.deepEqual(result.failedPatterns.map(({ pattern }) => pattern), ["/games/*.crt"]);
  });
});

test("find_and_run accepts an extension with its dot", async () => {
  const runs = [];
  const client = {
    async filesInfo(pattern) { return { files: { path: pattern, filename: "demo.prg", size: 10, extension: "PRG" }, errors: [] }; },
    async runPrgFile(file) { runs.push(file); return { success: true }; },
  };
  const result = await disk(client, { op: "find_and_run", root: "/games", nameContains: "demo", extensions: [".PRG"] });
  assert.equal(result.isError, undefined, JSON.stringify(result.content));
  assert.deepEqual(runs, ["/games/demo.prg"]);
});
