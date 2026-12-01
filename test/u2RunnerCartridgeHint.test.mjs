import http from "node:http";
import test from "#test/runner";
import assert from "#test/assert";
import { createFacade } from "../src/device.js";

// A U2 behind a C64U whose Cartridge Preference is Auto answers the PRG runners with
// 500 {"errors":["Internal Error"]} because the C64 never starts the U2's boot cartridge.

async function withRunnerServer(body, fn) {
  const paths = [];
  const server = http.createServer((req, res) => {
    paths.push(req.url);
    req.resume();
    req.on("end", () => {
      res.statusCode = 500;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(body));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try { await fn(`http://127.0.0.1:${server.address().port}`, paths); }
  finally { await new Promise((resolve) => server.close(resolve)); }
}

async function facadeFor(baseUrl, mode) {
  const previous = process.env.C64_MODE;
  process.env.C64_MODE = mode;
  try { return (await createFacade(undefined, { preferredC64uBaseUrl: baseUrl })).facade; }
  finally { if (previous === undefined) delete process.env.C64_MODE; else process.env.C64_MODE = previous; }
}

const prg = Buffer.from([0x01, 0x08, 0x00, 0x00, 0x00]);

test("a U2 PRG runner 500 Internal Error names the cause and the fix", async () => {
  await withRunnerServer({ errors: ["Internal Error"] }, async (baseUrl, paths) => {
    const facade = await facadeFor(baseUrl, "u2");
    for (const [name, call] of [["run_prg", () => facade.runPrg(prg)], ["load_prg", () => facade.loadPrg(prg)], ["run_prg", () => facade.runPrgFile("/Usb0/x.prg")], ["load_prg", () => facade.loadPrgFile("/Usb0/x.prg")]]) {
      await assert.rejects(call, (error) => {
        assert.match(error.message, new RegExp(`runners:${name}`));
        assert.match(error.message, /never started the U2's boot cartridge/);
        assert.match(error.message, /Cartridge Preference/);
        assert.match(error.message, /Auto/);
        assert.match(error.message, /External/);
        return true;
      });
    }
    assert.equal(paths.length, 4, "each call reached the device once");
  });
});

test("the hint is limited to the U2 backend and to the Internal Error 500", async () => {
  await withRunnerServer({ errors: ["Internal Error"] }, async (baseUrl) => {
    const c64u = await facadeFor(baseUrl, "c64u");
    await assert.rejects(() => c64u.runPrg(prg), (error) => !/Cartridge Preference/.test(error.message) && /Internal Error/.test(error.message));
  });
  await withRunnerServer({ errors: ["Cannot open file"] }, async (baseUrl) => {
    const u2 = await facadeFor(baseUrl, "u2");
    await assert.rejects(() => u2.runPrg(prg), (error) => !/Cartridge Preference/.test(error.message) && /Cannot open file/.test(error.message));
  });
});
