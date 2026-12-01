// Cases that are not tied to one operation: access modes, multi-backend switching.
import fs from "node:fs";
import path from "node:path";
import { assert } from "../lib.mjs";

const J = (v) => JSON.stringify(v);

async function withSession(c, key, opts, fn) {
  const s = await new c.Session(key, opts).start();
  try { return await fn(s); } finally { await s.close(); }
}

export default {
  "(access) read-only blocks writes and allows reads and backend selection": {
    noReset: true,
    async run(c) {
      await withSession(c, c.backend, { access: "read-only", viceMonitorPort: 6596 }, async (s) => {
        const status = await s.resource("c64://platform/status");
        assert.match(status, /Access mode: `read-only`/);
        const w = await s.call("c64_memory", { op: "write", address: "$C000", bytes: "01" });
        assert.ok(!w.ok, "write was allowed in read-only mode");
        assert.match(w.text, /write/i);
        assert.match(w.text, /read-only/i);
        const r = await s.call("c64_memory", { op: "read", address: "$0400", length: 4 });
        assert.ok(r.ok, `read blocked in read-only mode: ${r.text.slice(0, 200)}`);
        const sc = await s.call("c64_memory", { op: "read_screen" });
        assert.ok(sc.ok);
        const f = await s.call("c64_system", { op: "reset" });
        assert.ok(!f.ok, "reset was allowed in read-only mode");
        const active = c.isVice ? "vice" : c.isU2 ? "u2" : "c64u";
        const sel = await s.call("c64_select_backend", { op: "select", backend: active });
        assert.ok(sel.ok, `select blocked in read-only mode: ${sel.text.slice(0, 200)}`);
      });
    },
  },
  "(access) no-destructive blocks destructive operations only": {
    noReset: true,
    async run(c) {
      await withSession(c, c.backend, { access: "no-destructive", viceMonitorPort: 6597 }, async (s) => {
        // Destructive probe per backend: VICE poweroff would quit the emulator if the block failed; on hardware a
        // disk image creation is harmless if it were to run (the harness folder is removed at the end).
        const blocked = c.isVice
          ? await s.call("c64_system", { op: "poweroff" })
          : await s.call("c64_disk", { op: "create_image", format: "d64", path: `${c.deviceDir}/blocked.d64` });
        assert.ok(!blocked.ok, `destructive call allowed: ${blocked.text.slice(0, 200)}`);
        assert.match(blocked.text, /destructive|no-destructive/i);
        const w = await s.call("c64_memory", { op: "write", address: "$C000", bytes: "5A" });
        assert.ok(w.ok, `write blocked in no-destructive mode: ${w.text.slice(0, 200)}`);
        const r = await s.call("c64_memory", { op: "read", address: "$C000", length: 1 });
        assert.match(J(r.data), /5A/i);
      });
    },
  },
  "(multi) several backends configured: select switches, state stays per backend, greeting on both": {
    noReset: true,
    skip: { vice: "exercised once, in the C64U phase (it reaches both the C64U and VICE)", u64: "exercised once, in the C64U phase", u2: "exercised once, in the C64U phase (the U2 shares the machine)" },
    timeoutMs: 240000,
    async run(c) {
      await withSession(c, "multi", { viceMonitorPort: 6598 }, async (s) => {
        const status = await s.resource("c64://platform/status");
        assert.match(status, /`vice`/); assert.match(status, /`c64u`/);
        const sel = async (b) => { const r = await s.call("c64_select_backend", { op: "select", backend: b }, { timeoutMs: 90000 }); assert.ok(r.ok, `select ${b}: ${r.text.slice(0, 200)}`); };
        const rd = async () => (await s.call("c64_memory", { op: "read", address: "$C7F0", length: 2 })).data.hexData;
        await sel("vice");
        assert.ok((await s.call("c64_memory", { op: "write", address: "$C7F0", bytes: "AB CD" })).ok, "write on VICE failed");
        assert.match(await rd(), /ABCD/i, "VICE memory does not hold the bytes just written");
        await sel("c64u");
        assert.doesNotMatch(await rd(), /ABCD/i, "VICE memory visible on the C64U after switching");
        assert.match(await s.resource("c64://platform/status"), /Current platform: `c64u`/);
        await sel("vice");
        assert.match(await rd(), /ABCD/i, "VICE state lost after switching away and back");
        // The greeting workflow runs on both and restores the active backend.
        const g = await s.call("c64_program", { op: "cross_platform_greeting", platforms: ["vice", "c64u"], messageTemplate: "MULTI {PLATFORM}", captureScreenshot: false, verify: true }, { timeoutMs: 180000 });
        assert.ok(g.ok, g.text.slice(0, 300));
        assert.match(await s.resource("c64://platform/status"), /Current platform: `vice`/, "active backend not restored");
        await sel("c64u");
        assert.match((await s.call("c64_memory", { op: "read_screen" })).data.screen, /MULTI C64U/);
        await s.call("c64_system", { op: "reboot", waitForReady: true, readyTimeoutMs: 60000 }, { timeoutMs: 120000 });
      });
    },
  },
  "(vice) snapshot_save refuses a 1581 drive and the round trip works with a 1541 drive": {
    skip: { hw: "VICE only" },
    async run(c) {
      // VICE 3.10 cannot restore a snapshot that contains a 1581 drive (P5): the save must refuse and name the fix.
      const f = path.join(c.work, "drive.vsf");
      try {
        await c.must("c64_drive", { op: "set_mode", drive: "drive8", mode: "1581" });
        const refused = await c.mustFail("c64_vice", { op: "snapshot_save", path: f }, /1581/);
        assert.match(refused.text, /1541 or 1571/);
        assert.ok(!fs.existsSync(f), "a snapshot file was written despite the refusal");
        await c.must("c64_drive", { op: "set_mode", drive: "drive8", mode: "1541" });
        await c.must("c64_memory", { op: "write", address: "$C000", bytes: "12 34 56" });
        await c.must("c64_vice", { op: "snapshot_save", path: f }, { timeoutMs: 60000 });
        await c.must("c64_memory", { op: "write", address: "$C000", bytes: "FF FF FF" });
        await c.must("c64_vice", { op: "snapshot_restore", path: f }, { timeoutMs: 60000 });
        assert.match((await c.must("c64_memory", { op: "read", address: "$C000", length: 3 })).val.hexData, /123456/);
      } finally {
        await c.call("c64_drive", { op: "set_mode", drive: "drive8", mode: "1541" });
      }
    },
  },
  "(u2) the PRG runner error names the Cartridge Preference when the C64U keeps the internal bus": {
    skip: { vice: "U2 only", u64: "U2 only", c64u: "U2 only" },
    timeoutMs: 240000,
    async run(c) {
      const cat = "C64 and Cartridge Settings", item = "Cartridge Preference";
      const tiny = path.join(c.work, "hint.prg");
      fs.writeFileSync(tiny, Buffer.from([1, 8, 11, 8, 10, 0, 0x9e, 0x32, 0x30, 0x36, 0x31, 0, 0, 0, 0x60]));
      await withSession(c, "c64u", { viceMonitorPort: 6599 }, async (host) => {
        try {
          assert.ok((await host.call("c64_config", { op: "set", category: cat, item, value: "Auto" })).ok);
          const r = await c.call("c64_program", { op: "run_prg", path: tiny, location: "host" }, { timeoutMs: 90000 });
          assert.ok(!r.ok, "run_prg succeeded with Cartridge Preference Auto");
          assert.match(r.text, /Cartridge Preference/);
          assert.match(r.text, /External/);
        } finally {
          assert.ok((await host.call("c64_config", { op: "set", category: cat, item, value: "External" })).ok, "could not set External again");
        }
        const ok = await c.call("c64_program", { op: "run_prg", path: tiny, location: "host" }, { timeoutMs: 90000 });
        assert.ok(ok.ok, `run_prg failed with External: ${ok.text.slice(0, 300)}`);
      });
    },
  },
};
