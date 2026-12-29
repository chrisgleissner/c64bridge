import test from "#test/runner";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "c64bridge-rag-refresh-"));
const extraDoc = path.join(root, "extra.txt");
const config = {
  C64BRIDGE_ASSET_ROOT: root,
  RAG_EMBEDDINGS_DIR: path.join(root, "data"),
  RAG_DOC_FILES: extraDoc,
  RAG_BUILD_ON_START: "1",
  RAG_REINDEX_INTERVAL_MS: "0",
};
Object.assign(process.env, config);
const { initRag } = await import("../src/rag/init.ts");
const { LocalMiniHashEmbedding } = await import("../src/rag/embeddings.ts");

const indexPath = (category) => path.join(root, "data", `embeddings_${category}.json`);
const categories = ["basic", "asm", "mixed", "hardware", "other"];
const readIndexes = async () => Promise.all(categories.map((category) => fs.readFile(indexPath(category), "utf8")));

async function put(file, text) {
  const full = path.join(root, file);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, text);
  // Give edits a distinct timestamp even on filesystems with coarse timestamps.
  const modified = new Date(Date.now() + 1000);
  await fs.utimes(full, modified, modified);
}

async function reset(t) {
  await fs.rm(root, { recursive: true, force: true });
  Object.assign(process.env, config);
  const embed = LocalMiniHashEmbedding.prototype.embed;
  // A retriever refreshes its index on a timer for as long as the server runs. Here it must end with its test: otherwise
  // it writes into the folder while the folder is deleted.
  const startTimer = globalThis.setInterval;
  const timers = [];
  const refreshes = [];
  globalThis.setInterval = (callback, ...rest) => {
    const timer = startTimer(() => { refreshes.push(callback()); }, ...rest);
    timers.push(timer);
    return timer;
  };
  t.after(async () => {
    globalThis.setInterval = startTimer;
    timers.forEach((timer) => clearInterval(timer));
    await Promise.allSettled(refreshes);
    LocalMiniHashEmbedding.prototype.embed = embed;
    process.env.RAG_REINDEX_INTERVAL_MS = "0";
    await fs.rm(root, { recursive: true, force: true });
  });
  return embed;
}

async function snippets(retriever) {
  return (await retriever.retrieve("fixture", 20)).map(({ snippet }) => snippet).join("\n");
}

test("RAG startup refreshes curated Markdown, SIDSource YAML and extra docs and drops removed paths", async (t) => {
  await reset(t);
  await put("data/sound/sid-spec.md", "# Sound\n\nold sound body");
  await put("data/sound/examples/score.yaml", "# old score body");
  await put("data/io/cia-spec.md", "# Keep\n\nobsolete deleted body");
  await put("data/io/io-spec.md", "# Move\n\nmove body");
  await put("extra.txt", "old extra body");
  const first = await initRag();
  assert.match(await snippets(first), /old sound body/);

  async function checkFileEdit(file, content, marker) {
    await put(file, content);
    // A checkout may install a changed source with an old mtime.
    await fs.utimes(path.join(root, file), 1000, 1000);
    assert.match(await snippets(await initRag()), marker);
    assert.match((await readIndexes()).join("\n"), marker);
  }
  await checkFileEdit("data/sound/sid-spec.md", "# Sound\n\nnew sound body", /new sound body/);
  await checkFileEdit("data/sound/examples/score.yaml", "# new score body", /new score body/);
  await checkFileEdit("extra.txt", "new extra body", /new extra body/);
  await checkFileEdit("data/printer/printer-spec.md", "# Added\n\nnew added body", /new added body/);

  await fs.rm(path.join(root, "data/io/cia-spec.md"));
  const deleted = await snippets(await initRag());
  assert.doesNotMatch(deleted, /old (?:sound|score|extra) body|obsolete deleted body/);
  assert.doesNotMatch((await readIndexes()).join("\n"), /data\/io\/cia-spec\.md/);

  await fs.rename(path.join(root, "data/io/io-spec.md"), path.join(root, "data/io/cia-spec.md"));
  await initRag();
  const renamed = (await readIndexes()).join("\n");
  assert.match(renamed, /data\/io\/cia-spec\.md/);
  assert.doesNotMatch(renamed, /data\/io\/io-spec\.md/);
});

test("RAG startup skips unchanged builds without rewriting unchanged index files", async (t) => {
  const embed = await reset(t);
  await put("data/memory/memory-map.md", "# Test\n\nfirst body");
  await initRag();
  const firstBasicMtime = (await fs.stat(indexPath("basic"))).mtimeMs;
  let embeds = 0;
  LocalMiniHashEmbedding.prototype.embed = function (text) {
    embeds++;
    return embed.call(this, text);
  };
  await put("data/memory/memory-map.md", "# Test\n\nsecond body");
  await initRag();
  assert.ok(embeds > 0);
  assert.equal((await fs.stat(indexPath("basic"))).mtimeMs, firstBasicMtime);
  embeds = 0;
  await put("doc/plans/ignored.md", "# Ignored\n\nbody");
  await put("data/sound/ignored.bin", "ignored data");
  await initRag();
  await initRag();
  assert.equal(embeds, 0);
});

