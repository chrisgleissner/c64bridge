import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { MAX_HTML_BYTES, buildExport, readIndexedPng } from "../export-architecture.mjs";
import { encodeIndexedPng } from "../lib/png.mjs";

test("the export reads recorded frames", () => {
  const image = readIndexedPng(encodeIndexedPng(2, 1, Uint8Array.from([0, 1]), [[0, 0, 0], [255, 16, 1]]));
  assert.equal(image.colorAt(1, 0), "#ff1001");
  assert.throws(() => readIndexedPng(Buffer.alloc(8)), /indexed PNG/);
});

const shots = new URL("../.cache/shots.json", import.meta.url);
const recorded = fs.existsSync(shots) ? JSON.parse(fs.readFileSync(shots, "utf8")) : {};

test("the exported page is self-contained, small, and its script runs", { skip: !(recorded.hello && recorded.preset) && "shots hello and preset are not recorded" }, () => {
  const palette = Array.from({ length: 16 }, (_, i) => [i, i, i]);
  const { html, svg } = buildExport({ shots: recorded, palette, css: fs.readFileSync(new URL("../web/style.css", import.meta.url), "utf8") });
  assert.ok(Buffer.byteLength(html) < MAX_HTML_BYTES);
  for (const text of [html, svg]) {
    assert.doesNotMatch(text.replaceAll("http://www.w3.org/2000/svg", ""), /(?:src|href)="https?:|url\((?!data:)["']?[/a-z]/);
    assert.match(text, /data:font\/woff2;base64,/);
  }
  assert.match(html, /prefers-reduced-motion/);
  const script = /<script>\n([\s\S]*)<\/script>/.exec(html)[1];
  let drawn = "";
  const callbacks = [];
  const run = new Function("window", "document", "requestAnimationFrame", script);
  run({ matchMedia: () => ({ matches: false }) },
    { getElementById: () => ({ set innerHTML(value) { drawn = value; } }), fonts: { ready: { then: (done) => done() } } },
    (callback) => callbacks.push(callback));
  callbacks.shift()(0);
  const first = drawn;
  callbacks.shift()(20 * 1500);
  assert.match(first, /^<svg /);
  assert.notEqual(drawn, first);
});
