import test from "#test/runner";
import assert from "#test/assert";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LocalMiniHashEmbedding } from "../src/rag/embeddings.ts";
import { loadIndexes } from "../src/rag/indexer.ts";
import { LocalRagRetriever } from "../src/rag/retriever.ts";
import { serializeReference, snippetBudget } from "../src/tools/rag.ts";

// Golden set (KNOWLEDGE-2): realistic C64 game development questions, each with the document
// URI(s) that must appear in the top 3. A query lists several URIs only where more than one
// document answers it. Ranking changes must be general; do not add query-specific rules.
const T = "c64://gamedev/techniques";
const ARCH = "c64://gamedev/architecture";
const TOOL = "c64://gamedev/toolchain";
const VIC = "c64://graphics/vic/spec";
const CIA = "c64://io/cia/spec";
const SID = "c64://sound/sid/spec";
const GOLDEN = [
  // docs scope (no language filter)
  ["docs", "sprite multiplexer", [T]],
  ["docs", "set up a raster interrupt at line 100", [T]],
  ["docs", "stable raster interrupt double IRQ", [T]],
  ["docs", "how many cycles per raster line PAL", [ARCH, VIC, "c64://graphics/sprite-charset/best-practices"]],
  ["docs", "bad line cycle stealing", [VIC, ARCH]],
  ["docs", "smooth horizontal scrolling with $D016", [T]],
  ["docs", "read joystick port 2 fire button", [T, CIA]],
  ["docs", "SID filter cutoff", [SID]],
  ["docs", "disable BASIC and KERNAL ROM", [ARCH, "c64://memory/map", "c64://memory/zero-page-and-workspace"]],
  ["docs", "turbo mode register 48 MHz", ["c64://ultimate/hardware"]],
  ["docs", "CIA timer 1 interrupt", [CIA]],
  ["docs", "VIC bank select dd00", [ARCH, CIA, "c64://io/spec"]],
  ["docs", "REU DMA transfer", ["c64://ultimate/reu"]],
  ["docs", "open top and bottom border", [VIC, "c64://graphics/sprite-charset/best-practices"]],
  ["docs", "KERNAL SETLFS SETNAM LOAD calling convention", ["c64://kernal/rom-routines"]],
  ["docs", "NMI disable restore key", [T, CIA]],
  ["docs", "exomizer decrunch", [T, TOOL]],
  ["docs", "PETSCII screen code conversion", ["c64://graphics/petscii/style-guide", "c64://basic/pitfalls", "c64://graphics/character-set"]],
  ["docs", "custom charset memory d018", ["c64://graphics/sprite-charset/best-practices", VIC]],
  ["docs", "collision detection sprite d01e", [T, VIC]],
  ["docs", "cc65 linker config c64 memory layout", [TOOL]],
  ["docs", "llvm-mos c64", [TOOL]],
  ["docs", "SID play routine IRQ music player", [T]],
  ["docs", "detect PAL or NTSC at start", [T]],
  ["docs", "UCI command interface", ["c64://ultimate/uci"]],
  ["docs", "PSID header load address init play", ["c64://sound/sid/file-format"]],
  ["docs", "badline", [VIC]],
  ["docs", "how long does a badline steal the CPU", [VIC]],
  ["docs", "find which instruction overwrites a variable", ["c64://skills/memory-debug"]],
  ["docs", "my program crashes, how do I find out why", ["c64://skills/memory-debug"]],
  ["docs", "disable run/stop restore", ["c64://memory/zero-page-and-workspace"]],
  ["docs", "make all keys repeat", ["c64://memory/zero-page-and-workspace"]],
  ["docs", "detect SHIFT or CONTROL key pressed", ["c64://memory/zero-page-and-workspace"]],
  ["docs", "turn the cursor on in assembly", ["c64://memory/zero-page-and-workspace"]],
  ["docs", "save a BASIC program as a PRG file on the host", [TOOL, "c64://skills/basic-program"]],
  ["docs", "cartridge variables in ROM do not change, test hook in a cartridge", ["c64://gamedev/test-hook", TOOL]],
  ["docs", "create a relative file with records", ["c64://drive/spec"]],
  ["docs", "Pressure Glass SIDSOURCE acid line resonance accents", ["c64://sound/examples/acid_line"]],
  ["docs", "An Atlas of Wind 24 voice SIDSOURCE orchestra unison strings", ["c64://sound/examples/ultisid_orchestra"]],
  ["docs", "Clockwork Waltz chamber dance trio 3/4", ["c64://sound/examples/chamber_waltz"]],
  // asm scope
  ["asm", "sprite multiplexer", [T]],
  ["asm", "scroll screen left one column", [T]],
  ["asm", "read joystick port 2 fire button", [T, CIA]],
  ["asm", "raster interrupt acknowledge d019", [T]],
  ["asm", "6502 instruction cycle counts", ["c64://assembly/6510-spec"]],
  // basic scope
  ["basic", "read joystick PEEK(56320)", ["c64://basic/spec"]],
  ["basic", "BASIC variable names only first two characters significant", ["c64://basic/pitfalls"]],
  ["basic", "GET", ["c64://basic/pitfalls", "c64://basic/spec"]],
  ["basic", "read a key without waiting GET", ["c64://basic/pitfalls"]],
  ["basic", "PRINT to printer device 4", ["c64://basic/spec", "c64://printer/spec", "c64://printer/commodore/text"]],
];

