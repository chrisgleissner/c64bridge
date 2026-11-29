// Shot `tour` (ROUND2.md W2a): PETSCII, a Pulse Guard sprite, RAM, a disk directory and BASIC help.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { buildGame } from "../../examples/sidwave-showcase/build.mjs";
import { CROP, visiblePixels } from "../lib/step.mjs";

/** The message of a BASIC error on the screen, such as "?SYNTAX ERROR IN 10", or undefined. */
export function basicError(screen) {
  return /\?[A-Z][A-Z ]*? +ERROR(?: +IN +\d+)?/.exec(String(screen))?.[0];
}

/** A 1541 image made with VICE's c1541. VICE cannot use c64_disk create_image. */
function tourDisk(image, files) {
  const writes = files.flatMap(({ file, name }) => ["-write", file, name]);
  execFileSync("c1541", ["-format", "tour disk,tb", "d64", image, ...writes], { stdio: "pipe" });
}

/** Reject a uniform C64 display area, even when its border has another colour. */
function nonblank(frame, label) {
  const pixels = visiblePixels(frame);
  const counts = new Uint32Array(256);
  for (let y = 40; y < 240; y += 1) {
    for (let x = 32; x < 352; x += 1) counts[pixels[y * CROP.width + x]] += 1;
  }
  counts.sort();
  if (counts[254] < 64) throw new Error(`${label} capture is blank`);
  return frame;
}

export default {
  name: "tour",
  async run(shot) {
    const ready = () => shot.tool("c64_memory", { op: "wait_for_text", pattern: "READY.", timeoutMs: 15000 });
    /** Every picture of this shot must come from a machine that reports no BASIC error. */
    const noError = async (label) => {
      const screen = await shot.tool("c64_memory", { op: "read_screen" });
      const found = basicError(screen.text);
      if (found) throw new Error(`${label}: the C64 screen shows "${found}"`);
    };
    const capture = async (number, mark) => {
      const result = await shot.call(number, "c64_graphics", { op: "capture_frame", count: 1, includePixels: true });
      const frame = nonblank(result.data?.frames?.[0], mark);
      shot.mark(mark);
      shot.writer.add(frame);
    };
    const cleanScreen = async () => {
      await shot.tool("c64_system", { op: "reset", waitForReady: true, readyTimeoutMs: 15000 });
      await shot.tool("c64_input", { op: "write_text", text: "{CLR}" });
    };
    await ready();

    // The project's logo as a multicolour bitmap. render_petscii_text needs CHR$, which Open ROMs do not implement.
    const logo = path.join(shot.workDir, "logo.png");
    fs.copyFileSync(path.join(shot.repoRoot, "doc/img/logo.png"), logo);
    await noError("before the bitmap");
    await shot.call(1, "c64_graphics", { op: "render_bitmap", imagePath: logo, format: "multicolor", borderColor: 0, backgroundColor: 0 });
    await capture(1, "bitmap");

    const { prg, labels } = await buildGame({ quiet: true, dir: shot.workDir });
    const spriteAddress = labels.spr_ship_a * 64;
    const spriteOffset = 2 + spriteAddress - 0x0801;
    if (!Number.isInteger(spriteAddress) || spriteOffset < 2 || spriteOffset + 63 > prg.length) throw new Error("Pulse Guard build has no ship_a sprite");
    const sprite = [...prg.subarray(spriteOffset, spriteOffset + 63)];
    await cleanScreen();
    await shot.call(2, "c64_graphics", { op: "render_sprite", sprite, index: 0, x: 180, y: 140, color: 14, multicolour: true });
    await noError("sprite");
    await capture(2, "sprite");

    // c64_disk create_image is not supported on VICE, so the image comes from c1541 and only the mount is a tool call.
    const image = path.join(shot.workDir, "tour.d64");
    const game = path.join(shot.workDir, "tour-game.prg");
    const ship = path.join(shot.workDir, "tour-ship.prg");
    fs.writeFileSync(game, prg);
    fs.writeFileSync(ship, Buffer.from([spriteAddress & 0xff, spriteAddress >> 8, ...sprite, 0]));
    tourDisk(image, [{ file: game, name: "pulse guard" }, { file: ship, name: "ship sprite" }]);
    await shot.call(4, "c64_disk", { op: "mount", drive: "drive8", image });
    await ready();
    await cleanScreen();
    await shot.call(4, "c64_input", { op: "write_text", text: "LOAD\"$\",8{RETURN}" });
    await shot.tool("c64_memory", { op: "wait_for_text", pattern: "LOADING[\\s\\S]*READY\\.", isRegex: true, timeoutMs: 15000 });
    await shot.call(4, "c64_input", { op: "write_text", text: "LIST{RETURN}" });
    await shot.tool("c64_memory", { op: "wait_for_text", pattern: "BLOCKS FREE", timeoutMs: 15000 });
    await noError("directory");
    await capture(4, "directory");

    const memory = await shot.call(3, "c64_memory", { op: "read", address: "$0400", length: 256, format: "dump" });
    shot.extra.memoryDump = memory.text;

    const rag = await shot.call(5, "c64_rag", { op: "basic", q: "set the border colour" });
    shot.extra.knowledge = rag.text;
  },
};
