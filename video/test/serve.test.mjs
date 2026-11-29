import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inside, redactTrace, startServer } from "../lib/serve.mjs";

const paths = { repo: "/home/someone/repo", home: "/home/someone" };

test("a served trace holds no host path, in text or in monitor bytes", () => {
  const record = { ch: "bm", hex: Buffer.from("x/home/someone/repo/a /home/someone/b").toString("hex"), raw: "/home/someone/repo/a", args: ["/home/someone/b"] };
  const redacted = JSON.parse(redactTrace(`${JSON.stringify(record)}\n`, paths));
  assert.equal(redacted.raw, "<repo>/a");
  assert.deepEqual(redacted.args, ["~/b"]);
  assert.equal(Buffer.from(redacted.hex, "hex").toString(), "x<repo>/a ~/b");
});

test("serves shots, data and work files, and nothing outside them", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-video-serve-"));
  for (const [file, content] of [["web/index.html", "page"], ["data/facts.json", "{}"], ["shot/trace.jsonl", '{"raw":"/home/someone/b"}\n'], ["work/hello/dissect.png", "png"], ["secret", "no"]]) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
  const server = await startServer({ dataDir: path.join(root, "data"), shots: { hello: path.join(root, "shot") }, workRoot: path.join(root, "work"), webRoot: path.join(root, "web"), paths });
  const get = async (url) => {
    const reply = await fetch(`${server.url}${url}`);
    return [reply.status, await reply.text()];
  };
  try {
    assert.deepEqual(await get("/"), [200, "page"]);
    assert.deepEqual(await get("/data/facts.json"), [200, "{}"]);
    assert.deepEqual(await get("/data/shots/hello/trace.jsonl"), [200, '{"raw":"~/b"}\n']);
    assert.deepEqual(await get("/data/work/hello/dissect.png"), [200, "png"]);
    assert.equal((await get("/data/shots/other/trace.jsonl"))[0], 404);
    assert.equal((await get("/data/shots/hello/..%2Fsecret"))[0], 404);
    assert.equal((await get("/..%2Fsecret"))[0], 404);
    assert.equal(inside("/a/b", "../c"), undefined);
  } finally {
    await server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
