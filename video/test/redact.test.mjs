import test from "node:test";
import assert from "node:assert/strict";
import { redactHex, redactText } from "../lib/redact.mjs";

test("redactText replaces repo before home, including every occurrence", () => {
  assert.equal(
    redactText("/home/a/p/x /home/a/y", { repo: "/home/a/p", home: "/home/a" }),
    "<repo>/x ~/y",
  );
  assert.equal(
    redactText("/home/a/p /home/a/p", { repo: "/home/a/p", home: "/home/a" }),
    "<repo> <repo>",
  );
});

test("redactText treats paths literally", () => {
  assert.equal(
    redactText("a.b[1]/file aXb1/file", { repo: "a.b[1]", home: "missing" }),
    "<repo>/file aXb1/file",
  );
});

test("redactHex replaces UTF-8 path bytes in binary data and returns lower-case hex", () => {
  const bytes = Buffer.concat([
    Buffer.from([0xff, 0x00]),
    Buffer.from("/home/a/p/x /home/a/y", "utf8"),
    Buffer.from([0xfe]),
  ]);
  const expected = Buffer.concat([
    Buffer.from([0xff, 0x00]),
    Buffer.from("<repo>/x ~/y", "utf8"),
    Buffer.from([0xfe]),
  ]);

  assert.equal(
    redactHex(bytes.toString("hex").toUpperCase(), { repo: "/home/a/p", home: "/home/a" }),
    expected.toString("hex"),
  );
});

test("redactHex treats path bytes literally and leaves unmatched binary bytes alone", () => {
  const bytes = Buffer.concat([
    Buffer.from([0xff]),
    Buffer.from("a.b[1]", "utf8"),
    Buffer.from([0x00]),
    Buffer.from("aXb1", "utf8"),
  ]);
  const expected = Buffer.concat([
    Buffer.from([0xff]),
    Buffer.from("<repo>", "utf8"),
    Buffer.from([0x00]),
    Buffer.from("aXb1", "utf8"),
  ]);

  assert.equal(
    redactHex(bytes.toString("hex"), { repo: "a.b[1]", home: "not-present" }),
    expected.toString("hex"),
  );
});
