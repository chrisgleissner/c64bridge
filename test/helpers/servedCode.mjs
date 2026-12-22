// Runs the code blocks of the served documents: the text comes from readKnowledgeResource (what resources/read returns),
// the server's own assembler and BASIC tokenizer translate it, and one x64sc runs it. Not a test file.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { readKnowledgeResource } from "../../src/rag/knowledgeIndex.js";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";
import { basicToPrg } from "../../src/tools/translation/basicTokenizer.js";
import { ViceClient } from "../../src/vice/viceClient.js";
import { VICE_DRIVE_ARGS, acquireViceLock, repoRoot, viceCommand } from "./knowledgeVice.mjs";

const SCREEN = "@ABCDEFGHIJKLMNOPQRSTUVWXYZ[£]↑← !\"#$%&'()*+,-./0123456789:;<=>?";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function served(uri) {
  const resource = readKnowledgeResource(uri, repoRoot);
  if (!resource) throw new Error(`${uri} is not a served resource`);
  return resource.text;
}

/** Fenced blocks of a served document: { heading, lang, text }. */
export function servedBlocks(uri) {
  const blocks = [];
  let heading = "", open = null;
  for (const line of served(uri).split("\n")) {
    if (open) {
      if (/^\s*```/.test(line)) { blocks.push(open); open = null; } else open.text += `${line}\n`;
    } else if (/^\s*```/.test(line)) open = { heading, lang: line.trim().slice(3), text: "" };
    else if (/^#{1,6} /.test(line)) heading = line.replace(/^#+ /, "");
  }
  return blocks;
}

/** The one block of `lang` below the heading that starts with `heading`. */
export function servedBlock(uri, heading, lang) {
  const found = servedBlocks(uri).filter((b) => b.heading.startsWith(heading) && b.lang === lang);
  if (found.length !== 1) throw new Error(`${uri}: expected one ${lang} block below "${heading}", found ${found.length}`);
  return found[0].text;
}

/** Creates a D64 with the given PRG payloads: { NAME: bytes including the load address }. */
export function createD64(file, files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "served-d64-"));
  try {
    const args = ["-format", "work,01", "d64", file];
    Object.entries(files).forEach(([name, bytes], i) => {
      const host = path.join(dir, `f${i}`);
      fs.writeFileSync(host, Buffer.from(bytes));
      args.push("-write", host, name.toLowerCase());
    });
    const run = spawnSync("c1541", args, { encoding: "utf8" });
    if (run.status !== 0) throw new Error(`c1541 failed: ${run.stdout}${run.stderr}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
  server.on("error", reject);
});

/**
 * Starts x64sc (true drive 8, optional disk; warp mode, which does not render every frame, unless `warp` is false) and runs `fn(machine)`. The VICE lock is held for the whole run.
 * `ready` tells when the start-up screen is complete (a cartridge does not print READY.).
 * machine.basic(source) and machine.asm(source) reset the C64, start the program as upload_run_basic and upload_run_asm do
 * (RUN, or SYS with the entry address) and return the screen rows once BASIC is READY again.
 */
export async function withMachine(vice, { d64, args = [], warp = true, ready = (rows) => rows.at(-1) === "READY." } = {}, fn) {
  // On a loaded computer x64sc can take more than the client's 10 s to answer its first request.
  process.env.C64BRIDGE_VICE_REQUEST_TIMEOUT_MS ??= "120000";
  const release = await acquireViceLock();
  const port = await freePort();
  const launch = viceCommand(vice, ["-default", ...VICE_DRIVE_ARGS, "-drive8truedrive", ...(d64 ? ["-8", d64] : []), ...args, "-binarymonitor", "-binarymonitoraddress", `127.0.0.1:${port}`, "-sounddev", "dummy", ...(warp ? ["-warp"] : [])], { lock: false });
  const child = spawn(launch.command, launch.args, { stdio: "ignore", detached: true, env: launch.env });
  const client = new ViceClient();
  try {
    let connected = false;
    for (let i = 0; i < 240 && !connected; i++) { try { await client.connect(port); connected = true; } catch { await sleep(500); } }
    if (!connected) throw new Error("could not connect to the VICE binary monitor");
    const machine = {
      client,
      async peek(address, count = 1) { const m = await client.memGet(address, address + count - 1); await client.exitMonitor(); return [...m]; },
      async rows() {
        const m = await client.memGet(0x0400, 0x07e7);
        await client.exitMonitor();
        return Array.from({ length: 25 }, (_, r) => Array.from(m.subarray(r * 40, r * 40 + 40), (b) => SCREEN[b & 0x3f]).join("").trimEnd());
      },
      async until(done, what, timeoutMs = 240_000) {
        const limit = Date.now() + timeoutMs;
        for (;;) {
          const rows = (await machine.rows()).filter(Boolean);
          if (done(rows)) return rows;
          if (Date.now() > limit) throw new Error(`${what}: not reached. Screen:\n${rows.join("\n")}`);
          await sleep(250);
        }
      },
      async reset() {
        await client.memSet(0x0400, Buffer.alloc(1000, 0x20));
        await client.reset(1);
        await client.exitMonitor();
        await machine.until((rows) => /BYTES FREE/.test(rows.join()) && rows.at(-1) === "READY.", "reset");
      },
      async type(text) { await client.keyboardFeed(text); await client.exitMonitor(); },
      /** READY. as the last row, and nothing left in the keyboard queue, in three polls. */
      async settle(what) {
        let last = "", same = 0;
        return machine.until((rows) => { const text = rows.join("\n"); same = text === last && rows.at(-1) === "READY." ? same + 1 : 0; last = text; return same >= 3; }, what);
      },
      async load(prg) {
        const address = prg.readUInt16LE(0);
        await client.memSet(address, prg.subarray(2));
        const end = address + prg.length - 2;
        if (address === 0x0801) await client.memSet(0x2d, Buffer.from([end & 255, end >> 8, end & 255, end >> 8, end & 255, end >> 8]));
        await client.exitMonitor();
      },
      async basic(source, { wait = true } = {}) {
        await machine.reset();
        await machine.load(basicToPrg(source));
        await machine.type("PRINT CHR$(147):RUN\r");
        return wait ? machine.settle("BASIC program") : [];
      },
      async asm(source, { wait = true } = {}) {
        await machine.reset();
        const assembled = assemblyToPrgDetailed(source);
        await machine.load(Buffer.from(assembled.prg));
        await machine.type(`PRINT CHR$(147):SYS${assembled.entryAddress}\r`);
        return wait ? machine.settle("assembly program") : [];
      },
    };
    await machine.until(ready, "power-up");
    return await fn(machine);
  } finally {
    try { await client.quit(); } catch { /* already gone */ }
    try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
    release();
  }
}
