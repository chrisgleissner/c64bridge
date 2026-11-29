// Stage `package` (SPEC.md section 12): YouTube text, thumbnail, QA pictures, the traces archive and the manifest.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { redactHex, redactText } from "./redact.mjs";

const REPOSITORY = "https://github.com/chrisgleissner/c64bridge";
/** YouTube wants at least 10 s between chapters. */
const CHAPTER_SECONDS = 10;

const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/** Intro, the six card starts and the end scene, taken from the compiled chapter fields. */
export function chapters(compiled) {
  const scenes = compiled.scenes;
  if (!scenes.some((scene) => scene.chapter !== undefined)) {
    // A timeline without chapter fields gets a chapter at each scene that starts at least 10 s after the last one.
    const found = [];
    for (const scene of scenes) {
      const seconds = scene.start / compiled.fps;
      if (!found.length || seconds - found.at(-1).seconds >= CHAPTER_SECONDS) found.push({ seconds, title: scene.title });
    }
    return found;
  }
  return scenes.filter((scene, index) => index === 0 || scene.card || scene.id === "S11")
    .map((scene) => ({ seconds: scene.start / compiled.fps, title: scene.card ? scene.title : scene.id === "S11" ? "Get started" : "Intro" }));
}

export function youtubeFull({ facts, timeline, captionsFile }) {
  const { claudeCode, codex, copilot } = facts.install;
  return `# YouTube: full video

## Title

Make C64 programs and music with AI

Alternatives: \`Give your AI coding agent a Commodore 64\`

## Description

\`\`\`text
https://chrisgleissner.github.io/c64bridge

Want to make games, demos and songs for the Commodore 64 with AI? c64bridge is a free, open-source add-on
that lets an AI coding agent such as Claude Code or Codex use a C64: it runs your program, reads the screen,
finds bugs and plays music. It works with the free VICE emulator, the C64 Ultimate, the Ultimate 64, and a real
C64 with an Ultimate II+ or II+L cartridge (the cartridge supports a subset of the operations).
(Technically, it is an MCP server: MCP is the standard way to give AI assistants new tools.)

GET STARTED
You need an AI coding agent, Node.js 24 or later, and VICE.
Claude Code:   ${claudeCode.vice}
Codex CLI:     ${codex.vice}
Copilot CLI:   ${copilot.vice}
Cursor, VS Code, Visual Studio, Claude Desktop and real hardware: see the README.

Then ask your agent:
"Use C64 Bridge on VICE. Run a short BASIC program that clears the screen, prints HELLO VICE, and reads the
text screen back to confirm it."

LINKS
Source and docs: ${REPOSITORY}
npm: https://www.npmjs.com/package/c64bridge
Play Pulse Guard, the game in this video (joystick in port 2): ${REPOSITORY}/tree/main/examples/sidwave-showcase
Ideas for music requests: ${REPOSITORY}/blob/main/doc/sidwave-cookbook.md

CHAPTERS
${chapters(timeline).map(({ seconds, title }) => `${clock(seconds)} ${title}`).join("\n")}

ABOUT THIS DEMO
The requests are scripted examples, shortened for reading, and run on the VICE emulator (c64bridge ${facts.version},
VICE ${facts.vice}). Rebuilding a song from a SID file is experimental.

#c64 #commodore64 #ai #mcp
\`\`\`

## Settings

Tags: \`c64bridge, Commodore 64, C64, MCP, Model Context Protocol, MCP server, Claude Code, Codex, GitHub Copilot,
AI coding agent, VICE emulator, Ultimate 64, C64 Ultimate, SID, chiptune, BASIC, 6502 assembly, retro computing,
game development, demoscene\`

Category: Science & Technology. Captions: upload \`${captionsFile}\` (English).
`;
}

