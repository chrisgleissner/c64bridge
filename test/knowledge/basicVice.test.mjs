// Documented BASIC behaviour observed in VICE 3.10 (x64sc, KERNAL 901227-03, BASIC 901226-01): limits, error messages,
// memory layout of programs, variables and arrays, and the examples of data/basic/basic-spec.md and basic-pitfalls.md.
// One emulator serves all tests of this file. Gating (x64sc, ROM images, a display or xvfb-run, KNOWLEDGE_VICE) and the lock
// are in test/helpers/knowledgeVice.mjs. Local run: node scripts/run-tests.mjs test/knowledge/basicVice.test.mjs
import { spawn } from "node:child_process";
import net from "node:net";
import test from "#test/runner";
import assert from "#test/assert";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { VICE_DRIVE_ARGS, acquireViceLock, gateVice, viceCommand } from "../helpers/knowledgeVice.mjs";
import { ViceClient } from "../../src/vice/viceClient.js";

const SCREEN = "@ABCDEFGHIJKLMNOPQRSTUVWXYZ[£]↑← !\"#$%&'()*+,-./0123456789:;<=>?";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const debug = process.env.KNOWLEDGE_VICE_DEBUG ? (...a) => console.error("[vice]", ...a) : () => {};
/** Rejects when a monitor command does not answer in time instead of leaving the test pending. */
const within = (promise, label, ms = 30_000) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`VICE command timed out: ${label}`)), ms).unref())]);
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
  server.on("error", reject);
});

let sessionPromise;
let releaseLock;
/** Starts the emulator on first use (holding the VICE lock until stop()); every later test shares it. */
function session(vice) {
  sessionPromise ??= (async () => {
    releaseLock = await acquireViceLock();
    const port = await freePort();
    const args = ["-default", ...VICE_DRIVE_ARGS, "-binarymonitor", "-binarymonitoraddress", `127.0.0.1:${port}`, "-sounddev", "dummy", "-warp"];
    const launch = viceCommand(vice, args, { lock: false });
    const child = spawn(launch.command, launch.args, { stdio: "ignore", detached: true, env: launch.env });
    const client = new ViceClient();
    let connected = false;
    for (let i = 0; i < 60 && !connected; i++) {
      try { await client.connect(port); connected = true; } catch { await sleep(500); }
    }
    assert.ok(connected, "could not connect to the VICE binary monitor");
    const s = {
      client, child,
      async resume() { await within(client.exitMonitor(), "resume"); },
      async rows() {
        const m = await within(client.memGet(0x0400, 0x0400 + 999), "read screen");
        const out = [];
        for (let r = 0; r < 25; r++) out.push(Array.from(m.subarray(r * 40, r * 40 + 40), (b) => SCREEN[b & 0x3f]).join("").trimEnd());
        return out;
      },
      async peek(a, n = 1) { debug("peek", a.toString(16), n); const m = await within(client.memGet(a, a + n - 1), `peek $${a.toString(16)}`); return [...m]; },
      /** Waits until the screen is stable. Unless a program line was entered (which prints nothing), the last row must be READY., so a program that is silent for a while is not taken as finished. */
      async idle(timeoutMs = 60_000, { lineEntry = false } = {}) {
        const t0 = Date.now();
        let last = "";
        for (let stable = 0; Date.now() - t0 < timeoutMs;) {
          await sleep(200);
          const [queue] = await s.peek(0xc6);
          const rows = await s.rows();
          const body = rows.filter(Boolean);
          const text = rows.join("\n");
          await s.resume();
          if (queue === 0 && (lineEntry || body.at(-1) === "READY.") && body.length > 0 && text === last) { if (++stable >= 3) return rows; } else stable = 0;
          last = text;
        }
        throw new Error("the VICE screen did not settle");
      },
      async type(text) { debug("type", JSON.stringify(text)); await within(client.keyboardFeed(text), "keyboard feed"); await s.resume(); return s.idle(60_000, { lineEntry: /^\d+(\s|$)/.test(text) && text.split("\r").filter(Boolean).length === 1 }); },
      async typeBytes(bytes) { await client.keyboardFeedBytes(bytes); await s.resume(); return s.idle(60_000, { lineEntry: bytes[0] >= 0x30 && bytes[0] <= 0x39 }); },
      /** Clears the screen, runs one direct-mode line and returns the non-empty rows after the clear. */
      async run(line) { await s.type("PRINT CHR$(147)\r"); const rows = await s.type(`${line}\r`); return rows.filter(Boolean); },
      async program(lines, run = "RUN") {
        await s.type("NEW\r");
        for (const l of lines) await s.type(`${l}\r`);
        await s.type("PRINT CHR$(147)\r");
        return (await s.type(`${run}\r`)).filter(Boolean);
      },
      async stop() { try { await client.quit(); } catch { /* already gone */ } try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ } releaseLock?.(); },
    };
    // wait for the power-up banner
    for (let i = 0; i < 100; i++) { await s.resume(); await sleep(150); const r = await s.rows(); if (r.includes("READY.")) { s.banner = r; await s.resume(); break; } }
    assert.ok(s.banner, "no READY. after power-up");
    return s;
  })();
  return sessionPromise;
}
/** Wraps a test body: skips (or fails under KNOWLEDGE_VICE=1) when VICE cannot run, otherwise passes the shared emulator session. */
const vice = (fn) => async (t) => {
  const available = gateVice(t, { display: true });
  if (!available) return;
  return fn(await session(available));
};
const joined = (rows) => rows.join("\n");

