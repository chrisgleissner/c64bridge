import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fork } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { withTaskStateLock } from "../src/taskStateLock.js";

function lockFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-lock-"));
  const file = path.join(base, "tasks.json");
  const lock = `${file}.lock`;
  fs.mkdirSync(lock, { recursive: true });
  return { base, file, lock };
}

function plantClaim(lock, pid, ageMs = 0, identity) {
  const claim = path.join(lock, `${pid}_${randomUUID()}.json`);
  fs.writeFileSync(claim, JSON.stringify({ choosing: true, ticket: 0, identity }));
  if (ageMs > 0) {
    const then = new Date(Date.now() - ageMs);
    fs.utimesSync(claim, then, then);
  }
  return claim;
}

test("I18 a claim with this process's PID that this process does not hold is stale", async () => {
  const { base, file, lock } = lockFixture();
  try {
    // A restarted server in a container usually gets the PID of the crashed one.
    const leftover = plantClaim(lock, process.pid);
    const started = Date.now();
    assert.equal(await withTaskStateLock(file, async () => 42), 42);
    assert.ok(Date.now() - started < 2_000, `acquired in ${Date.now() - started} ms`);
    assert.equal(fs.existsSync(leftover), false, "the leftover claim was removed");
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("I18 a claim left by a previous owner of a live PID is ignored on Linux", { skip: process.platform !== "linux" }, async () => {
  const { base, file, lock } = lockFixture();
  try {
    // PID 1 always exists; its claim stands for a dead server whose PID was reused.
    const reused = plantClaim(lock, 1, 0, "00000000-0000-0000-0000-000000000000:0");
    const started = Date.now();
    assert.equal(await withTaskStateLock(file, async () => "ok"), "ok");
    assert.ok(Date.now() - started < 2_000, `acquired in ${Date.now() - started} ms`);
    assert.equal(fs.existsSync(reused), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("I18 an aged legacy claim of a live process and concurrent local claims still exclude", async () => {
  const { base, file, lock } = lockFixture();
  try {
    const live = plantClaim(lock, 1, 90_000);
    // Ticket 0 while choosing: a live contender. Release it shortly so the lock is acquired afterwards.
    setTimeout(() => fs.rmSync(live, { force: true }), 300);
    const started = Date.now();
    let inside = 0;
    let maxInside = 0;
    await Promise.all(Array.from({ length: 4 }, () => withTaskStateLock(file, async () => {
      inside += 1;
      maxInside = Math.max(maxInside, inside);
      await new Promise((resolve) => setTimeout(resolve, 20));
      inside -= 1;
    })));
    assert.ok(Date.now() - started >= 250, "waited for the live claim");
    assert.equal(maxInside, 1, "mutual exclusion among holders of this process");
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

function startWriter(file) {
  const child = fork(new URL("./fixtures/task-state-writer.mjs", import.meta.url), [file], {
    execPath: process.versions.bun ? "node" : process.execPath,
    execArgv: ["--import", "tsx/esm"],
  });
  return { child, exited: once(child, "exit"), entered: once(child, "message").then(([message]) => message) };
}

test("a suspended writer retains an aged claim and both writers' updates survive", {
  skip: process.platform !== "linux", timeout: 60_000, // it waits for the 10 s of the lock, and for another process
}, async () => {
  const { base, file, lock } = lockFixture();
  fs.writeFileSync(file, "[]");
  const { child, exited, entered } = startWriter(file);
  try {
    assert.deepEqual(await Promise.race([entered, exited]), "entered");
    child.kill("SIGSTOP");
    const deadline = Date.now() + 2_000;
    while (!/^State:\s+T/m.test(fs.readFileSync(`/proc/${child.pid}/status`, "utf8"))) {
      assert.ok(Date.now() < deadline, "writer did not stop");
      await delay(5);
    }
    const [name] = fs.readdirSync(lock);
    const old = new Date(Date.now() - 90_000);
    fs.utimesSync(path.join(lock, name), old, old);

    const update = () => withTaskStateLock(file, async () => {
      const state = JSON.parse(fs.readFileSync(file, "utf8"));
      fs.writeFileSync(file, JSON.stringify([...state, "parent"]));
    });
    await assert.rejects(update, /Timed out waiting for background task state lock/);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), []);

    child.kill("SIGCONT");
    child.send("write");
    await update();
    assert.deepEqual(await exited, [0, null]);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), ["child", "parent"]);
  } finally {
    child.kill("SIGKILL");
    await exited;
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("a crashed writer's claim is reclaimed", { timeout: 60_000 }, async () => {
  const { base, file, lock } = lockFixture();
  fs.writeFileSync(file, "[]");
  const { child, exited, entered } = startWriter(file);
  try {
    assert.deepEqual(await Promise.race([entered, exited]), "entered");
    child.kill("SIGKILL");
    await exited;
    assert.equal(fs.readdirSync(lock).length, 1);
    await withTaskStateLock(file, async () => {});
    assert.deepEqual(fs.readdirSync(lock), []);
  } finally {
    child.kill("SIGKILL");
    await exited;
    fs.rmSync(base, { recursive: true, force: true });
  }
});
