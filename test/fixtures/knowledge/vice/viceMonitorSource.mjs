// Extracts the protocol definitions of the VICE binary monitor from src/monitor/monitor_binary.c.
// Used by test/knowledge/viceMonitorProtocol.test.mjs and to regenerate the committed fixture
// test/fixtures/knowledge/vice/monitor-binary-3.10.json:
//   node test/fixtures/knowledge/vice/viceMonitorSource.mjs <path to vice-3.10/src/monitor/monitor_binary.c>
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const FIXTURE_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "monitor-binary-3.10.json");

const num = (s) => parseInt(s, 16);

function enumBody(text, name) {
  const m = new RegExp(`enum\\s+${name}\\s*\\{([\\s\\S]*?)\\};`).exec(text);
  if (!m) throw new Error(`enum ${name} not found`);
  const out = {};
  for (const e of m[1].matchAll(/^\s*(e_[A-Za-z0-9_]+)\s*=\s*(0x[0-9a-fA-F]+)\s*,/gm)) out[e[1]] = num(e[2]);
  return out;
}

/** Function bodies by name (brace matching from the opening brace after the signature). */
function functionBodies(text) {
  const bodies = {};
  for (const m of text.matchAll(/^static void (monitor_binary_process_[a-z_]+)\(binary_command_t \*command\)\s*\{/gm)) {
    let depth = 1;
    let i = m.index + m[0].length;
    while (depth > 0 && i < text.length) {
      if (text[i] === "{") depth += 1;
      else if (text[i] === "}") depth -= 1;
      i += 1;
    }
    bodies[m[1]] ??= text.slice(m.index, i); // the first definition: monitor_binary_process_cpuhistory has a stub in the #else branch
  }
  return bodies;
}

/**
 * Request layout read by one handler: the fixed fields at their body offsets ("offset:width" in bytes) up to the first
 * variable-length field, and the offset at which that variable part starts (`tail`, -1 when there is none). `item` lists
 * the fields read through `body_cursor` (the per-item layout of Registers Set).
 */
export function requestLayout(fnText) {
  const reads = new Set();
  let rest = fnText.replace(/little_endian_to_uint(16|32)\(\s*&?(?:command->)?body(?:\[(\d+)\])?\s*\)/g, (_m, bits, off) => {
    reads.add(`${off ?? 0}:${Number(bits) / 8}`);
    return "";
  });
  const item = new Set();
  rest = rest.replace(/little_endian_to_uint16\(&body_cursor\[(\d+)\]\)/g, (_m, off) => { item.add(`${off}:2`); return ""; });
  for (const m of rest.matchAll(/\bbody_cursor\[(\d+)\]/g)) item.add(`${m[1]}:1`);
  let tail = -1;
  for (const m of rest.matchAll(/(&?)\s*(?:command->)?\bbody\[(\d+)\]/g)) {
    if (m[1] === "&") tail = Number(m[2]);
    else reads.add(`${m[2]}:1`);
  }
  const header = /const int header_size = (\d+);/.exec(rest);
  if (header && /body\[header_size \+ i\]/.test(rest)) tail = Number(header[1]);
  if (header && /body_cursor \+= header_size;/.test(rest)) tail = Number(header[1]); // the items start after the header
  const order = (a, b) => Number(a.split(":")[0]) - Number(b.split(":")[0]);
  return { fields: [...reads].sort(order), tail, item: [...item].sort(order) };
}

/** The protocol facts of one monitor_binary.c revision. */
export function extractMonitorDefinitions(text) {
  const commands = enumBody(text, "t_binary_command");
  const responses = enumBody(text, "t_binary_response");
  const errors = enumBody(text, "t_mon_error");
  const resourceTypes = enumBody(text, "t_mon_resource_type");
  const displayModes = enumBody(text, "t_display_get_mode");
  const bodies = functionBodies(text);
  // Dispatcher: command -> handler function.
  const handlerOf = {};
  for (const m of text.matchAll(/command_type == (e_MON_CMD_[A-Z0-9_]+)\) \{\s*(monitor_binary_process_[a-z_]+)\(&command\)/g)) handlerOf[m[1]] = m[2];
  const handlers = {};
  for (const [cmd, fn] of Object.entries(handlerOf)) {
    const body = bodies[fn] ?? "";
    handlers[cmd] = {
      responses: [...new Set([
        ...body.matchAll(/e_MON_RESPONSE_[A-Z0-9_]+/g),
        // helpers that send the response
        ...[...body.matchAll(/monitor_binary_response_checkpoint_info\(/g)].map(() => ["e_MON_RESPONSE_CHECKPOINT_INFO"]),
        ...[...body.matchAll(/monitor_binary_response_register_info\(/g)].map(() => ["e_MON_RESPONSE_REGISTER_INFO"]),
        ...(fn === "monitor_binary_process_cpuhistory" ? [["e_MON_RESPONSE_CPUHISTORY_GET"]] : []),
      ].map((r) => r[0]))].sort(),
      errors: [...new Set([...body.matchAll(/e_MON_ERR_[A-Z0-9_]+/g)].map((r) => r[0]).filter((r) => r !== "e_MON_ERR_OK"))].sort(),
      request: requestLayout(body),
    };
  }
  const memspaces = {};
  const g = /static MEMSPACE get_requested_memspace\([^)]*\)\s*\{([\s\S]*?)\n\}/.exec(text);
  for (const m of g[1].matchAll(/requested_memspace == (\d+)\)\s*\{\s*return (e_[a-z0-9_]+);/g)) memspaces[Number(m[1])] = m[2];
  const apiVersion = num(/#define MON_BINARY_API_VERSION (0x[0-9a-fA-F]+)/.exec(text)[1]);
  const eventId = num(/#define MON_EVENT_ID (0x[0-9a-fA-F]+)/.exec(text)[1]);
  const defaultAddress = /\{\s*"BinaryMonitorServerAddress",\s*"([^"]+)"/.exec(text)[1];
  const registersPerRow = Number(/int registers_per_row = (\d+);/.exec(text)[1]);
  const stx = num(/#define ASC_STX (0x[0-9a-fA-F]+)/.exec(text)[1]);
  const registerItemSize = Number(/#define MON_REGISTER_ITEM_SIZE (\d+)/.exec(text)[1]);
  const responseHeaderBytes = Number(/static void monitor_binary_response\([\s\S]*?unsigned char response\[(\d+)\];/.exec(text)[1]);
  const checkpointInfoBytes = Number(/void monitor_binary_response_checkpoint_info\([\s\S]*?unsigned char response\[(\d+)\];/.exec(text)[1]);
  const displayInfoLength = Number(/uint32_t info_length = (\d+);/.exec(text)[1]);
  const viceInfoBytes = Number(/monitor_binary_process_vice_info\([\s\S]*?unsigned char response\[(\d+)\]/.exec(text)[1]);
  const apiMatch = /api_version >= (0x[0-9a-fA-F]+) && api_version <= (0x[0-9a-fA-F]+)/.exec(text);
  const apiAccepted = [num(apiMatch[1]), num(apiMatch[2])];
  // STX, API version and body length (1 + 1 + 4 bytes) are followed by `remaining_header_size` bytes: request ID and command type.
  const commandHeaderBytes = 6 + Number(/unsigned int remaining_header_size = (\d+);/.exec(text)[1]);
  const cpuHistoryInstructionBytes = Number(/uint8_t instruction_length = (\d+);/.exec(text)[1]);
  return {
    apiVersion, apiAccepted, commandHeaderBytes, eventId, defaultAddress, stx, registerItemSize, responseHeaderBytes, checkpointInfoBytes, displayInfoLength, viceInfoBytes, cpuHistoryInstructionBytes, commands, responses, errors, resourceTypes, displayModes, memspaces, handlers, registersPerRow,
    // The handler tests `command->api_version < 0x02` to reject API 1.
    api2OnlyCommands: Object.entries(handlerOf).filter(([, fn]) => /api_version < 0x02/.test(bodies[fn] ?? "")).map(([c]) => c).sort(),
  };
}

export function sha256(text) { return createHash("sha256").update(text).digest("hex"); }

export function buildFixture(sourcePath, viceVersion) {
  const text = fs.readFileSync(sourcePath, "utf8");
  return {
    source: "VICE", viceVersion, file: "src/monitor/monitor_binary.c", sha256: sha256(text), lines: text.split("\n").length - 1,
    note: "Extracted by test/fixtures/knowledge/vice/viceMonitorSource.mjs from the VICE 3.10 release source (SHA-256 of vice-3.10.tar.gz is in doc/knowledge/sources.md).",
    ...extractMonitorDefinitions(text),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const source = process.argv[2];
  if (!source) { console.error("usage: node test/fixtures/knowledge/vice/viceMonitorSource.mjs <monitor_binary.c>"); process.exit(2); }
  fs.writeFileSync(FIXTURE_PATH, JSON.stringify(buildFixture(source, "3.10"), null, 2) + "\n");
  console.log("wrote", FIXTURE_PATH);
}