knowledgeTest(["BAS-019", "BAS-040", "BAS-001"], "power-up banner shows 38911 bytes free; FRE(0) is negative above 32767; TXTTAB is $0801 and MEMSIZ is $A000 (VICE 3.10)", vice(async (s) => {
  assert.match(s.banner.join("\n"), /38911 BASIC BYTES FREE/);
  await s.type("NEW\r"); // no program or variables left by an earlier test: FRE(0) below is the empty-program value
  assert.equal(0xa000 - 0x0801, 38911, "free bytes = MEMSIZ - TXTTAB");
  const out = joined(await s.run("PRINT FRE(0)"));
  const value = Number(/^\s*(-\d+)\s*$/m.exec(out)?.[1]);
  assert.ok(value < 0 && value + 65536 === 38909, `FRE(0) printed ${out}; power-up value is 38911 minus the 2-byte empty-program end marker`);
  const zp = await s.peek(0x2b, 14);
  await s.resume();
  assert.deepEqual([zp[0] | (zp[1] << 8), zp[0x37 - 0x2b] | (zp[0x38 - 0x2b] << 8)], [0x0801, 0xa000], "TXTTAB, MEMSIZ");
  // growth directions: a variable raises STREND above the program, a string lowers FRETOP below MEMSIZ
  const ptrs = async () => { const p = await s.peek(0x2b, 14); await s.resume(); const w = (o) => p[o] | (p[o + 1] << 8); return { vartab: w(2), strend: w(6), fretop: w(8), memsiz: w(12) }; };
  await s.type("NEW\r");
  const before = await ptrs();
  await s.type("A=1:B$=\"STRING\"\r");
  const after = await ptrs();
  assert.ok(after.strend > before.strend, "a numeric variable moves STREND up");
  assert.ok(after.fretop < before.fretop && after.fretop === 0xa000 - 6, "a 6-character string moves FRETOP down from MEMSIZ");
  assert.equal(after.memsiz, 0xa000);
}));

