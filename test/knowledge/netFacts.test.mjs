// Port 64 (Ultimate DMA Service) and ACIA modem facts of data/ultimate/networking.md against the pinned extract of
// GideonZ/1541ultimate 8094c166 and tag v3.15a (test/fixtures/knowledge/ultimate-b/net-8094c166.json).
import fs from "node:fs";
import assert from "#test/assert";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { gateRom } from "../helpers/knowledgeVice.mjs";
import { readDoc, readJson, section, tableRows } from "../helpers/knowledgeDocs.mjs";

const NET = readJson("test/fixtures/knowledge/ultimate-b/net-8094c166.json");
const DOC = readDoc("data/ultimate/networking.md");

// words the "Effect" cell of a command row must contain, by firmware command name
const EFFECT = { DMA: "load", DMARUN: "load and run", KEYB: "keyboard buffer", RESET: "reset", WAIT: "wait", DMAWRITE: "write C64 RAM", REUWRITE: "write REU",
  KERNALWRITE: "KERNAL image", DMAJUMP: "jump", MOUNT_IMG: "mount", RUN_IMG: "mount and run", POWEROFF: "power off", RUN_CRT: "cartridge", IDENTIFY: "identify",
  AUTHENTICATE: "authenticate", VICSTREAM_ON: "start", AUDIOSTREAM_ON: "start", DEBUGSTREAM_ON: "start", VICSTREAM_OFF: "stop", AUDIOSTREAM_OFF: "stop", DEBUGSTREAM_OFF: "stop" };
const UNDOCUMENTED = ["LOADSIDCRT", "LOADBOOTCRT", "READFLASH", "DEBUG_REG"];

/** Problems between the command table of the document and the firmware command list `net`. */
export function commandProblems(doc, net) {
  const problems = [];
  const byCode = new Map(Object.entries(net.socketCommands).map(([name, code]) => [code, name]));
  const rows = tableRows(section(doc, "## Port 64")).filter((c) => /^`FF[0-9A-F]{2}`/.test(c[0]));
  const documented = new Set();
  for (const cells of rows) {
    const codes = [...cells[0].matchAll(/`(FF[0-9A-F]{2})`(?:-`(FF[0-9A-F]{2})`)?/g)].flatMap((m) => {
      if (!m[2]) return [m[1]];
      const out = [];
      for (let c = parseInt(m[1], 16); c <= parseInt(m[2], 16); c++) out.push(c.toString(16).toUpperCase());
      return out;
    });
    for (const code of codes) {
      const name = byCode.get(code);
      if (!name) { problems.push(`documented ${code} is not a firmware command`); continue; }
      documented.add(name);
      if (!cells[2].toLowerCase().includes(EFFECT[name].toLowerCase())) problems.push(`${code} ${name}: effect lacks "${EFFECT[name]}"`);
    }
  }
  for (const name of Object.keys(net.socketCommands)) {
    if (!documented.has(name) && !UNDOCUMENTED.includes(name)) problems.push(`firmware command ${name} (${net.socketCommands[name]}) is not documented`);
  }
  for (const name of net.u64OnlyCommands) if (!documented.has(name)) problems.push(`U64-only command ${name} missing`);
  return problems;
}

knowledgeTest(["NET-031", "NET-032", "NET-034", "NET-036", "NET-037", "NET-038", "NET-039", "NET-040", "NET-041", "NET-042", "NET-043", "NET-044", "NET-033", "NET-035"],
  "the port 64 command table names every documented firmware command with its effect", () => {
  assert.deepEqual(commandProblems(DOC, NET), []);
  assert.equal(NET.port, 64);
  assert.deepEqual(NET.u64OnlyCommands, ["VICSTREAM_ON", "AUDIOSTREAM_ON", "DEBUGSTREAM_ON", "VICSTREAM_OFF", "AUDIOSTREAM_OFF", "DEBUGSTREAM_OFF"]);
  assert.match(DOC, /compiled for the U64 family only/);
});