test("RAG startup diagnoses corrupt categories, keeps good results and rebuilds only when enabled", async (t) => {
  await reset(t);
  await put("data/memory/memory-map.md", "# Test\n\nretained documentation");
  await put("data/basic/examples/sample.bas", "10 PRINT \"RESTORED BASIC\"");
  await initRag();
  const malformed = "{";
  const missingRecords = "{}";
  await fs.writeFile(indexPath("basic"), malformed);
  await fs.writeFile(indexPath("mixed"), missingRecords);
  await fs.writeFile(indexPath("asm"), JSON.stringify({ dim: 384, model: "LocalMiniHashEmbedding", records: [null] }));

  const warn = console.warn;
  const diagnostics = [];
  console.warn = (...args) => diagnostics.push(args.join(" "));
  t.after(() => { console.warn = warn; });
  process.env.RAG_BUILD_ON_START = "0";
  const readOnly = await initRag();
  assert.match(await snippets(readOnly), /retained documentation/);
  assert.equal(await fs.readFile(indexPath("basic"), "utf8"), malformed);
  assert.equal(await fs.readFile(indexPath("mixed"), "utf8"), missingRecords);
  for (const category of ["basic", "mixed", "asm"]) {
    assert.match(diagnostics.join("\n"), new RegExp(`embeddings_${category}\\.json`));
  }

  process.env.RAG_BUILD_ON_START = "1";
  const repaired = await initRag();
  assert.match(await snippets(repaired), /RESTORED BASIC/);
  for (const file of await readIndexes()) assert.ok(Array.isArray(JSON.parse(file).records));
});

test("RAG refresh restores disk indexes when a replacement fails partway through", async (t) => {
  await reset(t);
  await put("data/basic/examples/sample.bas", "10 PRINT \"original BASIC body\"");
  await put("data/memory/memory-map.md", "# Test\n\noriginal document body");
  await initRag();
  const before = await readIndexes();
  await put("data/basic/examples/sample.bas", "10 PRINT \"edited BASIC body\"");
  await put("data/memory/memory-map.md", "# Test\n\nedited document body");

  const rename = fs.rename;
  let blocked = false;
  fs.rename = async (from, to) => {
    if (!blocked && to === indexPath("other")) {
      blocked = true;
      throw new Error("injected index replacement failure");
    }
    return rename(from, to);
  };
  const retained = await initRag().finally(() => { fs.rename = rename; });
  assert.ok(blocked);
  assert.match(await snippets(retained), /original document body/);
  assert.deepEqual(await readIndexes(), before);
  assert.match(await snippets(await initRag()), /edited document body/);
});

async function until(condition) {
  const deadline = Date.now() + 5000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("RAG watcher did not reach the expected state");
    await delay(10);
  }
}

test("RAG watcher serializes refreshes, catches up edits and keeps the last usable indexes after failure", async (t) => {
  const embed = await reset(t);
  await put("data/memory/memory-map.md", "# Test\n\noriginal watcher body");
  process.env.RAG_REINDEX_INTERVAL_MS = "25";
  const setInterval = globalThis.setInterval;
  let ticks = 0;
  let watcher;
  globalThis.setInterval = (callback, ...args) => {
    watcher = setInterval(() => {
      ticks++;
      return callback();
    }, ...args);
    return watcher;
  };
  const retriever = await initRag().finally(() => { globalThis.setInterval = setInterval; });
  t.after(() => clearInterval(watcher));
  const originalFiles = await readIndexes();
  let running = 0;
  let maxRunning = 0;
  let fail = true;
  let failed = false;
  const release = Promise.withResolvers();
  t.after(() => release.resolve());

  LocalMiniHashEmbedding.prototype.embed = async function (text) {
    if (!text.includes("watcher body")) return embed.call(this, text);
    maxRunning = Math.max(maxRunning, ++running);
    try {
      if (text.includes("blocked watcher body")) {
        await release.promise;
      } else if (fail) {
        failed = true;
        throw new Error("injected refresh failure");
      }
      return await embed.call(this, text);
    } finally {
      running--;
    }
  };

  await put("data/memory/memory-map.md", "# Test\n\nblocked watcher body");
  await until(() => running > 0);
  const firstTick = ticks;
  await until(() => ticks >= firstTick + 5);
  assert.equal(maxRunning, 1);
  await put("data/memory/memory-map.md", "# Test\n\nlatest watcher body");
  release.resolve();
  await until(() => failed);
  assert.match(await snippets(retriever), /original watcher body/);
  assert.deepEqual(await readIndexes(), originalFiles);
  fail = false;
  await until(async () => /latest watcher body/.test(await snippets(retriever)));
  assert.match((await readIndexes()).join("\n"), /latest watcher body/);
  assert.equal(maxRunning, 1);
});

test("RAG publishers sharing an embeddings directory cannot overwrite a newer generation", async (t) => {
  await reset(t);
  await put("data/memory/memory-map.md", "# Test\n\nfirst publisher body");
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const rename = fs.rename;
  let paused = false;
  fs.rename = async (from, to) => {
    if (!paused && to === indexPath("other")) {
      paused = true;
      entered.resolve();
      await release.promise;
    }
    return rename(from, to);
  };
  const first = initRag();
  let second;
  try {
    await entered.promise;
    await put("data/memory/memory-map.md", "# Test\n\nsecond publisher body");
    let secondFinished = false;
    second = initRag().finally(() => { secondFinished = true; });
    const locks = path.join(root, "data", ".rag-freshness.lock");
    await until(async () => secondFinished || (await fs.readdir(locks).catch(() => []))
      .filter((entry) => entry.endsWith(".json")).length === 2);
    release.resolve();
    await Promise.all([first, second]);
    assert.match((await readIndexes()).join("\n"), /second publisher body/);
    assert.match(await snippets(await initRag()), /second publisher body/);
  } finally {
    release.resolve();
    await Promise.allSettled([first, second]);
    fs.rename = rename;
  }
});