const model = new LocalMiniHashEmbedding(384);
const retriever = new LocalRagRetriever(model, await loadIndexes({
  // scripts/run-tests sets RAG_EMBEDDINGS_DIR to an empty fixture directory, so the shipped
  // indexes are named explicitly instead of resolved from the environment.
  embeddingsDir: path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data"),
}));

// The answer itself must be in the text that c64_rag returns, not only the document: a hit is cut at snippetBudget().
test("RAGGOLD-002 a hit carries the code that answers the question", async () => {
  const cases = [["asm", "save memory to disk from assembly", /jsr \$ffd8/i], ["asm", "load a file from disk in assembly", /jsr \$ffd5/i]];
  const input = [
    ["asm", "stable raster interrupt", /cmp \$d012/], ["docs", "set up a stable raster interrupt", /cmp \$d012/], ["docs", "write a C program for the joystick and a sprite", /joystick\.h/],
    ["docs", "cartridge bank switching", /sta \$de00/i],
    ["asm", "read the joystick and act only on a new button press", /joy_edge/], ["asm", "debounce the fire button and detect a new press only", /joy_edge/],
  ];
  for (const [scope, query, answer] of cases) {
    const hits = await retriever.retrieve(query, 3, scope);
    const texts = hits.map((hit) => serializeReference(hit, snippetBudget(hits.length), query).snippet);
    assert.ok(texts.some((text) => answer.test(text)), `${query}: ${hits.map((hit) => hit.uri).join(", ")}`);
    assert.ok(hits.some((hit) => hit.uri?.startsWith("c64://drive/spec")), "the hit links the document");
  }
  for (const [scope, query, answer] of input) {
    const hits = await retriever.retrieve(query, 3, scope);
    assert.ok(hits.some((hit) => answer.test(serializeReference(hit, snippetBudget(hits.length), query).snippet)), `${query}: ${hits.map((hit) => hit.uri).join(", ")}`);
  }
});

test("RAGGOLD-001 golden queries return the expected document in the top 3", async () => {
  const failures = [];
  for (const [scope, query, expected] of GOLDEN) {
    const hits = await retriever.retrieve(query, 3, scope === "docs" ? undefined : scope);
    const uris = hits.map((hit) => (hit.uri ?? "").split("#")[0]);
    if (!expected.some((uri) => uris.includes(uri))) {
      failures.push(`[${scope}] ${JSON.stringify(query)} expected ${expected.join(" | ")} got ${uris.join(", ")}`);
    }
  }
  assert.ok(GOLDEN.length >= 25);
  assert.deepEqual(failures, [], `${failures.length} of ${GOLDEN.length} golden queries failed:\n${failures.join("\n")}`);
});

test("RAGGOLD-004 badline is one word: line numbers and line lengths of BASIC do not match it", async () => {
  for (const query of ["badline", "bad-line", "how long does a badline steal the CPU"]) {
    const uris = (await retriever.retrieve(query, 3)).map((hit) => hit.uri ?? "");
    assert.deepEqual(uris.filter((uri) => uri.startsWith("c64://basic/")), [], query);
  }
});