knowledgeTest(["BAS-002", "BAS-003", "BAS-005", "BAS-001"], "program layout at $0801, line numbers up to 63999, a bare line number deletes the line (VICE 3.10)", vice(async (s) => {
  await s.type("NEW\r");
  await s.type("10 PRINT 1\r");
  const mem = await s.peek(0x0801, 10); await s.resume();
  assert.deepEqual(mem, [0x09, 0x08, 0x0a, 0x00, 0x99, 0x20, 0x31, 0x00, 0x00, 0x00], "link $0809, line 10, PRINT token, text, end of line, end of program");
  const zp = await s.peek(0x2b, 8); await s.resume();
  assert.deepEqual([zp[2] | (zp[3] << 8), zp[4] | (zp[5] << 8), zp[6] | (zp[7] << 8)], [0x080b, 0x080b, 0x080b], "VARTAB, ARYTAB, STREND follow the program");
  await s.type("63999 REM\r");
  assert.match(joined(await s.run("LIST")), /63999 REM/);
  assert.match(joined(await s.run("64000 REM")), /\?SYNTAX\s+ERROR/);
  await s.type("NEW\r");
  await s.type("10 PRINT 1\r"); await s.type("20 \r"); await s.type("30 :\r"); await s.type("40 ?2\r");
  const list = joined(await s.run("LIST"));
  assert.match(list, /10 PRINT 1/); assert.match(list, /30 :/); assert.match(list, /40 PRINT2/);
  assert.doesNotMatch(list, /^20/m, "line 20 was not stored");
  // a bare line number deletes an existing line
  await s.type("20 PRINT 2\r");
  assert.match(joined(await s.run("LIST")), /^20 PRINT 2/m, "line 20 exists before it is deleted");
  await s.type("20\r");
  assert.doesNotMatch(joined(await s.run("LIST")), /^20 /m, "a bare line number deletes line 20");
}));

knowledgeTest(["BAS-004", "BAS-018"], "keyboard abbreviations ? , pO and goS are tokenized to PRINT $99, POKE $97 and GOSUB $8D (VICE 3.10)", vice(async (s) => {
  await s.type("NEW\r");
  await s.typeBytes([...Buffer.from("10 ?1\r")]);
  await s.typeBytes([0x32, 0x30, 0x20, 0x50, 0xcf, 0x31, 0x2c, 0x31, 0x0d]); // 20 p + SHIFT-O 1,1
  await s.typeBytes([0x33, 0x30, 0x20, 0x47, 0x4f, 0xd3, 0x20, 0x31, 0x30, 0x0d]); // 30 g o + SHIFT-S 10
  const mem = await s.peek(0x0801, 40); await s.resume();
  const tokens = [];
  for (let p = 0x0801, off = 0; ; ) { const link = mem[off] | (mem[off + 1] << 8); if (!link) break; tokens.push(mem[off + 4]); off = link - 0x0801; p = link; }
  assert.deepEqual(tokens, [0x99, 0x97, 0x8d]);
  const k = (await import("node:fs")).readFileSync(new URL("../fixtures/knowledge/rom-facts.json", import.meta.url), "utf8");
  const names = Object.fromEntries(JSON.parse(k).basic.keywords.map((e) => [parseInt(e.token.slice(1), 16), e.name]));
  assert.deepEqual(tokens.map((t) => names[t]), ["PRINT", "POKE", "GOSUB"]);
}));

