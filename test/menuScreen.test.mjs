import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { menuMatrixIncludes, selectedMenuRowIncludes } from "../src/menuScreen.js";

// Oracle: machine:menu_screen recorded with the main menu open on a C64 Ultimate 1.2.1 and on the
// Ultimate 64 Elite build ea0ec543 (test/fixtures/knowledge/menu-screen/manifest.json, ledger rows
// 2026-12-03T17:17:14Z and 2026-12-03T17:17:43Z). The character bytes are ASCII, not screen codes, and the
// selected line is the one whose colour bytes have a non-zero background nibble ($61, $6D), framed by cells
// of other colours, so no menu line has one colour across all 40 cells.
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/knowledge/menu-screen");
const c64u = new Uint8Array(fs.readFileSync(path.join(DIR, "c64u-3811a3e2-main-menu.bin")));
const u64 = new Uint8Array(fs.readFileSync(path.join(DIR, "u64-ea0ec543-main-menu.bin")));

/** A 2000-byte menu matrix: character bytes per row, colour 12 everywhere, and the given rows highlighted. */
function matrix(rows, highlighted = {}) {
  const m = new Uint8Array(2000).fill(0x20);
  m.fill(0x0c, 1000);
  rows.forEach((bytes, r) => m.set(bytes, r * 40));
  for (const [r, [from, to, colour]] of Object.entries(highlighted)) m.fill(colour, 1000 + Number(r) * 40 + from, 1000 + Number(r) * 40 + to);
  return m;
}
const ascii = (s) => [...Buffer.from(s, "latin1")];
// "POWER CYCLE" as C64 screen codes (P = $10, O = $0F, ...): what the firmware does NOT send.
const screenCodes = [0x10, 0x0f, 0x17, 0x05, 0x12, 0x20, 0x03, 0x19, 0x03, 0x0c, 0x05];

test("[A:REST-127] menu text is read as ASCII from recorded C64U and U64 menu screens", () => {
  assert.equal(c64u.length, 2000);
  assert.equal(u64.length, 2000);
  assert.ok(menuMatrixIncludes(c64u, "DISK FILE BROWSER"));
  assert.ok(menuMatrixIncludes(u64, "Remote FTP Servers"));
  assert.ok(!menuMatrixIncludes(c64u, "POWER CYCLE"));
});

test("[A:REST-127] screen-code bytes do not count as menu text", () => {
  // Decoding the matrix as screen codes would read POWER CYCLE here and let power_cycle press RETURN.
  const m = matrix([[], screenCodes], { 1: [1, 39, 0x61] });
  assert.equal(menuMatrixIncludes(m, "POWER CYCLE"), false);
  assert.equal(selectedMenuRowIncludes(m, "POWER CYCLE"), false);
});

test("[A:REST-127] the selected menu line is found on recorded C64U and U64 menu screens", () => {
  assert.equal(selectedMenuRowIncludes(c64u, "DISK FILE BROWSER"), true);
  assert.equal(selectedMenuRowIncludes(c64u, "MEMORY & ROMS"), false);
  assert.equal(selectedMenuRowIncludes(u64, "RAM Disk"), true);
  assert.equal(selectedMenuRowIncludes(u64, "Flash Disk"), false);
});

test("[A:REST-127] a selected item inside a narrower window is found; reverse text counts as selected", () => {
  // A context menu drawn as a window over the main menu: frame cells at both sides keep other colours.
  const popup = matrix([[], [], ascii("    |Tool Menu       |"), ascii("    |Reset C64       |"), ascii("    |Power Cycle     |")], { 4: [5, 21, 0x61] });
  assert.equal(selectedMenuRowIncludes(popup, "POWER CYCLE"), true);
  assert.equal(selectedMenuRowIncludes(popup, "RESET C64"), false);
  const reverse = matrix([[], ascii("    |Reset C64       |"), [0x20, 0x20, 0x20, 0x20, 0x7c, ...ascii("Power Cycle").map((b) => b | 0x80)]]);
  assert.equal(selectedMenuRowIncludes(reverse, "POWER CYCLE"), true);
  assert.equal(selectedMenuRowIncludes(reverse, "RESET C64"), false);
  // Short or empty answers never verify a selection.
  assert.equal(selectedMenuRowIncludes(Uint8Array.from(ascii("POWER CYCLE")), "POWER CYCLE"), false);
});