test("RAGGOLD-005 every hit in a document or skill links a resource, and its text names no repository file that is served", async () => {
  for (const [scope, query] of [["docs", "drive error channel"], ["docs", "my program crashes, how do I find out why"], ["docs", "VIC registers $d011 bit"], ["basic", "BASIC memory map"], ["docs", "CIA registers memory map"]]) {
    for (const hit of await retriever.retrieve(query, 5, scope === "docs" ? undefined : scope)) {
      if (!/\.md$/.test(hit.sourcePath ?? "")) continue;
      assert.match(hit.uri ?? "", /^c64:\/\//, `${query}: ${hit.sourcePath}`);
      assert.ok(!/(?<![\w./:-])(?:\.\.\/|data\/)[\w./-]*(?:-map|-spec|rom-routines)\.md/.test(hit.snippet), `${query}: ${hit.uri}`);
    }
  }
});

// Questions of people who write programs, written down before the documents and the ranking were changed (the first six came from
// a review). A question passes when a hit at the default k shows the answer in the returned passage, or links the named document.
// KNOWN_MISSES holds the ones that still fail; do not add query-specific rules to shorten it.
const QUESTIONS = [
  ["docs", "make an autostart cartridge image crt", /cartconv/i],
  ["docs", "build a crt cartridge file from my program", /cartconv/i],
  ["docs", "create d64 disk image with several files", /c1541/i],
  ["docs", "put my programs on a d64 disk image", /c1541/i],
  ["asm", "load a file from disk to memory", /\$ffd5/i],
  ["asm", "save file to disk from machine code", /\$ffd8/i],
  ["docs", "how do I turn my program into a cartridge that boots by itself", /cartconv|CBM80/i],
  ["docs", "burn several prg files onto one floppy image", /c1541/i],
  ["docs", "compile C code for the C64", /oscar64|cc65/i],
  ["asm", "write a high score table to a file on drive 8", /\$ffd8|\$ffc9/i],
  ["asm", "load the next part of a multi-part demo and jump to it", /\$ffd5/i],
  ["basic", "check whether the drive reported an error", /INPUT#\s*\d+/i],
  ["basic", "list the files on the disk without losing my program", /GET#1/i],
  ["basic", "append records to a sequential file", /,S,A|,A"/i],
  ["asm", "open a file and read it byte by byte until the end", /\$ffcf[\s\S]*\$ffb7/i],
  ["asm", "let the user type a line of text", /\$ffcf/i],
  ["asm", "print a number as decimal digits", /\$bdcd/i],
  ["asm", "clear the whole screen with a loop", /sta \$0400/i],
  ["docs", "text adventure command parser verb noun", /parser|verb/i],
  ["docs", "connect to a server over tcp from the c64", /c64:\/\/ultimate\/(networking|uci)/i, "uri"],
  ["docs", "scroll a message across the bottom of the screen in an intro", /scroller|scroll text|message/i],
  ["docs", "which control port does the second joystick use", /\$dc00|56320/i],
  ["docs", "how fast can the REU copy memory", /c64:\/\/ultimate\/reu/i, "uri"],
  ["docs", "delete a file from disk", /S0:/i],
  ["docs", "what does error 63 mean on the disk drive", /63[^\n]*FILE EXISTS/i],
  ["docs", "format a blank disk", /N0:/i],
  ["docs", "play a tune in the background while the program runs", /c64:\/\/(gamedev\/techniques|sound\/sid)/i, "uri"],
  ["docs", "compress my program so it loads faster", /exomizer|zx0|tscrunch|dali/i],
  ["docs", "store settings on the Ultimate USB stick from a C64 program", /c64:\/\/ultimate\/uci/i, "uri"],
  ["asm", "compare two strings", /cmp /i],
  ["asm", "copy 2 kilobytes from one place to another", /lda \([^)]*\),y/i],
  ["basic", "detect a drive that is switched off", /ST\s*<\s*0|-128/i],
  ["docs", "how many blocks fit on a 1541 disk", /664/i],
  ["docs", "random numbers in machine code", /\$d41b|lfsr|random/i],
  ["docs", "wait for a key press", /GETIN|\$ffe4/i],
  ["docs", "move a sprite past x position 255", /\$d010/i],
  ["docs", "test a cartridge image in the emulator", /cartcrt/i],
  ["asm", "print the directory from machine code", /\$ff(cf|c6)|"\$"/i],
  ["docs", "show a hires bitmap picture", /\$d011|bitmap/i],
  ["basic", "read a whole line including commas from a file", /GET#/i],
  ["docs", "distribute a finished game as a disk", /d64/i],
  ["docs", "write a terminal program for a bulletin board", /c64:\/\/ultimate\/(networking|uci)/i, "uri"],
];
const KNOWN_MISSES = [];

test("RAGGOLD-003 questions about files, packaging, text input and other program parts are answered at the default k", async () => {
  const missed = [];
  for (const [scope, query, answer, kind] of QUESTIONS) {
    const hits = await retriever.retrieve(query, 3, scope === "docs" ? undefined : scope);
    const answered = hits.some((hit) => answer.test(kind === "uri" ? hit.uri ?? "" : serializeReference(hit, snippetBudget(hits.length), query).snippet));
    if (!answered) missed.push(query);
  }
  assert.ok(QUESTIONS.length >= 40);
  assert.deepEqual(missed, KNOWN_MISSES);
});

test("RAGGOLD-006 the top hit for setting the border or background colour gives the POKE addresses", async () => {
  for (const [scope, query] of [["docs", "how do I change the border color"], ["basic", "set background color"], ["docs", "change border colour"], ["docs", "set the background colour"]]) {
    const [top] = await retriever.retrieve(query, 3, scope === "docs" ? undefined : scope);
    const text = serializeReference(top, snippetBudget(3), query).snippet;
    assert.match(text, /53281/, `[${scope}] ${query}: ${top.uri}`);
    assert.match(text, /14 light blue/, `[${scope}] ${query}: ${top.uri}`);
  }
});
