// run_scenario with a host-side leaderboard server and a program using UCI TCP sockets (hardware, Command Interface on).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assemble, assert, repoFile } from "../lib.mjs";

const J = (v) => JSON.stringify(v);

export default {
  "(test) run_scenario leaderboard server answers a UCI TCP client on the device": {
    skip: {
      vice: "VICE has no Ultimate Command Interface or network device",
      u2: "run_scenario is unsupported on the U2 per c64://platform/status",
      // Run with HIL_UCI_SERVER=1 to try it. On the U64 (3.15a) the device program reports OPEN_TCP failed (res_code 3) with the
      // server listening on the host's LAN address. The fixture is documented as not verified on hardware and the host firewall
      // could not be inspected without root, so the cause (fixture, firewall or firmware) is open.
      ...(process.env.HIL_UCI_SERVER ? {} : { hw: "open: UCI OPEN_TCP from the device to the host server fails (res_code 3); fixture unverified on hardware; enable with HIL_UCI_SERVER=1" }),
    },
    timeoutMs: 300000,
    async run(c) {
      const [a, b] = c.deviceHost.split(".");
      const ip = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal && i.address.startsWith(`${a}.${b}.`))?.address;
      assert.ok(ip, "no host interface on the device network");
      const port = 21100;
      const file = repoFile("test/fixtures/gd2/ultimate/uci-leaderboard.asm");
      const built = await assemble(fs.readFileSync(file, "utf8"), { dir: path.join(c.work, "lb"), name: "lb", fileName: file });
      // Patch host and port into the parameter block (offset in the PRG file: label address - load address + 2).
      const prg = Buffer.from(built.prg);
      const at = (label) => built.symbols.get(label) - 0x0801 + 2;
      prg.writeUInt16LE(port, at("cfg_port"));
      prg[at("cfg_hostlen")] = ip.length;
      prg.fill(0, at("cfg_host"), at("cfg_host") + 32);
      prg.write(ip, at("cfg_host"), "latin1");
      fs.writeFileSync(built.prgPath, prg);
      const before = path.join(c.work, "lb-before.json");
      await c.must("c64_config", { op: "snapshot", path: before });
      try {
        const prof = await c.must("c64_config", { op: "apply_profile", machine: { commandInterface: true } });
        assert.ok(prof.val.applied, J(prof.val).slice(0, 300));
        const r = (await c.must("c64_test", {
          op: "run_scenario", program: { prgPath: built.prgPath, symbolsFile: built.symbolsFile }, frameClock: { rasterLine: 251 }, maxFrames: 400,
          timeline: [{ frame: 380, assert: [{ memory: { at: "res_code", type: "u8", equals: 1 }, windowFrames: 350 }] }],
          server: { kind: "leaderboard", port, bind: ip },
        }, { timeoutMs: 280000 })).val;
        assert.ok(r.server, J(r).slice(0, 400));
        assert.ok(r.server.requests.length >= 1, `the device program sent no request: ${J(r).slice(0, 500)}`);
        assert.match(r.server.requests[0].request, /^SCORE C64 1234/);
        assert.match(r.server.requests[0].response, /^OK /);
        assert.equal(r.passed, true, J(r.failed));
      } finally {
        await c.call("c64_config", { op: "restore", path: before });
      }
      assert.deepEqual((await c.must("c64_config", { op: "diff", path: before })).val.diff, {}, "configuration not restored");
    },
  },
};