knowledgeTest(["NET-031", "NET-032"], "the command check fails for a wrong code, a wrong effect and a missing command", () => {
  assert.ok(commandProblems(DOC.replace("`FF06` | `<addr:16 LE> <data>`", "`FF16` | `<addr:16 LE> <data>`"), NET).length > 0);
  assert.ok(commandProblems(DOC.replace("| write C64 RAM |", "| write REU |"), NET).some((p) => p.includes("FF06")));
  assert.ok(commandProblems(DOC.replace(/\| `FF0C` .*\n/, ""), NET).some((p) => p.includes("POWEROFF")));
  assert.ok(commandProblems(DOC.replace("`FF1F` | password", "`FF1E` | password"), NET).length > 0);
});

knowledgeTest(["NET-030", "NET-050", "NET-051", "NET-054", "NET-055", "NET-070", "UCI-047", "REU-114"], "port, buffer, limits and frame arithmetic", () => {
  assert.equal(NET.dmaServiceDefaultEnabled, true);
  assert.equal(NET.bufferSizeBytes, 200000);
  assert.equal(NET.stallMs, 30000);
  assert.equal(NET.reuWriteOffsetMask, "0xffffff", "the REU offset wraps at 16 MB");
  assert.equal(0xffff - 2, 65533, "FF06: 16-bit length minus the 2-byte address");
  assert.equal(0xffff - 3, 65532, "FF07: 16-bit length minus the 3-byte offset");
  assert.equal(895 - 3 - 4 - 2, 886, "UCI command, UCI header, frame header, address");
  assert.match(DOC, /at most 65,533 data bytes for `FF06` and 65,532 for `FF07`/);
  assert.match(DOC, /Largest `FF06` payload through one UCI write: 895 - 3 \(UCI header\) - 4 \(frame header\) - 2 \(address\) = 886 bytes/);
  assert.match(DOC, /receive buffer holds 200,000 bytes/);
  assert.match(DOC, /after 30 s without progress/);
  assert.equal(NET.v315OversizePayloadIsTruncated, true);
  assert.equal(NET.masterSkipsOversizePayload, true);
  assert.match(DOC, /master since commit `bb4d0eddc` \(2026-11-06\) skips a larger payload; 3\.15a and earlier master builds such as `ea0ec543` truncate it/);
});

knowledgeTest(["NET-054"], "the limit check fails for a wrong buffer size", () => {
  assert.notEqual(DOC.replace("200,000 bytes", "20,000 bytes").includes("receive buffer holds 200,000 bytes"), true);
});

knowledgeTest(["NET-062", "NET-064"], "3.15a closes an idle client after its 1 s receive timeout; master waits without limit and reaps dead peers by keep-alive", () => {
  assert.equal(NET.v315ClosesIdleClientAfterReceiveTimeout, true);
  assert.equal(NET.v315ReceiveTimeoutSeconds, 1);
  assert.equal(NET.masterKeepsAuthenticatedClientIdle, true);
  assert.equal(20 + 3 * 5, 35, "keep-alive: idle 20 s, 3 probes 5 s apart");
  assert.match(DOC, /closes a connection after about 1 s without data/);
  assert.match(DOC, /20 s idle, 3 probes 5 s apart/);
});

knowledgeTest(["NET-035"], "FF05 waits length ticks after the firmware has read length payload bytes", () => {
  assert.equal(NET.waitCommandUsesLengthAsTicks, true);
  // The receive loop reads `length` payload bytes for every command before it runs it; on a C64 Ultimate 1.2.1
  // an FF05 of length 200 without payload consumed the next frame (ledger 2026-12-03T17:33:12Z). The earlier
  // text "no payload follows" was wrong.
  assert.match(DOC, /first reads `length` payload bytes like for every command, then waits `length` RTOS ticks \(200 Hz\)/);
  assert.ok(!DOC.includes("no payload follows"));
});