knowledgeTest(["BAS-006", "BAS-010", "BAS-011", "BAS-069", "BAS-070"], "variable table entries are 7 bytes (name and type in the high bits), two characters are significant, keywords in names fail (VICE 3.10)", vice(async (s) => {
  await s.type("NEW\r");
  await s.type("CLR\r");
  await s.type("A%=5:B=1:C$=\"X\"\r");
  const zp = await s.peek(0x2d, 4); await s.resume();
  const vartab = zp[0] | (zp[1] << 8), arytab = zp[2] | (zp[3] << 8);
  assert.equal(arytab - vartab, 21, "three variables of 7 bytes");
  const v = await s.peek(vartab, 21); await s.resume();
  assert.deepEqual(v.slice(0, 7), [0xc1, 0x80, 0x00, 0x05, 0, 0, 0], "A%: both name bytes have bit 7; integer high byte first");
  assert.deepEqual(v.slice(7, 14), [0x42, 0x00, 0x81, 0, 0, 0, 0], "B: real, name byte 2 is 0 for a one-letter name, 1.0 is exponent $81");
  assert.deepEqual([v[14], v[15], v[16]], [0x43, 0x80, 0x01], "C$: only the second name byte has bit 7; length 1");
  assert.match(joined(await s.run("A$=\"1\":AA$=\"2\":AAA$=\"3\":PRINT A$,AA$,AAA$")), /^1\s+3\s+3$/m);
  assert.match(joined(await s.run("SPEED=10:SPECIAL=20:PRINT SPEED")), /^\s20$/m);
  assert.match(joined(await s.run("TOTAL=1")), /\?SYNTAX\s+ERROR/);
  assert.match(joined(await s.run("SCORE=1")), /\?SYNTAX\s+ERROR/);
  // keywords inside names are tokenized wherever they occur: these do not give a syntax error
  await s.type("NEW\r");
  assert.match(joined(await s.run("LETTER=1:PRINT TER")), /^\s1$/m, "LETTER=1 is LET TER=1");
  assert.doesNotMatch(joined(await s.run("REMAINING=5")), /\?/, "REMAINING=5 is a comment");
  // END and NEW do nothing when text follows, so the rest is a syntax error; RUN with text clears variables and jumps to line 0
  assert.match(joined(await s.run("PRINT 7:ENDING=1:PRINT 8")), /\?SYNTAX\s+ERROR/, "ENDING=1 is END then garbage");
  assert.match(joined(await s.run("NEWS=1")), /\?SYNTAX\s+ERROR/, "NEWS=1 is NEW then garbage");
  assert.match(joined(await s.run("X=5:RUNNER=1")), /\?UNDEF'D STATEMENT\s+ERROR/, "RUNNER=1 is RUN then a GOTO to line 0");
  assert.match(joined(await s.run("PRINT X")), /^\s0$/m, "RUN cleared X");
  assert.match(joined(await s.run("AEND=1")), /\?SYNTAX\s+ERROR/, "a keyword in mid-name is not a statement");
  // BAS-011: the variable lookup compares two characters, and PTRGET handles the names ST, TI and TI$ before it creates a variable
  assert.match(joined(await s.run("TIMER=5")), /\?SYNTAX\s+ERROR/, "a numeric name starting with TI is a syntax error");
  assert.match(joined(await s.run("TIME=5")), /\?SYNTAX\s+ERROR/, "TIME starts with TI");
  assert.match(joined(await s.run("PRINT TIMER>=0")), /^-1$/m, "reading a name starting with TI returns the jiffy clock TI, not an error");
  assert.match(joined(await s.run("STATE=3")), /\?SYNTAX\s+ERROR/, "assigning to a name starting with ST is a syntax error");
  assert.match(joined(await s.run("PRINT STATE;START+ST")), /^\s0\s+0$/m, "reading such a name returns the ST status byte (0)");
  // BAS-011: integer and ST-prefixed string names are ordinary variables, TI-prefixed string names alias TI$, other statement keywords run on the rest
  assert.match(joined(await s.run("STATE%=3:PRINT STATE%")), /^\s3$/m, "integer names starting with ST are ordinary variables");
  assert.match(joined(await s.run("TIME%=4:PRINT TIME%")), /^\s4$/m, "integer names starting with TI are ordinary variables");
  assert.match(joined(await s.run("STATE$=\"A\":PRINT STATE$")), /^A$/m, "string names starting with ST are ordinary variables");
  assert.match(joined(await s.run("TIMER$=\"120000\":PRINT LEFT$(TI$,4)")), /^1200$/m, "TIMER$ assigns TI$: the 6-character string sets the jiffy clock");
  assert.match(joined(await s.run("TIMER$=\"1\"")), /\?ILLEGAL QUANTITY\s+ERROR/, "any other length is an illegal quantity");
  assert.match(joined(await s.run("PRINTER=1")), /^\s0$/m, "PRINTER=1 is PRINT ER=1 and prints 0, without an error");
  assert.match(joined(await s.run("PRINT 5:STOPWATCH=1:PRINT 6")), /\?SYNTAX\s+ERROR/, "STOPWATCH=1 is STOP then text: STOP returns when text follows, as END does");
  // BAS-069/070
  assert.match(joined(await s.run("PRINT INT(-3.7);INT(3.7)")), /-4\s+3/, "INT floors");
  assert.match(joined(await s.run("GO SUB 10")), /\?SYNTAX\s+ERROR/, "GO is accepted only before TO");
  assert.match(joined(await s.run("GO TO 10")), /\?UNDEF'D STATEMENT\s+ERROR/, "GO TO is GOTO");
  // BAS-006: a new scalar created after an array exists moves ARYTAB up by 7 bytes
  await s.type("CLR\r");
  await s.type("DIM Q(3)\r");
  const arytabNow = async () => { const z = await s.peek(0x2f, 2); await s.resume(); return z[0] | (z[1] << 8); };
  const a0 = await arytabNow();
  await s.type("ZZ=1\r");
  assert.equal((await arytabNow()) - a0, 7, "a new scalar moves the arrays up by 7 bytes");
}));

knowledgeTest(["BAS-007", "BAS-008", "BAS-009", "BAS-016", "BAS-021", "BAS-029"], "numeric limits, string limit, error messages, truth values and logical operators (VICE 3.10)", vice(async (s) => {
  assert.match(joined(await s.run("PRINT 1.70141183E+38")), /1\.70141183E\+38/);
  assert.match(joined(await s.run("PRINT 1.70141183E+38*2")), /\?OVERFLOW\s+ERROR/);
  assert.match(joined(await s.run("PRINT 2.93873588E-39")), /2\.93873588E-39/);
  assert.match(joined(await s.run("PRINT 1E-39")), /^\s0$/m, "below the smallest magnitude the value becomes 0 without an error");
  assert.match(joined(await s.run("PRINT 12345678901234567890")), /1\.23456789E\+19/, "PRINT shows 9 digits");
  assert.match(joined(await s.run("A%=32768")), /\?ILLEGAL QUANTITY\s+ERROR/);
  assert.match(joined(await s.run("A%=-32768:PRINT A%")), /^-32768$/m);
  const longest = joined(await s.run("A$=\"X\":FOR I=1 TO 7:A$=A$+A$:NEXT:A$=A$+LEFT$(A$,127):PRINT LEN(A$):A$=A$+\"X\""));
  assert.match(longest, /^ ?255$/m);
  assert.match(longest, /\?STRING TOO LONG\s+ERROR/);
  assert.match(joined(await s.run("PRINT 1/0")), /\?DIVISION BY ZERO\s+ERROR/);
  assert.match(joined(await s.run("PRINT 1=1;2=1")), /-1\s+0/);
  assert.match(joined(await s.run("PRINT NOT 5;12 AND 10;12 OR 3")), /-6\s+8\s+15/);
  assert.match(joined(await s.run("PRINT 40000 AND 1")), /\?ILLEGAL QUANTITY\s+ERROR/, "operands convert to signed 16 bit: 40000 is out of range");
  assert.match(joined(await s.run("PRINT NOT 32768")), /\?ILLEGAL QUANTITY\s+ERROR/, "32768 is out of the signed 16-bit range");
  assert.match(joined(await s.run("PRINT -32768 AND 255")), /^\s0$/m, "-32768 is accepted");
  assert.match(joined(await s.run("PRINT -2^2;2^3^2")), /-4\s+64/, "unary minus binds weaker than ^; ^ is left associative");
}));

knowledgeTest(["BAS-012", "BAS-013"], "arrays: default size 11, REDIM, BAD SUBSCRIPT, ILLEGAL QUANTITY, memory layout with the leftmost index varying fastest (VICE 3.10)", vice(async (s) => {
  await s.run("CLR"); // the shared session keeps variables of earlier tests (Q(3) is dimensioned above)
  assert.match(joined(await s.run("DIM Q(7):Q(8)=1")), /\?BAD SUBSCRIPT\s+ERROR/);
  assert.match(joined(await s.run("Q(-1)=1")), /\?ILLEGAL QUANTITY\s+ERROR/);
  assert.match(joined(await s.run("R(32768)=1")), /\?ILLEGAL QUANTITY\s+ERROR/);
  assert.match(joined(await s.run("R(10)=1:PRINT R(10)")), /^\s1$/m, "an undeclared array has indices 0 to 10");
  assert.match(joined(await s.run("R(11)=1")), /\?BAD SUBSCRIPT\s+ERROR/);
  assert.match(joined(await s.run("DIM R(5)")), /\?REDIM'D ARRAY\s+ERROR/);
  await s.program(["10 DIM A%(1,2):FOR I=0 TO 1:FOR J=0 TO 2:A%(I,J)=I*10+J:NEXT:NEXT"]);
  const zp = await s.peek(0x2f, 2); await s.resume();
  const a = zp[0] | (zp[1] << 8);
  const mem = await s.peek(a, 21); await s.resume();
  assert.deepEqual(mem, [0xc1, 0x80, 0x15, 0x00, 0x02, 0x00, 0x03, 0x00, 0x02, 0, 0, 0, 10, 0, 1, 0, 11, 0, 2, 0, 12],
    "name, size 21, 2 dimensions stored last first (3 then 2 elements), then A%(0,0) A%(1,0) A%(0,1) A%(1,1) A%(0,2) A%(1,2) as high/low bytes");
}));

knowledgeTest(["BAS-015"], "30 nested parentheses evaluate (the limit is not 10) (VICE 3.10)", vice(async (s) => {
  const n = 30;
  assert.match(joined(await s.run(`PRINT ${"(".repeat(n)}1${")".repeat(n)}`)), /^\s1$/m);
}));

knowledgeTest(["BAS-041"], "GOSUB without RETURN stops with OUT OF MEMORY; N reaches 24 for 10 N=N+1:GOSUB 10, so 23 nested calls complete (VICE 3.10)", vice(async (s) => {
  const out = joined(await s.program(["10 N=N+1:GOSUB 10"]));
  assert.match(out, /\?OUT OF MEMORY\s+ERROR IN 10/);
  assert.match(joined(await s.run("PRINT N")), /^\s24$/m);
  await s.type("CLR\r");
}));

knowledgeTest(["BAS-030", "BAS-031", "BAS-032", "BAS-034", "BAS-037", "BAS-038", "BAS-046", "BAS-044", "BAS-045"], "examples of basic-pitfalls.md produce the documented results (VICE 3.10)", vice(async (s) => {
  // unclosed quote: prints, but swallows the rest of the line
  assert.match(joined(await s.run("PRINT \"HELLO")), /^HELLO$/m);
  assert.match(joined(await s.program(["10 PRINT \"HELLO:PRINT 2"])), /^HELLO:PRINT 2$/m);
  assert.match(joined(await s.run("PRINT CHR$(34)")), /^"$/m);
  // 94 A's behind "10 REM " do not fit one 80-character logical line: the rest is a separate line and gives an error
  await s.type("NEW\r");
  const long = joined(await s.type(`10 REM ${"A".repeat(94)}\r`));
  assert.match(long, /\?SYNTAX\s+ERROR/);
  assert.match(joined(await s.run("LIST")), /^READY\.$/m);
  assert.doesNotMatch(joined(await s.run("LIST")), /10 REM/);
  // DATA keeps keywords as text
  assert.match(joined(await s.program(["10 DATA PRINT,GOTO,END", "20 READ A$,B$,C$", "30 PRINT A$;B$;C$"])), /^PRINTGOTOEND$/m);
  // string variables side by side
  assert.match(joined(await s.run("A$=\"HELLO\":B$=\"WORLD\":D$=A$B$")), /\?SYNTAX\s+ERROR/);
  // rounding
  assert.match(joined(await s.run("CLR:FOR I=1 TO 10:A=A+0.1:NEXT:PRINT A=1;A")), /^ ?0\s+1$/m);
  assert.match(joined(await s.run("PRINT 0.1+0.1+0.1=0.3")), /^-1$/m, "this sum compares true");
  // RESTORE always returns to the first DATA item
  assert.match(joined(await s.program(["10 DATA 1,2,3", "20 DATA 4,5,6", "30 READ A:READ B:READ C", "40 RESTORE", "50 FOR I=1 TO 3:READ X:NEXT I", "60 READ D:READ E:READ F", "70 PRINT D;E;F"])), /^ 4  5  6$/m);
  // screen code 1 is shown as A; colour RAM after a clear holds the current text colour, not the background colour
  await s.run("PRINT \"A\"");
  await s.type("POKE 53281,5:POKE 646,2:PRINT CHR$(147)\r");
  const color = (await s.peek(0xd800, 4)).map((b) => b & 0x0f); // colour RAM is 4 bits wide; the upper nibble is open bus
  const screen = await s.peek(0x0400, 1);
  await s.resume();
  assert.deepEqual(color, [2, 2, 2, 2], "colour RAM after PRINT CHR$(147) with text colour 2 and background 5");
  assert.equal(screen[0], 0x20);
  await s.type("POKE 646,14:POKE 53281,6:PRINT CHR$(147):POKE 1024,1\r");
  assert.equal((await s.peek(0x0400))[0], 1);
  await s.resume();
  assert.equal((await s.rows())[0][0], "A", "POKE 1024,1 shows A");
  await s.resume();
}));

knowledgeTest(["BAS-066"], "wave.bas: cursor on row 1 after PRINT CHR$(147), stars on rows 1-23, cursor on row 24 and no scroll (VICE 3.10)", vice(async (s) => {
  // wave.bas lines 20-60 with probes that copy the screen and the cursor row to $C000 before READY. can scroll it.
  await s.type("NEW\r");
  const src = (await import("node:fs")).readFileSync(new URL("../../data/basic/examples/video/wave.bas", import.meta.url), "utf8").split("\n");
  const body = src.filter((l) => /^(20|30|40|50|60) /.test(l));
  assert.equal(body.length, 5, "lines 20-60 of wave.bas");
  await s.type(`${body[0]}\r`);
  await s.type("25 POKE 49152,PEEK(214)\r"); // row after PRINT CHR$(147)
  for (const l of body.slice(1)) await s.type(`${l}\r`);
  await s.type("65 POKE 49153,PEEK(214):FOR I=0 TO 999:POKE 49154+I,PEEK(1024+I):NEXT\r"); // row after the last star row, then the screen
  await s.type("66 POKE 50160,7\r"); // done flag (a BASIC line is at most 80 characters)
  await s.type("RUN\r");
  let mem;
  for (let i = 0; i < 100; i++) { // the copy loop may still be running when the screen has settled
    mem = await s.peek(0xc000, 1002); const [done] = await s.peek(50160); await s.resume();
    if (done === 7) break;
    await sleep(300);
  }
  const m = mem;
  const scr = mem.slice(2);
  assert.equal(m[0], 1, "cursor row after PRINT CHR$(147) is 1");
  assert.equal(m[1], 24, "cursor row after 23 star rows is 24");
  assert.equal(scr[40 + 20], 0x2a, "X=0: the star is on row 1, column 20");
  assert.equal(scr[23 * 40 + 12], 0x2a, "X=22: the star is on row 23, column 12");
  assert.ok(scr.slice(24 * 40, 25 * 40).every((b) => b === 0x20), "row 24 is empty: nothing scrolled");
  await s.type("NEW\r");
}));

// Oracle: TI counted by the emulated KERNAL while the skeleton of basic-spec.md 11.9 runs 30 passes. The old text predicted a mean
// of 1.5 jiffies per pass (45 in total, 60 passes per second at most). The wait always ends 2 ticks after T0 was read, so a pass is never
// shorter than 2 jiffies (59 or more in total, the first pass can start at any phase); it is 3 when the rest of the pass exceeds one jiffy.
// Measured in VICE 3.10 (PAL, 3 runs): 68, 68, 69. A longer line 50 (array store) gives 3 per pass.
knowledgeTest(["BAS-071"], "the blocking TI-T0<2 skeleton takes at least 2 jiffies per pass: 30 passes take 59 to 75 jiffies (VICE 3.10)", vice(async (s) => {
  const doc = (await import("node:fs")).readFileSync(new URL("../../data/basic/basic-spec.md", import.meta.url), "utf8");
  assert.match(doc, /Then a pass lasts 2 jiffies \(33\.3 ms, at most 30 passes per second\)/);
  const rows = await s.program(["5 CLR:TI$=\"000000\":N=0", "10 T0=TI", "40 IF TI-T0<2 THEN 40", "50 N=N+1:IF N<30 THEN 10", "60 PRINT \"JIF\";TI"]);
  const jif = Number(/JIF\s*(\d+)/.exec(joined(rows))?.[1]);
  assert.ok(jif >= 59 && jif <= 75, `30 passes took ${jif} jiffies; at least 2 per pass (59), not 1.5 per pass (45), and at most 3 per pass`);
  await s.type("NEW\r");
}));

test("shut down the shared VICE", async () => {
  if (!sessionPromise) return;
  try { await (await sessionPromise).stop(); } finally { releaseLock?.(); }
});