export function youtubeShort({ facts }) {
  return `# YouTube: Short

## Title

Make C64 programs and music with AI #shorts

Alternatives: \`Your AI coding agent can use a Commodore 64 #shorts\`

## Description

\`\`\`text
https://chrisgleissner.github.io/c64bridge

c64bridge is a free, open-source add-on (an MCP server) that lets an AI coding agent run, check and debug
your Commodore 64 programs and make music, on the free VICE emulator, the C64 Ultimate, the Ultimate 64, or a
real C64 with an Ultimate II+ or II+L cartridge (the cartridge supports a subset of the operations).

Add it to Claude Code (needs Node.js 24+ and VICE):
${facts.install.claudeCode.vice}

Docs and the full video: ${REPOSITORY}

Scripted example requests, run on the VICE emulator.

#c64 #commodore64 #ai #mcp #retrocomputing
\`\`\`

Related video: set the full video as the Short's related video when uploading (manual step).
`;
}

function ffmpeg(args) {
  const result = spawnSync("ffmpeg", ["-v", "error", "-nostdin", "-y", ...args], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`ffmpeg ${args.join(" ")} failed:\n${result.stderr?.slice(-2000)}`);
}

/** One picture of the stills of a cut, six to a row, at most 1600 pixels wide. */
export function contactSheet(stills, out, { cut }) {
  const width = cut === "full" ? 262 : 258;
  const rows = Math.ceil(stills.length / 6);
  const inputs = stills.flatMap((file) => ["-i", file]);
  const scaled = stills.map((_, i) => `[${i}:v]scale=${width}:-2,setsar=1[s${i}]`);
  const joined = `${stills.map((_, i) => `[s${i}]`).join("")}concat=n=${stills.length}:v=1:a=0,tile=6x${rows}:padding=4:color=0x808080[sheet]`;
  ffmpeg([...inputs, "-filter_complex", [...scaled, joined].join(";"), "-map", "[sheet]", "-frames:v", "1", out]);
  return out;
}

/** The thumbnail as a JPEG of at most `limit` bytes (the repository poster). */
export function posterJpeg(png, out, limit = 150 * 1024) {
  for (let quality = 2; quality <= 31; quality += 1) {
    ffmpeg(["-i", png, "-q:v", String(quality), "-pix_fmt", "yuvj420p", out]);
    if (fs.statSync(out).size <= limit) return out;
  }
  throw new Error(`${out} is larger than ${limit} bytes at the lowest quality`);
}

function redactStrings(value, paths) {
  if (typeof value === "string") return redactText(value, paths);
  if (Array.isArray(value)) return value.map((item) => redactStrings(item, paths));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, redactStrings(item, paths)]));
  return value;
}

/** A trace line with host paths replaced (SPEC.md section 10) in every string and in the monitor bytes, also elided ones. */
export function redactRecord({ hex, ...record }, paths) {
  const copy = redactStrings(record, paths);
  if (typeof hex === "string") copy.hex = redactHex(hex, paths);
  else if (hex) copy.hex = { elided: { ...hex.elided, head: redactHex(hex.elided.head, paths) } };
  return copy;
}

/** Writes the redacted traces of all shots to `<directory>/<shot>.trace.jsonl` and archives them. */
export function tracesArchive(shots, { directory, archive, paths }) {
  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });
  const names = Object.keys(shots).sort();
  const sources = names.map((name) => {
    const lines = fs.readFileSync(path.join(shots[name], "trace.jsonl"), "utf8").split("\n").filter(Boolean);
    const text = lines.map((line) => `${JSON.stringify(redactRecord(JSON.parse(line), paths))}\n`).join("");
    fs.writeFileSync(path.join(directory, `${name}.trace.jsonl`), text);
    return { name: `${path.basename(archive)}: ${name}.trace.jsonl`, text };
  });
  const result = spawnSync("tar", ["--sort=name", "--owner=0", "--group=0", "--numeric-owner", "-czf", archive, "-C", directory, ...names.map((name) => `${name}.trace.jsonl`)], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`tar failed: ${result.stderr}`);
  return sources;
}