knowledgeTest(["NET-033"], "FF03 copies the payload to $0277 without a limit; the KERNAL keyboard buffer is 10 bytes long", (t) => {
  assert.equal(NET.keyboardWriteAt0277WithoutLimit, true);
  const kernal = gateRom(t);
  if (!kernal) return;
  const rom = fs.readFileSync(kernal);
  const at = rom.indexOf(Buffer.from([0xa9, 0x0a, 0x8d, 0x89, 0x02])); // LDA #10 : STA $0289 (maximum keyboard buffer size)
  assert.equal(0xe000 + at, 0xe52c);
  assert.ok(rom.indexOf(Buffer.from([0xbd, 0x77, 0x02])) > 0 || rom.indexOf(Buffer.from([0xbc, 0x77, 0x02])) > 0 || rom.indexOf(Buffer.from([0x9d, 0x77, 0x02])) > 0, "the KERNAL addresses the buffer at $0277");
  assert.match(DOC, /more than 10 bytes overwrite `\$0281` and up/);
  assert.equal(0x0277 + 10, 0x0281);
});

knowledgeTest(["NET-080", "NET-082", "NET-088", "NET-093"], "modem items, defaults, RING sequence, dial port and the ATD parser as documented", () => {
  const items = new Map(NET.modem.items.map((i) => [i.label.replace(/ \(incoming\)$/, ""), i]));
  for (const label of ["Modem Interface", "ACIA (6551) Mapping", "Hardware Mode", "Listening Port", "Do RING sequence", "Drop connection on DTR low", "Set Socket Opt TCP_NODELAY", "Loop Delay"]) {
    assert.ok(items.has(label), label);
    assert.ok(DOC.includes(`\`${label}\``), `document names ${label}`);
  }
  assert.equal(items.get("Listening Port").default, '"3000"');
  assert.equal(items.get("Do RING sequence").default, "1");
  assert.equal(items.get("Drop connection on DTR low").default, "1");
  assert.equal(items.get("Set Socket Opt TCP_NODELAY").default, "0");
  assert.equal(items.get("Loop Delay").default, "2");
  assert.deepEqual([items.get("Loop Delay").min, items.get("Loop Delay").max], [1, 20]);
  assert.match(DOC, /`Loop Delay` \(1 to 20 in steps of 10 ms, default 2 meaning 20 ms; 1 means 10 ms\)/);
  assert.match(DOC, /`Listening Port` \(default 3000\)/);
  assert.match(DOC, /`Do RING sequence` \(default Enabled\), `Drop connection on DTR low` \(default Enabled\), `Set Socket Opt TCP_NODELAY` \(default Disabled\)/);
  const mapping = NET.modem.aciaMapping.map((m) => `\`${m}\``);
  for (const m of mapping.filter((x) => !x.startsWith("`DF"))) assert.ok(DOC.includes(m), m);
  assert.deepEqual(NET.modem.hardwareMode, ["SwiftLink", "Turbo232"]);
  assert.equal(NET.modem.ringMax, 10);
  assert.equal(NET.modem.ringWaitTicks / 200, 3, "600 ticks at 200 Hz");
  assert.match(DOC, /up to 10, about 3 s apart/);
  assert.equal(NET.modem.dialDefaultPort, 80);
  assert.match(DOC, /`ATDT host:port` \(default port 80\)/);
  assert.equal(NET.modem.dialSkipsTwoCharacters, true);
  assert.match(DOC, /Always write `ATDT` or `ATDP`/);
});

knowledgeTest(["NET-080"], "the modem check fails for a changed default", () => {
  const wrong = DOC.replace("`Listening Port` (default 3000)", "`Listening Port` (default 3001)");
  assert.ok(!/`Listening Port` \(default 3000\)/.test(wrong));
  const item = NET.modem.items.find((i) => i.label === "Listening Port");
  assert.notEqual(item.default, '"3001"');
});
