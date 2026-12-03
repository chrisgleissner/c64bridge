#!/usr/bin/env node
// Extracts PETSCII/keyboard/CIA-initialisation facts from the KERNAL image 901227-03 (registered as KERNAL-03) by running
// its routines in the 6502-toolkit CPU emulator (see test/helpers/kernalRun.mjs) into kernal-petscii-keyboard.json.
// Usage: node --import tsx/esm extract-kernal.mjs     (needs the VICE ROM images; VICE_ROM_DIR overrides the directory)
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadKernal, screenOutput, ioinit, keyboardTables } from "../../../helpers/kernalRun.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const rom = loadKernal();
const sha = crypto.createHash("sha256").update(rom).digest("hex");
if (sha !== "83c60d47047d7beab8e5b7bf6f67f80daa088b7a6a27de0d7e016f6484042721") throw new Error("unexpected KERNAL image " + sha);

// screen code produced by each PETSCII code (cursor at column 0, no quote mode, reverse off and on)
const petsciiToScreen = [];
for (let code = 0; code < 256; code++) {
  const plain = screenOutput(rom, code);
  const rvs = screenOutput(rom, code, { reverse: true });
  petsciiToScreen.push({ code, plainScreen: plain.changedCells === 1 ? plain.screen : null, reverseScreen: rvs.changedCells === 1 ? rvs.screen : null, column: plain.column, row: plain.row, reverseAfter: plain.reverse, colourAfter: plain.colour, d018: plain.ioWrites.filter((w) => w.address === 0xd018).map((w) => w.value) });
}
const out = {
  schema: 1,
  generator: "test/fixtures/knowledge/vic-io/extract-kernal.mjs",
  rom: { name: "KERNAL-03", sha256: sha },
  note: "plainScreen/reverseScreen: screen code written at column 0 by CHROUT's screen routine ($E716) for a printable code (null: control code, nothing drawn); d018: values stored to $D018 starting from $D018=0 in the model",
  keyboard: keyboardTables(rom),
  petsciiToScreen,
  ioinit: ioinit(rom),
};
fs.writeFileSync(path.join(here, "kernal-petscii-keyboard.json"), JSON.stringify(out) + "\n");
console.log("wrote kernal-petscii-keyboard.json", out.ioinit.length, "ioinit writes");
