// A VICE that nobody sees ends together with the server, even when the server is killed and cannot stop it.
import test from "#test/runner";
import assert from "#test/assert";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { endsWithServer } from "../src/vice/process.js";

const onLinux = { skip: process.platform !== "linux" || !fs.existsSync("/usr/bin/setpriv") };
const alive = (pid) => { try { return !/^State:\s+Z/m.test(fs.readFileSync(`/proc/${pid}/status`, "utf8")); } catch { return false; } };

test("a program started with endsWithServer ends when its parent is killed", onLinux, async (t) => {
  // The parent stands for the server: it starts a long-running program with the command and prints its process number.
  const [command, args] = endsWithServer("sleep", ["300"]);
  const script = `const c = require("node:child_process").spawn(${JSON.stringify(command)}, ${JSON.stringify(args)}, { stdio: "ignore" }); console.log(c.pid); setInterval(() => {}, 1000);`;
  const parent = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "inherit"] });
  const pid = Number(await new Promise((resolve) => parent.stdout.once("data", resolve)));
  t.after(() => { parent.kill("SIGKILL"); if (alive(pid)) process.kill(pid, "SIGKILL"); });
  // setpriv has replaced itself with the program: only then is the signal set.
  while (alive(pid) && !fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").startsWith("sleep")) await delay(10);
  assert.ok(alive(pid));
  parent.kill("SIGKILL");
  for (const end = Date.now() + 10_000; alive(pid) && Date.now() < end;) await delay(20);
  assert.equal(alive(pid), false);
});

test("a program that does not exist keeps its command, so that its start reports the usual error", () => {
  assert.deepEqual(endsWithServer("/no/such/x64sc", ["-warp"]), ["/no/such/x64sc", ["-warp"]]);
  assert.deepEqual(endsWithServer("no-such-program-x64sc", []), ["no-such-program-x64sc", []]);
});

test("a setpriv that does not know the option is not used", onLinux, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "setpriv-"));
  const saved = process.env.PATH;
  try {
    const script = path.join(dir, "setpriv");
    fs.writeFileSync(script, "#!/bin/sh\necho 'setpriv: unrecognized option' >&2\nexit 1\n", { mode: 0o755 });
    process.env.PATH = `${dir}:${saved}`;
    assert.deepEqual(endsWithServer("sleep", ["300"]), ["sleep", ["300"]]);
    process.env.PATH = saved;
    assert.match(endsWithServer("sleep", ["300"])[0], /\/setpriv$/);
  } finally {
    process.env.PATH = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
