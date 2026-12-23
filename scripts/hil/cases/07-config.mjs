// c64_config
import fs from "node:fs";
import path from "node:path";
import { assemble, assert, sleep } from "../lib.mjs";

const J = (v) => JSON.stringify(v);

/** A harmless, reversible setting per backend: [category, item, original, changed]. */
function probeItem(c) {
  return c.isVice
    ? { category: "VICE", item: "SoundVolume", changed: 37 }
    : { category: "Printer Settings", item: "Page top margin (default is 5)", changed: 7 };
}
async function current(c, it) {
  const r = await c.must("c64_config", { op: "get", category: it.category, item: it.item });
  const v = r.val.value?.[it.category]?.[it.item] ?? r.val.value;
  if (v && typeof v === "object" && v.item === it.item && "value" in v) return v.value;
  return typeof v === "object" && v !== null && "current" in v ? v.current : v;
}
async function withItem(c, fn) {
  const it = probeItem(c);
  const orig = await current(c, it);
  try { await fn(it, orig); } finally { await c.call("c64_config", { op: "set", category: it.category, item: it.item, value: orig }); }
}

export default {
  "c64_config.list": {
    async run(c) {
      const r = await c.must("c64_config", { op: "list" });
      const names = r.val.categories.map((x) => x.name ?? x);
      assert.ok(names.includes(probeItem(c).category), `categories: ${names}`);
    },
  },
  "c64_config.get": {
    async run(c) {
      const it = probeItem(c);
      assert.notEqual(await current(c, it), undefined);
      const all = await c.must("c64_config", { op: "get", category: it.category });
      assert.match(J(all.val), new RegExp(it.item.replace(/[()]/g, ".")));
      await c.mustFail("c64_config", { op: "get", category: "No Such Category 123" });
      if (!c.isVice) {
        // Credentials are redacted unless asked for.
        const net = await c.must("c64_config", { op: "get", category: "Network Settings", item: "Network Password" });
        const raw = await c.must("c64_config", { op: "get", category: "Network Settings", item: "Network Password", includeSecretValues: true });
        assert.ok(J(net.val).length > 10 && J(raw.val).length > 10);
      }
    },
  },
  "c64_config.set": {
    async run(c) {
      await withItem(c, async (it, orig) => {
        await c.must("c64_config", { op: "set", category: it.category, item: it.item, value: it.changed });
        assert.equal(Number(await current(c, it)), it.changed);
        await c.mustFail("c64_config", { op: "set", category: it.category, item: "No Such Item", value: 1 });
      });
    },
  },
  "c64_config.batch_update": {
    async run(c) {
      if (c.isVice) {
        const before = await current(c, probeItem(c));
        try {
          await c.must("c64_config", { op: "batch_update", updates: { VICE: { SoundVolume: 41 } } });
          assert.equal(Number(await current(c, probeItem(c))), 41);
        } finally { await c.call("c64_config", { op: "set", category: "VICE", item: "SoundVolume", value: before }); }
        return;
      }
      const cat = "Printer Settings", a = "Page top margin (default is 5)", b = "Page height (default is 60)";
      const get = async (item) => Number(await current(c, { category: cat, item }));
      const [oa, ob] = [await get(a), await get(b)];
      try {
        await c.must("c64_config", { op: "batch_update", updates: { [cat]: { [a]: oa + 1, [b]: ob + 2 } } });
        assert.equal(await get(a), oa + 1);
        assert.equal(await get(b), ob + 2);
      } finally { await c.call("c64_config", { op: "batch_update", updates: { [cat]: { [a]: oa, [b]: ob } } }); }
    },
  },
  "c64_config.snapshot": {
    async run(c) {
      const f = path.join(c.work, "snap.json");
      const r = await c.must("c64_config", { op: "snapshot", path: f });
      const j = JSON.parse(fs.readFileSync(f, "utf8"));
      assert.ok(r.val.itemCount > 0 && J(j).includes(probeItem(c).item));
      const again = await c.call("c64_config", { op: "snapshot", path: f });
      assert.ok(!again.ok && /overwrite: true/.test(again.text), "an existing snapshot file is refused");
      await c.must("c64_config", { op: "snapshot", path: f, overwrite: true });
    },
  },
  "c64_config.diff": {
    async run(c) {
      const f = path.join(c.work, "diff.json");
      await c.must("c64_config", { op: "snapshot", path: f });
      assert.deepEqual((await c.must("c64_config", { op: "diff", path: f })).val.diff, {});
      await withItem(c, async (it, orig) => {
        await c.must("c64_config", { op: "set", category: it.category, item: it.item, value: it.changed });
        const d = (await c.must("c64_config", { op: "diff", path: f })).val.diff;
        assert.match(J(d), new RegExp(String(it.changed)));
      });
    },
  },
  "c64_config.restore": {
    async run(c) {
      const f = path.join(c.work, "restore.json");
      await c.must("c64_config", { op: "snapshot", path: f });
      const it = probeItem(c);
      await c.must("c64_config", { op: "set", category: it.category, item: it.item, value: it.changed });
      const r = await c.must("c64_config", { op: "restore", path: f });
      assert.equal(r.val.restored, true);
      assert.deepEqual((await c.must("c64_config", { op: "diff", path: f })).val.diff, {}, "restore left differences");
    },
  },
  "c64_config.info": {
    async run(c) {
      const r = await c.must("c64_config", { op: "info" });
      if (c.isVice) assert.equal(r.val.emulator, "vice");
      else assert.match(r.val.product, c.isU2 ? /Ultimate II/ : c.backend === "u64" ? /Ultimate 64/ : /C64 Ultimate/);
    },
  },
  "c64_config.version": {
    async run(c) {
      const r = await c.must("c64_config", { op: "version" });
      if (c.isVice) assert.equal(r.val.emulator, "vice");
      else assert.match(String(r.val.version), /^\d+\.\d+/);
    },
  },
  "c64_config.read_debugreg": {
    async run(c) {
      const r = await c.must("c64_config", { op: "read_debugreg" });
      assert.match(r.val.value, /^[0-9A-Fa-f]{2}$/);
    },
  },
  "c64_config.write_debugreg": {
    async run(c) {
      const before = (await c.must("c64_config", { op: "read_debugreg" })).val.value;
      await c.must("c64_config", { op: "write_debugreg", value: before });
      assert.equal((await c.must("c64_config", { op: "read_debugreg" })).val.value.toUpperCase(), before.toUpperCase());
      await c.mustFail("c64_config", { op: "write_debugreg", value: "ZZ" });
    },
  },
  "c64_config.apply_profile": {
    async run(c) {
      const before = path.join(c.work, "profile-before.json");
      await c.must("c64_config", { op: "snapshot", path: before });
      const r = await c.must("c64_config", { op: "apply_profile", machine: c.isVice ? { videoStandard: "PAL", reu: { sizeMb: 2 } } : { videoStandard: "PAL", turbo: 1 } });
      assert.ok(r.val.snapshotPath && fs.existsSync(r.val.snapshotPath), "snapshotPath missing");
      if (c.isU2) {
        // The U2 has no "U64 Specific Settings": every item must be reported as unsupported with a reason.
        assert.ok(r.val.unsupported.length >= 1 && r.val.unsupported.every((u) => u.reason), J(r.val).slice(0, 300));
      } else assert.ok(Object.keys(r.val.applied).length >= 1, J(r.val).slice(0, 300));
      if (c.isVice) assert.match(J(r.val.applied), /REU/);
      await c.must("c64_config", { op: "restore", path: r.val.snapshotPath });
      assert.deepEqual((await c.must("c64_config", { op: "diff", path: before })).val.diff, {}, "profile restore left differences");
    },
  },
  "c64_config.write_cfg": {
    async run(c) {
      const prg = path.join(c.work, "cfgtest.prg");
      fs.writeFileSync(prg, Buffer.from([0x01, 0x08, 0x00, 0x00]));
      const r = await c.must("c64_config", { op: "write_cfg", machine: { videoStandard: "PAL", turbo: 1 }, prgPath: prg });
      const cfg = path.join(c.work, "cfgtest.cfg");
      assert.ok(fs.existsSync(cfg), `sidecar not written: ${J(r.val).slice(0, 200)}`);
      assert.ok(fs.statSync(cfg).size > 0);
      await c.mustFail("c64_config", { op: "write_cfg", machine: { turbo: 1 }, prgPath: prg }, /exist|overwrite/i);
      await c.must("c64_config", { op: "write_cfg", machine: { turbo: 1 }, prgPath: prg, overwrite: true });
    },
  },
  "c64_config.save_flash": {
    writesFlash: true,
    skip: { vice: "unsupported per c64://platform/status" },
    async run(c) {
      // Persist one category only; the original value is saved back in the finally block.
      const it = probeItem(c);
      const orig = await current(c, it);
      try {
        await c.must("c64_config", { op: "set", category: it.category, item: it.item, value: it.changed });
        await c.must("c64_config", { op: "save_flash", category: it.category }, { timeoutMs: 60000 });
        await c.must("c64_config", { op: "set", category: it.category, item: it.item, value: orig });
        await c.must("c64_config", { op: "load_flash", category: it.category }, { timeoutMs: 60000 });
        assert.equal(Number(await current(c, it)), it.changed, "the saved value did not come back from flash");
      } finally {
        await c.call("c64_config", { op: "set", category: it.category, item: it.item, value: orig });
        await c.call("c64_config", { op: "save_flash", category: it.category }, { timeoutMs: 60000 });
      }
      assert.equal(Number(await current(c, it)), Number(orig));
    },
  },
  "c64_config.load_flash": {
    skip: { vice: "unsupported per c64://platform/status" },
    async run(c) {
      const it = probeItem(c);
      const orig = await current(c, it);
      try {
        await c.must("c64_config", { op: "set", category: it.category, item: it.item, value: it.changed });
        await c.must("c64_config", { op: "load_flash", category: it.category }, { timeoutMs: 60000 });
        assert.equal(Number(await current(c, it)), Number(orig), "load_flash did not bring back the flash value");
      } finally { await c.call("c64_config", { op: "set", category: it.category, item: it.item, value: orig }); }
    },
  },
  "c64_config.reset_defaults": {
    skip: { vice: "unsupported per c64://platform/status" },
    async run(c) {
      const it = probeItem(c);
      const snap = path.join(c.work, "defaults.json");
      await c.must("c64_config", { op: "snapshot", path: snap });
      try {
        await c.must("c64_config", { op: "set", category: it.category, item: it.item, value: it.changed });
        await c.must("c64_config", { op: "reset_defaults", category: it.category }, { timeoutMs: 60000 });
        assert.equal(Number(await current(c, it)), 5, "factory default of the item is 5");
      } finally {
        await c.call("c64_config", { op: "restore", path: snap });
      }
      assert.deepEqual((await c.must("c64_config", { op: "diff", path: snap })).val.diff, {});
    },
  },
  "c64_config.shuffle": {
    needsRunner: true,
    skip: { vice: "unsupported per c64://platform/status" },
    async run(c) {
      const src = (v, a) => `*=$0801\n .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00\n lda #$${v}\n sta $${a}\n rts\n`;
      // The firmware lookup returns one file per extension, so the program goes in a folder of its own.
      const sdir = path.join(c.work, "shuf");
      fs.mkdirSync(sdir, { recursive: true });
      fs.writeFileSync(path.join(sdir, "shuf1.prg"), (await assemble(src("71", "C105"))).prg);
      await c.must("c64_disk", { op: "upload", inputPath: sdir, path: c.deviceDir, overwrite: true });
      await c.must("c64_memory", { op: "write", address: "$C105", bytes: "00 00" });
      const r = await c.must("c64_config", { op: "shuffle", root: `${c.deviceDir}/shuf`, extensions: ["prg"], durationMs: 1500, maxPrograms: 2, resetDelayMs: 100, captureScreen: true, outputPath: path.join(c.work, "shuffle") }, { timeoutMs: 120000 });
      assert.match(J(r.val), /shuf/i);
      const v = (await c.must("c64_memory", { op: "read", address: "$C105", length: 2 })).val.hexData;
      assert.ok(/71|72/.test(v), `no shuffled program ran: ${v}`);
    },
  },
};
