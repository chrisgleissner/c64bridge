// What C64 Bridge sends to the VICE binary monitor: MON-088 (no Ping, Userport Set, Palette Get), MON-115 (Quit only to end a process it
// started) and MON-139 (Reset types 0 and 8..11, never the power-cycle type 1). The first test records the commands that tool operations
// send to the mock; the second scans the source of the client, because a recorded run cannot prove that a command is never sent.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toolRegistry } from "../../src/tools/registry/index.js";
import { context, withMocks } from "../helpers/gd2Mocks.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
// Command bytes from the VICE 3.10 command table (monitor_binary.h, test/fixtures/knowledge/vice/monitor-binary-3.10.json); only the three the document says are not sent.
const PING = 0x81, PALETTE_GET = 0x91, USERPORT_SET = 0xb2, RESET = 0xcc;

test("[A:MON-088 A:MON-139] reset, reboot and drive reset send Reset types 0 and 8, and never Ping, Palette Get or Userport Set", async () => {
  await withMocks("vice", async (client, vice) => {
    const ctx = context(client, "vice");
    for (const [tool, args] of [["c64_system", { op: "reset" }], ["c64_system", { op: "reboot" }], ["c64_drive", { op: "reset", drive: "8" }]]) {
      const result = await toolRegistry.invoke(tool, args, ctx);
      assert.ok(!result.isError, `${tool} ${JSON.stringify(args)}: ${JSON.stringify(result.content)}`);
    }
    assert.deepEqual(vice.resetTypes, [0, 0, 8], "reset and reboot send type 0; the drive reset sends the drive number");
    const sent = new Set(vice.commands.map(([command]) => command));
    for (const command of [PING, PALETTE_GET, USERPORT_SET]) assert.ok(!sent.has(command), `0x${command.toString(16)} was sent`);
    assert.ok(sent.has(RESET));
  });
});

test("[A:MON-088 A:MON-115 A:MON-139] the client source has no Ping, Palette Get or Userport Set, one caller of Quit, and no caller of resetHard", () => {
  const client = fs.readFileSync(path.join(root, "src/vice/viceClient.ts"), "utf8");
  const sent = [...client.matchAll(/this\.send\(\s*(0x[0-9a-f]{2})/gi)].map((m) => Number.parseInt(m[1], 16));
  assert.ok(sent.length > 20, "the scan found the send calls");
  for (const command of [PING, PALETTE_GET, USERPORT_SET]) assert.ok(!sent.includes(command), `viceClient.ts sends 0x${command.toString(16)}`);
  const callers = (needle) => {
    const out = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (full.endsWith(".ts") && fs.readFileSync(full, "utf8").includes(needle) && path.relative(root, full) !== "src/vice/viceClient.ts") out.push(path.relative(root, full));
      }
    };
    walk(path.join(root, "src"));
    return out;
  };
  assert.deepEqual(callers("resetHard("), [], "no caller of resetHard (Reset type 1)");
  assert.deepEqual(callers("client.quit()"), ["src/device.ts"], "Quit is sent only from device.ts (the poweroff of a session)");
  assert.deepEqual(callers(".reset(1)"), []);
});
