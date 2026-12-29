// Pulse Guard (examples/pulse-guard/README.md, GDEV-694) on an Ultimate 64: the title screen is shown, the title song
// plays, and joystick fire injected over REST (machine:input, port 2) starts a game. All checks read C64 memory over REST.
//   title screen: the header text is in screen RAM and the game's frame counter advances (main loop and raster interrupt run);
//   title song:   the SIDSource player's working RAM (sidsource_ram) changes from one read to the next while the song plays;
//   game start:   after a fire press the game state changes from title (0) to play (1) with wave 1 and a shield.
// The game is built from the repository sources (examples/pulse-guard/build.mjs) into the case's work directory.
import { buildGame } from "../../../../examples/pulse-guard/build.mjs";

const json = (o) => ({ body: JSON.stringify(o), headers: { "Content-Type": "application/json" } });
const STATE_TITLE = 0, STATE_PLAY = 1;

/** Screen codes of `text` as the game's `!scr` writes them (lower case letters 1-26, digits and punctuation as ASCII). */
export function screenCodes(text) {
  return [...text].map((c) => (c >= "a" && c <= "z" ? c.charCodeAt(0) - 96 : c.charCodeAt(0)));
}

/** Number of reads (of `reads`) that differ from the read before them. */
export function changedReads(reads) {
  let n = 0;
  for (let i = 1; i < reads.length; i++) if (!reads[i].equals(reads[i - 1])) n++;
  return n;
}

export default {
  assertions: ["A:GDEV-694"],
  targets: ["u64"],
  description: "Pulse Guard: title screen, title song (player RAM advances) and game start by injected joystick fire, by memory reads",
  timeoutMs: 120000,
  async run(ctx) {
    const game = await buildGame({ dir: ctx.workDir, name: "pulse_guard_case" });
    const L = game.labels;
    const varsLen = L.vars_end - L.vars;
    const v = (bytes, name, i = 0) => bytes[L[name] - L.vars + i];
    await ctx.configSet("U64 Specific Settings", "Joystick Swapper", "Normal");
    await ctx.runPrg(game.prg);
    await ctx.waitByte(L.state, (b) => b === STATE_TITLE, { firstDelayMs: 1500, timeoutMs: 15000 });
    await ctx.sleep(1500);

    // Title screen: header text in screen RAM (row 0, column 6), and frames advancing at the PAL rate.
    const head = "c64bridge  +  sidsource showcase";
    const screen = await ctx.readmem(0x0400 + 6, head.length);
    const t0 = Date.now();
    const a = await ctx.readmem(L.vars, varsLen);
    await ctx.sleep(1000);
    const b = await ctx.readmem(L.vars, varsLen);
    const elapsed = (Date.now() - t0) / 1000;
    const framesPassed = (v(b, "frame") - v(a, "frame")) & 255;
    const expectedFrames = elapsed * 50.125;
    ctx.observe("title", { state: v(b, "state"), screen: Buffer.from(screen).toString("hex"), framesPassed, elapsed, expectedFrames });
    ctx.expect("title", "title state, header text on screen, about 50 frames per second");
    // 50.125 frames/s on PAL; the read interval measured on the host has a few tens of ms of jitter, so +-20 % of the expected count.
    ctx.check("title screen shown: state title, header text in screen RAM, frames advance at the PAL rate",
      v(b, "state") === STATE_TITLE && Buffer.from(screen).equals(Buffer.from(screenCodes(head))) && Math.abs(framesPassed - expectedFrames) <= 0.2 * expectedFrames,
      JSON.stringify({ state: v(b, "state"), screen: Buffer.from(screen).toString("hex"), framesPassed, expectedFrames }), "GDEV-694");

    // Title song: the player's working RAM changes between reads 250 ms apart while the song plays.
    const reads = [];
    for (let i = 0; i < 12; i++) {
      reads.push(await ctx.readmem(L.sidsource_ram, L.sidsource_ram_end - L.sidsource_ram));
      await ctx.sleep(250);
    }
    const changed = changedReads(reads);
    ctx.observe("song", { reads: reads.length, changed, ramBytes: reads[0].length });
    // At 50 player calls per second a 250 ms interval holds 12 calls; each call moves the player's tick state, so every read must differ.
    ctx.check("title song plays: the player RAM advances between reads", changed === reads.length - 1, `${changed} of ${reads.length - 1} reads differ`, "GDEV-694");

    // Game start: fire press and release over REST. The game starts on a newly pressed fire bit.
    const input = (kind) => ctx.rest("POST", "/v1/machine:input", json({ events: [{ kind: "joystick", port: 2, inputs: ["fire"], transition: kind }] }));
    let started = null;
    try {
      const press = await input("press");
      await ctx.sleep(300);
      await input("release");
      await ctx.sleep(1500);
      const after = await ctx.readmem(L.vars, varsLen);
      started = { pressStatus: press.status, state: v(after, "state"), wave: v(after, "wave"), shield: v(after, "shield") };
    } finally {
      await input("release").catch(() => {});
    }
    ctx.observe("start", started);
    ctx.expect("start", "after injected fire the state is play with wave 1");
    ctx.check("injected fire starts a game: state play, wave 1, shield above 0", started.state === STATE_PLAY && started.wave === 1 && started.shield > 0, JSON.stringify(started), "GDEV-694");
  },
};
