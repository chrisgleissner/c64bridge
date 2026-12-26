import { createServer } from "node:http";
import dgram from "node:dgram";
import { once } from "node:events";
import { lookup as dnsLookup } from "node:dns/promises";
import { Buffer } from "node:buffer";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createWifiRoutes, createWifiState } from "./mockWifiStreams.mjs";

const moduleDir = new URL(".", import.meta.url);

// Firmware route table (1541ultimate `software/api`, recorded by test/fixtures/knowledge/rest/extract-route-table.mjs).
// The firmware checks `X-Password` only for a request that matches a route (`routes.h` ParseReqHeader:
// `if(call && *password && ...)`), so an unknown route answers 404 also without the header.
const ROUTE_TABLE_URL = new URL("../test/fixtures/knowledge/rest/route-table-8094c166.json", moduleDir);
const FIRMWARE_ROUTES = existsSync(fileURLToPath(ROUTE_TABLE_URL))
  ? new Set(JSON.parse(readFileSync(fileURLToPath(ROUTE_TABLE_URL), "utf8")).routes.map((r) => `${r.method} ${r.route} ${r.command}`))
  : null;

/** Route and command of a /v1 URL as the firmware splits it: /v1/<route>[/<path>][:<command>][?<query>]. */
export function firmwareRouteKey(method, url) {
  const m = /^\/v1\/([^/:?]+)([^?]*)/.exec(url);
  if (!m) return null;
  const colon = m[2].lastIndexOf(":");
  return `${method} ${m[1]} ${colon >= 0 ? m[2].slice(colon + 1) : ""}`;
}

/** True when the request names a firmware route (a password is checked only then). Without the table every request counts. */
function matchesFirmwareRoute(method, url) {
  const key = firmwareRouteKey(method, url);
  if (key === null) return false;
  return FIRMWARE_ROUTES ? FIRMWARE_ROUTES.has(key) : true;
}
const distUrl = new URL("../dist/chargen.js", moduleDir);
const srcUrl = new URL("../src/chargen.js", moduleDir);
const chargenModuleUrl = existsSync(fileURLToPath(distUrl)) ? distUrl : srcUrl;
const { getChargenGlyphs } = await import(chargenModuleUrl.href);

function parseNumeric(value, defaultRadix = 16) {
  if (!value) {
    return 0;
  }
  const trimmed = value.trim().toLowerCase();
  if (trimmed.startsWith("$")) {
    return Number.parseInt(trimmed.slice(1), 16);
  }
  if (trimmed.startsWith("0x")) {
    return Number.parseInt(trimmed.slice(2), 16);
  }
  if (trimmed.startsWith("%")) {
    return Number.parseInt(trimmed.slice(1), 2);
  }
  return Number.parseInt(trimmed, defaultRadix);
}

function normaliseHexString(input) {
  if (!input) {
    return "";
  }
  return input.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
}

// Address parameter of readmem and writemem: hex digits only, at most $FFFF (the firmware's strict hex parser).
function parseFirmwareAddress(value) {
  if (!/^[0-9a-f]{1,4}$/i.test(value.trim())) return null;
  return Number.parseInt(value.trim(), 16);
}

// Answer of machine:writemem: the written range as "033C-0343".
function writtenRange(address, length) {
  const h = (n) => n.toString(16).toUpperCase().padStart(4, "0");
  return `${h(address)}-${h(address + Math.max(length, 1) - 1)}`;
}

// `profile` (MOCK_FIRMWARE_PROFILES) adds and removes the stores that differ between devices.
function createDefaultConfigs(profile = {}) {
  const configs = {
    // "Audio" and "Video" are not firmware categories; tests of the facade use them as neutral names. Since the configs
    // PUT answers 404 for an unknown item, every item such a test sets has to exist here.
    Audio: {
      Volume: "6",
      Balance: "center",
    },
    Video: {
      Mode: "PAL",
      Palette: "default",
    },
    // Item names and values as in data/gamedev/toolchain.md section 7 and data/ultimate/reu.md.
    "U64 Specific Settings": {
      "System Mode": "PAL",
      "Turbo Control": "Off",
      "CPU Speed": " 1",
      "Mouse Sensitivity": 8,
    },
    "Audio Mixer": {
      "Vol UltiSid 1": " 0 dB",
      "Vol UltiSid 2": " 0 dB",
      "Vol Socket 1": " 0 dB",
      "Vol Socket 2": " 0 dB",
      "Pan UltiSID 1": "Center",
      "Pan UltiSID 2": "Center",
      "Pan Socket 1": "Center",
      "Pan Socket 2": "Center",
    },
    // Items that src/ultimateConfigDependencies.ts lists, with the current values of the bench devices.
    "SID Addressing": {
      "Auto Address Mirroring": "Enabled",
      "UltiSID Range Split": "Off",
      "Ext DualSID Range Split": "Off",
      "UltiSID 1 Address": "$D400",
      "UltiSID 2 Address": "$D420",
      "SID Socket 1 Address": "$D400",
      "SID Socket 2 Address": "$D420",
    },
    "SID Sockets Configuration": {
      "SID Socket 1": "Disabled",
      "SID Socket 2": "Disabled",
      "SID Detected Socket 1": "None",
      "SID Detected Socket 2": "None",
    },
    "UltiSID Configuration": {
      "UltiSID 1 Filter Curve": "8580 Lo",
      "UltiSID 2 Filter Curve": "8580 Lo",
    },
    "Data Streams": {
      "Stream VIC to": "239.0.1.64:11000",
    },
    "C64 and Cartridge Settings": {
      "Command Interface": "Disabled",
      "RAM Expansion Unit": "Disabled",
      "REU Size": "2 MB",
      "Cartridge Preference": "Auto",
    },
    "Printer Settings": {
      "IEC printer": "Disabled",
      "Bus ID": 4,
    },
  };
  // A U2-family cartridge has no U64 store (GET /v1/configs of the U2+L bc1e47f8, HIL config snapshot 2026-12-04).
  if (profile.cartridge) {
    for (const category of ["U64 Specific Settings", "Audio Mixer", "SID Addressing", "SID Sockets Configuration", "UltiSID Configuration", "Data Streams"]) delete configs[category];
    delete configs["C64 and Cartridge Settings"]["Cartridge Preference"];
  }
  // U64-II builds only (u64_config.cc): the C64U has it, the Ultimate 64 Elite (MK1) does not.
  if (profile.powerOnAfterPowerLoss) configs["U64 Specific Settings"]["Power On After Power Loss"] = "Off";
  if (profile.wakeOnWifi) configs["U64 Specific Settings"]["Wake On Wi-Fi"] = "Disabled";
  for (const [category, items] of Object.entries(profile.ledCategories ?? {})) configs[category] = { ...items };
  return configs;
}

// Firmware the mock answers as. `info` is GET /v1/info of the device named in
// test/fixtures/knowledge/rest/<profile>.json without the per-unit fields; `streamParameters` are the query
// parameters that streams/<name>:start accepts (route_streams.cc API_CALL; `palette` only in master after 3.15a).
const U64_CPU_SPEEDS = [" 1", " 2", " 3", " 4", " 5", " 6", " 8", "10", "12", "14", "16", "20", "24", "32", "40", "48"];
const C64U_CPU_SPEEDS = [" 1", " 2", " 3", " 4", " 6", " 8", "10", "12", "14", "16", "20", "24", "32", "40", "48", "64"];
export const MOCK_FIRMWARE_PROFILES = {
  // The bench Ultimate 64 Elite reports 3.15a but runs master ea0ec5432 (2026-11-09), which has the stream `palette`
  // parameter (route_streams.cc of that commit).
  "u64-ea0ec543": {
    info: { product: "Ultimate 64 Elite", firmware_version: "3.15a", git_commit_hash: "ea0ec5432", fpga_version: "126", core_version: "1.50", hostname: "mockc64", unique_id: "000000", ethernet_mac: "02:00:00:00:00:00", wifi_mac: "02:00:00:00:00:01" },
    turboControlValues: ["Off", "Manual", "U64 Turbo Registers", "TurboEnable Bit"],
    cpuSpeedValues: U64_CPU_SPEEDS,
    streamParameters: ["ip", "palette"],
    // GET /v1/configs of the device before the HIL run of 2026-12-04T11:35:51Z (led-registers ledger row
    // 2026-12-04T11:37:28.672Z: LED Strip Settings 200, Keyboard Lighting 404). Current values, not defaults.
    ledCategories: {
      "LED Strip Settings": { "LedStrip Type": "APA102", "LedStrip Length": 24, "LedStrip Mode": "Fixed Color", "LedStrip Pattern": "SingleColor", "LedStrip SID Select": "UltiSID1-A", "Strip Intensity": 8, "Fixed Color": "Royal Blue", "Color tint": "Pure" },
    },
  },
  // The bench Ultimate 64 Elite on master ae97834cc (reports 3.15a), recorded 2026-12-05T00:45:06Z: the same REST surface as
  // ea0ec543; REST readmem of $0000-$0001 returns the RAM below the 6510 port, which read $2F $37 after the reset.
  "u64-ae97834c": {
    info: { product: "Ultimate 64 Elite", firmware_version: "3.15a", git_commit_hash: "ae97834cc", fpga_version: "126", core_version: "1.50", hostname: "mockc64", unique_id: "000000", ethernet_mac: "02:00:00:00:00:00", wifi_mac: "02:00:00:00:00:01" },
    turboControlValues: ["Off", "Manual", "U64 Turbo Registers", "TurboEnable Bit"],
    cpuSpeedValues: U64_CPU_SPEEDS,
    streamParameters: ["ip", "palette"],
    zeroPageRam: [0x2f, 0x37],
    ledCategories: {
      "LED Strip Settings": { "LedStrip Type": "APA102", "LedStrip Length": 24, "LedStrip Mode": "Fixed Color", "LedStrip Pattern": "SingleColor", "LedStrip SID Select": "UltiSID1-A", "Strip Intensity": 8, "Fixed Color": "Royal Blue", "Color tint": "Pure" },
    },
  },
  // Build 3811a3e2: reports firmware 1.2.1 but is not the published release (doc/knowledge/sources.md); fixture c64u-3811a3e2.json.
  "c64u-3811a3e2": {
    info: { product: "C64 Ultimate", firmware_version: "1.2.1", git_commit_hash: "3811a3e2", fpga_version: "126", core_version: "1.50", hostname: "mockc64", unique_id: "000000", ethernet_mac: "02:00:00:00:00:00", wifi_mac: "02:00:00:00:00:01" },
    turboControlValues: ["Off", "Manual", "C64U Turbo Registers", "TurboEnable Bit"],
    cpuSpeedValues: C64U_CPU_SPEEDS,
    streamParameters: ["ip"],
    // U64-II builds only (u64_config.cc): the C64U has it, the Ultimate 64 Elite (MK1) does not.
    powerOnAfterPowerLoss: true,
    // Recorded on C64U 1.2.1 (rest-conformance ledger row 2026-12-05T09:43:56.797Z): the item exists; the Ultimate 64 Elite has none.
    wakeOnWifi: true,
    // GET /v1/configs of the device before the HIL run of 2026-12-04T11:42:24Z (led-registers ledger row
    // 2026-12-04T11:54:20.490Z: both categories 200). Current values, not defaults.
    ledCategories: {
      "LED Strip Settings": { "LedStrip Mode": "Fixed Color", "LedStrip Auto SID Mode": "Enabled", "LedStrip Pattern": "Serpentine", "LedStrip SID Select": "UltiSID1-A", "Strip Intensity": 1, "Fixed Color": "Scarlet", "Color tint": "Pure" },
      "Keyboard Lighting": { "LedStrip Mode": "Rainbow", "LedStrip Auto SID Mode": "Disabled", "LedStrip Pattern": "Left to Right", "LedStrip SID Select": "UltiSID1-A", "Strip Intensity": 2, "Fixed Color": "Orange", "Color tint": "Pure" },
    },
  },
  "c64u-1.2.1": {
    info: { product: "C64 Ultimate", firmware_version: "1.2.1", git_commit_hash: "31687dbd", fpga_version: "126", core_version: "1.50", hostname: "mockc64", unique_id: "000000", ethernet_mac: "02:00:00:00:00:00", wifi_mac: "02:00:00:00:00:01" },
    turboControlValues: ["Off", "Manual", "C64U Turbo Registers", "TurboEnable Bit"],
    cpuSpeedValues: C64U_CPU_SPEEDS,
    streamParameters: ["ip"],
    // U64-II builds only (u64_config.cc): the C64U has it, the Ultimate 64 Elite (MK1) does not.
    powerOnAfterPowerLoss: true,
    // Recorded on C64U 1.2.1 (rest-conformance ledger row 2026-12-10T15:35:55.303Z): the item exists; the Ultimate 64 Elite has none.
    wakeOnWifi: true,
    // GET /v1/configs of the device before the HIL run led-registers of 2026-12-10T15:18:10.237Z (ledger row of that run: both
    // categories 200). Current values, not defaults.
    ledCategories: {
      "LED Strip Settings": { "LedStrip Mode": "Fixed Color", "LedStrip Auto SID Mode": "Enabled", "LedStrip Pattern": "SingleColor", "LedStrip SID Select": "UltiSID1-A", "Strip Intensity": 3, "Fixed Color": "Amber", "Color tint": "Pure" },
      "Keyboard Lighting": { "LedStrip Mode": "Rainbow", "LedStrip Auto SID Mode": "Disabled", "LedStrip Pattern": "Outward", "LedStrip SID Select": "UltiSID1-A", "Strip Intensity": 6, "Fixed Color": "Orange", "Color tint": "Pure" },
    },
  },
  // Ultimate II+L cartridge, modelled from the 3.15a source (route_machine.cc `#if U64`, route_input.cc `#else` 501, poweroff 501), not recorded:
  // only the route set is modelled; the identity fields of `info` are placeholders. The menu screen is the one recorded
  // on the U2+L bc1e47f8 (test/fixtures/knowledge/menu-screen/manifest.json).
  "u2-3.15a": {
    info: { product: "Ultimate II+L", firmware_version: "3.15a", git_commit_hash: "ea0ec5432", fpga_version: "121", hostname: "mockc64", unique_id: "000000", ethernet_mac: "02:00:00:00:00:00" },
    turboControlValues: [],
    cpuSpeedValues: [],
    streamParameters: [],
    cartridge: true,
  },
};
export const DEFAULT_MOCK_PROFILE = "u64-ea0ec543";

// Allowed values of items that GET /v1/configs reports identically on the Ultimate 64 Elite (ea0ec5432) and the C64 Ultimate (1.2.1).
const SID_ADDRESS_VALUES = ["Unmapped", ...Array.from({ length: 32 }, (_, i) => 0xd400 + i * 0x20), ...Array.from({ length: 16 }, (_, i) => 0xde00 + i * 0x20)]
  .map((v) => (typeof v === "string" ? v : `$${v.toString(16).toUpperCase()}`));
const SID_CHIP_VALUES = ["None", "6581", "8580", "FPGASID", "SwinSID Ultimate", "ARMSID", "ARM2SID", "SidFx", "FPGASID Dukestah", "PDsid", "SIDKick (Teensy)", "SIDKick Pico"];
const MIXER_VOLUME_VALUES = ["OFF", "-42 dB", "-36 dB", "-30 dB", "-27 dB", "-24 dB", "-18 dB", "-17 dB", "-16 dB", "-15 dB", "-14 dB", "-13 dB", "-12 dB", "-11 dB", "-10 dB", "-9 dB", "-8 dB", "-7 dB", "-6 dB", "-5 dB", "-4 dB", "-3 dB", "-2 dB", "-1 dB", " 0 dB", "+1 dB", "+2 dB", "+3 dB", "+4 dB", "+5 dB", "+6 dB"];
const MIXER_PAN_VALUES = ["Left 5", "Left 4", "Left 3", "Left 2", "Left 1", "Center", "Right 1", "Right 2", "Right 3", "Right 4", "Right 5"];

// Choices, ranges and defaults of the modelled items, as GET /v1/configs/<category>/<item> reports them.
function configItemMeta(profile) {
  return {
    "U64 Specific Settings": {
      // Default index 1 = NTSC (u64_config.cc u64_cfg[] CFG_SYSTEM_MODE ... 0, 5, 1 @8094c166); the current value stays PAL.
      "System Mode": { values: ["PAL", "NTSC", "PAL-60", "NTSC-50", "PAL-60/L", "NTSC-50/L"], default: "NTSC" },
      "Turbo Control": { values: profile.turboControlValues, default: "Off" },
      "CPU Speed": { values: profile.cpuSpeedValues, default: " 1" },
      "Mouse Sensitivity": { min: 1, max: 16, format: "%d", default: 8 },
    },
    "SID Addressing": {
      "Auto Address Mirroring": { values: ["Disabled", "Enabled"], default: "Enabled" },
      "UltiSID Range Split": { values: ["Off", "1/2 (A5)", "1/2 (A6)", "1/2 (A7)", "1/2 (A8)", "1/4 (A5,A6)", "1/4 (A5,A8)", "1/4 (A7,A8)"], default: "Off" },
      "Ext DualSID Range Split": { values: ["Off", "A5", "A6", "A7", "A8", "A9"], default: "Off" },
      "UltiSID 1 Address": { values: SID_ADDRESS_VALUES, default: "$D400" },
      "UltiSID 2 Address": { values: SID_ADDRESS_VALUES, default: "$D420" },
      "SID Socket 1 Address": { values: SID_ADDRESS_VALUES, default: "$D400" },
      "SID Socket 2 Address": { values: SID_ADDRESS_VALUES, default: "$D420" },
    },
    "SID Sockets Configuration": {
      "SID Socket 1": { values: ["Disabled", "Enabled"], default: "Disabled" },
      "SID Socket 2": { values: ["Disabled", "Enabled"], default: "Disabled" },
      "SID Detected Socket 1": { values: SID_CHIP_VALUES, default: "None" },
      "SID Detected Socket 2": { values: SID_CHIP_VALUES, default: "None" },
    },
    "Audio Mixer": {
      "Vol Socket 1": { values: MIXER_VOLUME_VALUES, default: " 0 dB" },
      "Vol Socket 2": { values: MIXER_VOLUME_VALUES, default: " 0 dB" },
      "Pan UltiSID 1": { values: MIXER_PAN_VALUES, default: "Center" },
      "Pan UltiSID 2": { values: MIXER_PAN_VALUES, default: "Center" },
      "Pan Socket 1": { values: MIXER_PAN_VALUES, default: "Center" },
      "Pan Socket 2": { values: MIXER_PAN_VALUES, default: "Center" },
    },
    "UltiSID Configuration": {
      "UltiSID 1 Filter Curve": { values: ["8580 Lo", "8580 Hi", "6581", "6581 Alt", "U2 Low", "U2 Mid", "U2 High"], default: "8580 Lo" },
      "UltiSID 2 Filter Curve": { values: ["8580 Lo", "8580 Hi", "6581", "6581 Alt", "U2 Low", "U2 Mid", "U2 High"], default: "8580 Lo" },
    },
    "Printer Settings": {
      "IEC printer": { values: ["Disabled", "Enabled"], default: "Disabled" },
      "Bus ID": { min: 4, max: 5, format: "%d", default: 4 },
    },
    "C64 and Cartridge Settings": {
      "Cartridge Preference": { values: ["Auto", "Internal", "External", "Manual"], default: "Auto" },
      "Command Interface": { values: ["Disabled", "Enabled"], default: "Disabled" },
      "RAM Expansion Unit": { values: ["Disabled", "Enabled", "GeoRAM Mode"], default: "Disabled" },
      "REU Size": { values: ["128 KB", "256 KB", "512 KB", "1 MB", "2 MB", "4 MB", "8 MB", "16 MB"], default: "2 MB" },
    },
  };
}

async function readRequestBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  if (chunks.length === 0) {
    return Buffer.alloc(0);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  try {
    const body = await readRequestBody(req);
    if (body.length === 0) {
      return {};
    }
    return JSON.parse(body.toString("utf8"));
  } catch {
    return {};
  }
}

function sendJson(res, payload = {}, statusCode = 200) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json");
  const body = { ...payload };
  if (!Object.prototype.hasOwnProperty.call(body, "errors")) {
    body.errors = [];
  }
  res.end(JSON.stringify(body));
}

// The firmware's pattern_match (1541ultimate software/components/pattern.cc): `*` matches any run of characters,
// including none, `?` any one character, and letters match without regard to case. Configuration categories and
// items (route_configs.cc) and path elements of file names (file_system.cc) are matched this way.
export function firmwarePatternMatch(pattern, name) {
  const source = [...pattern].map((ch) => (ch === "*" ? "[\\s\\S]*" : ch === "?" ? "[\\s\\S]" : ch.replace(/[.+^${}()|[\]\\/-]/g, "\\$&"))).join("");
  return new RegExp(`^${source}$`, "i").test(name);
}

// Files the mock firmware holds for GET /v1/files/<pattern>:info. Like the firmware, the route answers with
// one file: the first file in the pattern's directory whose name matches its `*` and `?` wildcards.
const MOCK_FIRMWARE_FILES = ["/games/demo.prg", "/games/other.crt", "/music/demo.sid", "/tmp/demo.d64"];

function firmwareFileMatch(pattern) {
  const slash = pattern.lastIndexOf("/");
  const dir = pattern.slice(0, slash);
  const leaf = pattern.slice(slash + 1);
  return MOCK_FIRMWARE_FILES.find((file) => {
    const fileSlash = file.lastIndexOf("/");
    return file.slice(0, fileSlash) === dir && firmwarePatternMatch(leaf, file.slice(fileSlash + 1));
  });
}

function createInitialState() {
  return {
    networkPassword: null,
    forcedErrors: null,
    forcedErrorsUrlMatch: null,
    // Test hooks for request serialisation: every request is counted while it
    // is being served, optionally delayed so overlap becomes observable.
    responseDelayMs: 0,
    inFlight: 0,
    maxInFlight: 0,
    requestOrder: [],
    hangOnMachineInputProbe: false,
    lastPrg: null,
    lastLoadedPrg: null,
    loadCount: 0,
    runCount: 0,
    resets: 0,
    reboots: 0,
    poweroffs: 0,
    heap: { free: 18874368, minEverFree: 16777216, total: 33554432 },
    memory: new Uint8Array(0x10000),
    heartbeat: null,
    lastWrite: null,
    writeLog: [],
    lastRequest: null,
    drives: {},
    lastDriveOperation: null,
    createdImages: [],
    lastFileInfo: null,
    // Files on the mock device's storage (runners with `file`, files:info); tests may add paths.
    deviceFiles: [...MOCK_FIRMWARE_FILES],
    sidplayCount: 0,
    lastSidplay: null,
    sidAttachmentCount: 0,
    lastSidAttachment: null,
    modplayCount: 0,
    lastModplay: null,
    paused: false,
  lastPause: null,
  lastResume: null,
  lastPoweroff: null,
    debugreg: "00",
    configs: createDefaultConfigs(),
    flashSnapshot: null,
    lastConfigAction: null,
  menuToggleCount: 0,
  lastMenuTarget: null,
    menuScreen: Buffer.from([0x41, 0x01, 0x42, 0x02]),
    menuVisible: false,
    // GET machine:input as C64U 1.2.1 answers it (test/fixtures/knowledge/rest): keyboard, both joysticks, mouse.
    inputState: { keyboard: { inputs: [] }, joysticks: [{ port: 1, inputs: [] }, { port: 2, inputs: [] }], mouse: { attached: false, inputs: [], pending: 0 } },
    streams: {
      video: { active: false, target: null, packetsSent: 0 },
      audio: { active: false, target: null, packetsSent: 0 },
      debug: { active: false, target: null, packetsSent: 0 },
    },
    lastStreamAction: null,
    streamActionLog: [],
    // Number of upcoming stream:start requests answered like firmware with an empty ARP entry.
    streamHostResolveFailures: 0,
    // When set, the audio emitter stops after this many packets to imitate UDP packet loss.
    audioPacketLimit: null,
    audioSignal: null,
    streamStartResponseDelayMs: 0,
    // Unlike the one-shot failure counter, this gate stays closed until a test's ping stub primes it.
    streamNeighborReady: true,
  };
}

function createStreamRuntime() {
  return {
    video: { interval: null, socket: null, sequence: 0, frameNumber: 0, sampleIndex: 0 },
    audio: { interval: null, socket: null, sequence: 0, frameNumber: 0, sampleIndex: 0 },
    debug: { interval: null, socket: null, sequence: 0, frameNumber: 0, sampleIndex: 0 },
  };
}

const SCREEN_CODE_LOOKUP = (() => {
  const map = new Map();
  for (const glyph of getChargenGlyphs()) {
    if (!glyph || typeof glyph.screenCode !== "number") {
      continue;
    }
    const code = glyph.screenCode & 0xff;
    if (glyph.basic && glyph.basic.length === 1 && !map.has(glyph.basic)) {
      map.set(glyph.basic, code);
    }
    if (!map.has(String.fromCharCode(glyph.petsciiCode & 0xff))) {
      map.set(String.fromCharCode(glyph.petsciiCode & 0xff), code);
    }
  }
  if (!map.has(" ")) {
    map.set(" ", 0x20);
  }
  return map;
})();

function toScreenCode(char) {
  return SCREEN_CODE_LOOKUP.get(char) ?? SCREEN_CODE_LOOKUP.get(" ") ?? 0x20;
}

const KERNAL_KEYBOARD_NDX_ADDRESS = 0x00c6;
const KERNAL_KEYBOARD_BUFFER_ADDRESS = 0x0277;

const SYS_COMMAND_PATTERN = /SYS\s*\d+/i;
const HEARTBEAT_ADDRESS = 0x0400; // Screen-RAM byte the ASM liveness poller watches.
const HEARTBEAT_GRANULARITY_MS = 10; // Well below the poll interval so consecutive liveness reads always differ.
const HEARTBEAT_DURATION_MS = 1000; // How long a SYS-triggered program keeps "running".

/**
 * Nothing in this mock runs 6502 code to drain the KERNAL keyboard buffer
 * itself, so a client polling NDX ($00C6) waiting for it to return to zero
 * would otherwise hang forever. Simulate the KERNAL's IRQ-driven drain with
 * a short delay so injectKeyboardQueue's poll loop behaves realistically.
 *
 * When the queued text looks like a typed `SYSnnnnn` command (the trigger
 * upload_run_asm uses to enter an assembled program), also record a
 * time-computed "alive" window (consumed by readMemoryWithHeartbeat). This
 * mock never executes 6502 code, so a liveness poller watching screen RAM
 * would otherwise see no progression. Recording a descriptor rather than
 * mutating memory from a background timer is deliberate: nothing advances
 * asynchronously, so an unrelated later test that merely shares this server
 * instance can never observe a stray screen-RAM mutation.
 */
function simulateKeyboardDrain(state, address) {
  if (address !== KERNAL_KEYBOARD_NDX_ADDRESS) return;
  const pending = state.memory[KERNAL_KEYBOARD_NDX_ADDRESS] ?? 0;
  const queued = pending > 0
    ? Uint8Array.from(state.memory.subarray(KERNAL_KEYBOARD_BUFFER_ADDRESS, KERNAL_KEYBOARD_BUFFER_ADDRESS + pending))
    : null;
  setTimeout(() => {
    state.memory[KERNAL_KEYBOARD_NDX_ADDRESS] = 0;
    if (!queued) return;
    const text = Buffer.from(queued).toString("ascii");
    if (!SYS_COMMAND_PATTERN.test(text)) return;
    state.heartbeat = {
      address: HEARTBEAT_ADDRESS,
      startedAt: Date.now(),
      durationMs: HEARTBEAT_DURATION_MS,
      baseValue: state.memory[HEARTBEAT_ADDRESS] ?? 0,
    };
  }, 5);
}

/**
 * Serve a screen-RAM read, overlaying a synthetic, monotonically advancing
 * byte at the heartbeat address while a SYS-triggered "alive" window is open.
 * The overlay is a pure function of elapsed time applied only to the returned
 * copy, so it never mutates stored memory and never advances on its own.
 */
function readMemoryWithHeartbeat(state, address, length) {
  const bytes = state.memory.slice(address, address + length);
  const heartbeat = state.heartbeat;
  if (!heartbeat) return bytes;
  const elapsed = Date.now() - heartbeat.startedAt;
  if (elapsed < 0 || elapsed >= heartbeat.durationMs) return bytes;
  const offset = heartbeat.address - address;
  if (offset < 0 || offset >= bytes.length) return bytes;
  const ticks = Math.floor(elapsed / HEARTBEAT_GRANULARITY_MS);
  bytes[offset] = (heartbeat.baseValue + ticks) & 0xff;
  return bytes;
}

/**
 * Any explicit write covering the heartbeat address means a client has taken
 * over screen RAM, so end the simulated "alive" window and let the real stored
 * bytes show through again. This keeps a lingering heartbeat from corrupting a
 * later writeMemory/readMemory round-trip in a shared-server test.
 */
function cancelHeartbeatOnWrite(state, address, length) {
  const heartbeat = state.heartbeat;
  if (!heartbeat) return;
  if (address <= heartbeat.address && heartbeat.address < address + length) {
    state.heartbeat = null;
  }
}

function seedReadyPrompt(state) {
  // After a reset the KERNAL clears screen RAM to spaces and BASIC sets up an
  // empty program: TXTTAB=$0801, VARTAB/ARYTAB/STREND=$0803, FRETOP/MEMSIZ=$A000
  // (as read from an Ultimate 64 after machine:reset).
  state.memory.fill(toScreenCode(" "), 0x0400, 0x0400 + 1000);
  state.memory.set([0x01, 0x08, 0x03, 0x08, 0x03, 0x08, 0x03, 0x08, 0x00, 0xa0], 0x2b);
  state.memory.set([0x00, 0xa0], 0x37);
  state.memory.set([0x00, 0x00], 0x0801);

  const text = "READY.";
  const buffer = new Uint8Array(text.length + 1);
  for (let i = 0; i < text.length; i += 1) {
    buffer[i] = toScreenCode(text[i]);
  }
  buffer[text.length] = toScreenCode(" ");
  state.memory.set(buffer, 0x0400);
}

/**
 * BASIC LINKPRG ($A533): walk the line chain from $0801 and rewrite each link
 * pointer to the byte after the line's terminating zero. Stops at a zero link
 * high byte, as the ROM does; the step limit only guards the mock.
 */
function relinkBasicProgram(memory) {
  let line = 0x0801;
  for (let steps = 0; steps < 0x10000 && line < 0xfffb; steps += 1) {
    if (memory[line + 1] === 0) return;
    let y = 4;
    do {
      y += 1;
    } while (line + y < 0xffff && memory[line + y] !== 0);
    const next = line + y + 1;
    memory[line] = next & 0xff;
    memory[line + 1] = (next >> 8) & 0xff;
    line = next;
  }
}

export async function startMockC64Server(options = {}) {
  const state = createInitialState();
  const profileName = options.profile ?? DEFAULT_MOCK_PROFILE;
  const profile = MOCK_FIRMWARE_PROFILES[profileName];
  if (!profile) throw new Error(`unknown mock profile ${profileName}`);
  state.profile = profileName;
  // REST readmem/writemem of $0000-$0001 address the RAM below the 6510 port on the recorded U64 build (zeroPageRam).
  if (profile.zeroPageRam) state.memory.set(profile.zeroPageRam, 0);
  // The device answers machine:menu_screen with 2000 bytes (1000 characters, 1000 colours; REST-127). Serve the main
  // menu recorded on the device of that profile, so that menu decoding is exercised; keep the short placeholder only
  // when the fixture is not shipped.
  const menuRecording = { "c64u-1.2.1": "c64u-1.2.1", "c64u-3811a3e2": "c64u-3811a3e2", "u2-3.15a": "u2-bc1e47f8" }[profileName] ?? "u64-ea0ec543";
  const menuFixture = new URL(`../test/fixtures/knowledge/menu-screen/${menuRecording}-main-menu.bin`, import.meta.url);
  if (existsSync(menuFixture)) state.menuScreen = readFileSync(menuFixture);
  const itemMeta = configItemMeta(profile);
  state.configs = createDefaultConfigs(profile);
  if (profile.powerOnAfterPowerLoss) {
    itemMeta["U64 Specific Settings"]["Power On After Power Loss"] = { values: ["Off", "On", "Last State"], default: "Off" };
  }
  if (profile.wakeOnWifi) {
    itemMeta["U64 Specific Settings"]["Wake On Wi-Fi"] = { values: ["Disabled", "Enabled"], default: "Disabled" };
  }
  // set_item of route_configs.cc: an enumeration takes a choice apart from case, a number is read like strtol(value,
  // NULL, 0) and must lie in range, anything else is stored as text. Returns the error text, or null when the item was set.
  const setConfigItem = (category, item, valueText) => {
    const meta = itemMeta[category]?.[item];
    let value = valueText;
    if (meta?.values) {
      const choice = meta.values.find((v) => v.toLowerCase() === valueText.toLowerCase());
      if (choice === undefined) return `Value '${valueText}' is not a valid choice for item ${item}`;
      value = choice;
    } else if (meta && meta.min !== undefined) {
      const m = /^\s*([+-]?)(0x[0-9a-f]+|0[0-7]*|[1-9][0-9]*)/i.exec(valueText);
      const n = m ? (m[1] === "-" ? -1 : 1) * Number.parseInt(m[2], /^0x/i.test(m[2]) ? 16 : /^0./.test(m[2]) ? 8 : 10) : 0;
      if (n < meta.min || n > meta.max) return `Value ${n} is outside of the allowable range (${meta.min}-${meta.max})`;
      value = n;
    }
    state.configs[category][item] = value;
    return null;
  };
  // ConfigManager::find_store and ConfigStore::find_item: exact names apart from case, no patterns (POST /v1/configs).
  const findCategoryExact = (name) => Object.keys(state.configs).find((c) => c.toLowerCase() === name.toLowerCase());
  const findItemExact = (category, name) => Object.keys(state.configs[category]).find((i) => i.toLowerCase() === name.toLowerCase());
  const streamRuntime = createStreamRuntime();
  // Firmware with Wi-Fi streams, a stream list and screenshots: option `wifiStreams`, true or the fields of createWifiState.
  state.wifiStreams = options.wifiStreams ? createWifiState(options.wifiStreams) : null;
  const wifiRoutes = createWifiRoutes({ state, sendJson, parseTarget: parseStreamTarget, soundPair: (index) => mockSoundPair(index, state.audioSignal) });
  state.configWrites = [];
  state.faults = options.faults ?? null;
  state.faultCounts = { hangup: 0, error: 0, truncate: 0, stall: 0 };
  state.forbiddenConfigCategories = Array.isArray(options.forbiddenConfigCategories) ? [...options.forbiddenConfigCategories] : [];
  state.networkPassword = typeof options.networkPassword === "string" && options.networkPassword.trim()
    ? options.networkPassword
    : null;

  // seed memory with READY prompt at $0400 using screen codes
  seedReadyPrompt(state);

  // Firmware drive ids (route_drives.h DriveToSubsys): a and b are the
  // emulated drives, softiec the IEC file system; anything else is rejected.
  const FIRMWARE_DRIVE_BUS_IDS = { a: 8, b: 9, softiec: 11 };

  function ensureDriveState(id) {
    if (!state.drives[id]) {
      state.drives[id] = {
        busId: FIRMWARE_DRIVE_BUS_IDS[id] ?? null,
        mountedImage: null,
        mode: "1541",
        power: "off",
        resetCount: 0,
        lastRom: null,
      };
    }
    return state.drives[id];
  }

  function seedDrives() {
    ensureDriveState("a");
    ensureDriveState("b");
    ensureDriveState("softiec");
  }

  seedDrives();

  function resetState() {
    stopAllStreams();
    const fresh = createInitialState();
    Object.assign(state, fresh);
    seedReadyPrompt(state);
    seedDrives();
  }

  function stopAllStreams() {
    for (const stream of Object.keys(streamRuntime)) {
      stopStreamEmitter(stream);
    }
    wifiRoutes.stopAll();
  }

  function stopStreamEmitter(stream) {
    const runtime = streamRuntime[stream];
    if (!runtime) {
      return;
    }
    if (runtime.interval) {
      clearInterval(runtime.interval);
      runtime.interval = null;
    }
    if (runtime.socket) {
      runtime.socket.close();
      runtime.socket = null;
    }
  }

  function startStreamEmitter(stream, target) {
    stopStreamEmitter(stream);
    if (!target || (stream !== "video" && stream !== "audio")) {
      return;
    }

    if (state.wifiStreams?.wiredArrives === false) return;
    const runtime = streamRuntime[stream];
    const { host, port } = parseStreamTarget(target, stream === "video" ? 11000 : 11001);
    const socket = dgram.createSocket("udp4");
    // A send to an address that fails must not end the process: the firmware just drops the packet.
    socket.on("error", () => {});
    runtime.socket = socket;

    if (stream === "video") {
      const sendFrame = () => {
        const packets = buildMockVideoFramePackets(runtime.frameNumber, runtime.sequence);
        runtime.frameNumber = (runtime.frameNumber + 1) & 0xffff;
        runtime.sequence = (runtime.sequence + packets.length) & 0xffff;
        for (const packet of packets) {
          socket.send(packet, port, host);
          state.streams.video.packetsSent += 1;
        }
      };
      sendFrame();
      runtime.interval = setInterval(sendFrame, 30);
      return;
    }

    const sendAudioPacket = () => {
      if (state.audioPacketLimit !== null && state.streams.audio.packetsSent >= state.audioPacketLimit) {
        return;
      }
      const packet = buildMockAudioPacket(runtime.sequence, runtime.sampleIndex, state.audioSignal);
      runtime.sequence = (runtime.sequence + 1) & 0xffff;
      runtime.sampleIndex += 192;
      socket.send(packet, port, host);
      state.streams.audio.packetsSent += 1;
    };

    // A packet has 4 ms of sound. A device sends them by its own clock, so a timer that comes late on a busy computer sends
    // what is due by then. The limit keeps a burst within the receive buffer of a socket.
    const startedAt = performance.now();
    let sent = 0;
    const sendDuePackets = () => {
      const due = Math.floor((performance.now() - startedAt) / 4) + 1;
      for (let burst = 0; sent < due && burst < 50; burst += 1) {
        sendAudioPacket();
        sent += 1;
      }
    };
    sendDuePackets();
    runtime.interval = setInterval(sendDuePackets, 4);
  }

  const server = createServer(async (req, res) => {
    const { method, url } = req;

    if (!method || !url) {
      res.statusCode = 400;
      res.end();
      return;
    }

    // Track last request metadata
    state.lastRequest = { method, url, headers: req.headers };

    state.inFlight += 1;
    state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
    if (state.requestOrder.length < 10_000) state.requestOrder.push(`${method} ${url}`);
    let released = false;
    const releaseInFlight = () => {
      if (!released) {
        released = true;
        state.inFlight -= 1;
      }
    };
    res.once("close", releaseInFlight);
    if (state.responseDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, state.responseDelayMs));
    }

    // Opt-in fault injection for stress tests (scripts/stress-mcp.mjs). Off unless
    // options.faults or state.faults is set; each rate is a probability per request.
    const faults = state.faults;
    if (faults) {
      if (faults.delayMs > 0 || faults.delayJitterMs > 0) {
        const delay = (faults.delayMs ?? 0) + Math.floor(Math.random() * (faults.delayJitterMs ?? 0));
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      const roll = Math.random();
      let edge = 0;
      const pick = (rate) => {
        edge += rate ?? 0;
        return roll < edge;
      };
      if (pick(faults.hangupRate)) {
        state.faultCounts.hangup += 1;
        req.socket.destroy();
        return;
      }
      if (pick(faults.errorRate)) {
        state.faultCounts.error += 1;
        for await (const _chunk of req) { /* discard */ }
        sendJson(res, { message: "Injected fault", errors: ["injected 503"] }, 503);
        return;
      }
      if (pick(faults.truncateRate)) {
        state.faultCounts.truncate += 1;
        for await (const _chunk of req) { /* discard */ }
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "200" });
        res.write('{"result":"ok","da');
        setTimeout(() => req.socket.destroy(), 5);
        return;
      }
      if (pick(faults.stallRate)) {
        state.faultCounts.stall += 1;
        // Never answer; the client must time out. The socket closes when the client gives up.
        return;
      }
    }

    if (method === "GET" && url === "/openapi.yaml") {
      if (state.networkPassword && req.headers["x-password"] !== state.networkPassword) {
        sendJson(res, { errors: ["Forbidden."] }, 403);
      } else {
        res.writeHead(200, { "Content-Type": "application/yaml" });
        res.end("# Mock specification\nopenapi: '3.1.0'\ninfo:\n  title: Mock API\n  version: 0.1\npaths: {}\n");
      }
      return;
    }

    // Firmware (routes.cc execute_api_v1): a matched route with a missing or wrong password answers 403
    // {"errors":["Forbidden."]}; an unmatched request is not checked and falls through to 404.
    if (state.networkPassword && req.headers["x-password"] !== state.networkPassword && matchesFirmwareRoute(method, url)) {
      sendJson(res, { errors: ["Forbidden."] }, 403);
      return;
    }

    // Test hook: simulate real firmware soft-failures, which answer HTTP 200
    // with a non-empty `errors` array rather than a non-2xx status. Consumed
    // once so a single forced failure does not leak into later requests.
    if (state.forcedErrors && (!state.forcedErrorsUrlMatch || url.includes(state.forcedErrorsUrlMatch))) {
      const errors = state.forcedErrors;
      state.forcedErrors = null;
      state.forcedErrorsUrlMatch = null;
      // Drain any request body so an unread upload cannot corrupt a reused
      // keep-alive connection's framing.
      for await (const _chunk of req) { /* discard */ }
      sendJson(res, { result: "error", errors });
      return;
    }

    if (method === "GET" && (url === "/" || url.startsWith("/?"))) {
      sendJson(res, { status: "ok", host: "mock" });
      return;
    }

    if (method === "GET" && url === "/v1/version") {
      sendJson(res, { version: "0.1" });
      return;
    }

    if (method === "GET" && url === "/v1/info") {
      sendJson(res, { ...profile.info });
      return;
    }

    if (method === "GET" && url === "/v1/drives") {
      // Firmware shape (route_drives.cc drive_info, IecInterface::info): a list
      // of single-key objects. Power is `enabled`; the mounted image is split
      // into its directory (image_path) and file name (image_file). The soft
      // IEC drive is listed as "IEC Drive" although its route id is softiec,
      // and the printer is listed but is not a drive.
      const splitImage = (image) => {
        if (!image) return { image_file: "", image_path: "" };
        const slash = image.lastIndexOf("/");
        return { image_file: image.slice(slash + 1), image_path: slash > 0 ? image.slice(0, slash) : "/" };
      };
      const drives = ["a", "b"].map((driveId) => {
        const driveState = state.drives[driveId];
        return {
          [driveId]: {
            enabled: driveState.power !== "off",
            bus_id: driveState.busId,
            type: driveState.mode,
            rom: `${driveState.mode}.rom`,
            ...splitImage(driveState.mountedImage?.image),
          },
        };
      });
      drives.push(
        { "IEC Drive": { bus_id: state.drives.softiec.busId, enabled: state.drives.softiec.power !== "off", type: "DOS emulation", last_error: "00, OK, 00, 00", partitions: [{ id: 1, path: "/Temp/" }] } },
        { "Printer Emulation": { bus_id: 4, enabled: false } },
      );
      sendJson(res, { drives });
      return;
    }

    if (method === "PUT" && url === "/v1/machine:pause") {
      state.paused = true;
      state.lastPause = Date.now();
      sendJson(res, { result: "paused" });
      return;
    }

    if (method === "PUT" && url === "/v1/machine:resume") {
      state.paused = false;
      state.lastResume = Date.now();
      sendJson(res, { result: "resumed" });
      return;
    }

    // machine:input is registered on every product (route_input.cc, listed in the U2 Makefiles); the `#else` branches
    // of both handlers answer 501 on cartridges, so that a client is not told "unknown route".
    if (profile.cartridge && /^\/v1\/machine:input(\?|$)/.test(url)) {
      sendJson(res, { errors: ["Keyboard and joystick injection require Ultimate 64-class hardware."] }, 501);
      return;
    }

    // Routes that exist only on the Ultimate 64 family: machine:debugreg (`#if U64` in route_machine.cc) and the
    // stream routes (route_streams.cc is not in the U2 Makefiles). A cartridge profile answers them as unknown routes.
    if (profile.cartridge && (/^\/v1\/machine:debugreg(\?|$)/.test(url) || url.startsWith("/v1/streams/"))) {
      res.statusCode = 404;
      res.end();
      return;
    }

    // GET /v1/help (routes.cc): every command gets the same placeholder page; `command` is required, and the
    // parameter check names the function "none" (C64U 1.2.1).
    if (method === "GET" && (url === "/v1/help" || url.startsWith("/v1/help?"))) {
      if (!new URL(url, "http://mock.local").searchParams.has("command")) {
        sendJson(res, { errors: ["Function none requires parameter command"] }, 400);
        return;
      }
      res.setHeader("Content-Type", "text/html");
      res.end("<html><body><h1>This function provides some help!</h1>\n<p>Help text.</p></body></html>\r\n");
      return;
    }

    // GET machine:heap: free, lowest free and total heap bytes of the Ultimate's CPU.
    if (method === "GET" && url === "/v1/machine:heap") {
      sendJson(res, { free: state.heap.free, min_ever_free: state.heap.minEverFree, total: state.heap.total });
      return;
    }

    // GET machine:measure: the bus measurement block is not in the FPGA builds of the modelled firmware.
    if (method === "GET" && url === "/v1/machine:measure") {
      sendJson(res, { errors: ["The current FPGA build does not support timing measurement of the cartridge bus."] }, 501);
      return;
    }

    if (method === "PUT" && url === "/v1/machine:poweroff") {
      // route_machine.cc poweroff: a cartridge has no power switch and answers 501 (SSRET_NOT_IMPLEMENTED).
      if (profile.cartridge) {
        sendJson(res, { errors: ["This command is not supported on this architecture"] }, 501);
        return;
      }
      state.poweroffs += 1;
      state.lastPoweroff = Date.now();
      sendJson(res, {});
      return;
    }

    if (method === "PUT" && url === "/v1/machine:menu_button") {
      state.menuToggleCount += 1;
      state.menuVisible = !state.menuVisible;
      const target = req.headers["x-target"] ?? null;
      state.lastMenuTarget = target;
      sendJson(res, { result: "menu", target });
      return;
    }

    if (wifiRoutes.handle(method, url, res)) return;

    if (method === "GET" && url === "/v1/machine:menu_screen") {
      // The firmware answers 404 while no Ultimate menu is shown (C64U 1.2.1, recorded in test/fixtures/knowledge/rest).
      if (!state.menuVisible) {
        sendJson(res, { errors: ["Menu screen unavailable."] }, 404);
        return;
      }
      res.setHeader("Content-Type", "application/octet-stream");
      res.end(state.menuScreen);
      return;
    }

    if (method === "GET" && url === "/v1/machine:input") {
      if (state.hangOnMachineInputProbe) {
        // Test hook: never respond, to prove a caller cannot be blocked on
        // this probe (HARD01-031). Deliberately does not call res.end().
        return;
      }
      sendJson(res, state.inputState);
      return;
    }

    if (method === "POST" && url === "/v1/machine:input") {
      const batch = await readJson(req);
      for (const event of batch.events ?? []) {
        if (event.kind === "release_all") {
          state.inputState.keyboard.inputs = [];
          state.inputState.joysticks.forEach((joystick) => { joystick.inputs = []; });
          continue;
        }
        const target = event.kind === "keyboard"
          ? state.inputState.keyboard
          : state.inputState.joysticks.find((joystick) => joystick.port === event.port);
        if (!target) continue;
        const inputs = new Set(target.inputs);
        for (const input of event.inputs ?? []) {
          if (event.transition === "release") inputs.delete(input);
          else if (event.transition === "press") inputs.add(input);
          else if (event.transition === "tap") {
            inputs.add(input);
            inputs.delete(input);
          }
        }
        target.inputs = [...inputs];
      }
      sendJson(res, state.inputState);
      return;
    }

    if (method === "GET" && url === "/v1/machine:debugreg") {
      sendJson(res, { value: state.debugreg ?? "00" });
      return;
    }

    if (method === "PUT" && url.startsWith("/v1/machine:debugreg")) {
      const routeUrl = new URL(url, "http://mock.local");
      const value = (routeUrl.searchParams.get("value") ?? "00").toUpperCase();
      state.debugreg = value;
      sendJson(res, { value });
      return;
    }

    // PUT runners with `file` open the file on the device first; a missing file is 404 "Cannot open file"
    // (C64U 1.2.1, recorded in test/fixtures/knowledge/rest). Files that exist: state.deviceFiles.
    const runnerFileRoute = /^\/v1\/runners:(run_prg|load_prg|run_crt|sidplay|modplay)\?/.exec(url);
    if (method === "PUT" && runnerFileRoute) {
      const file = new URL(url, "http://mock.local").searchParams.get("file");
      if (file !== null && !state.deviceFiles.some((f) => f.toLowerCase() === file.toLowerCase())) {
        sendJson(res, { errors: ["Cannot open file"] }, 404);
        return;
      }
      if (runnerFileRoute[1] === "run_prg" || runnerFileRoute[1] === "load_prg") {
        state.lastPrgFile = { action: runnerFileRoute[1], file };
        if (runnerFileRoute[1] === "run_prg") state.runCount += 1;
        else state.loadCount += 1;
        sendJson(res, {});
        return;
      }
    }

    if (method === "POST" && url === "/v1/runners:run_prg") {
      const chunks = [];
      for await (const chunk of req) {
        chunks.push(chunk);
      }

      const prg = Buffer.concat(chunks);
      state.lastPrg = prg;
      state.runCount += 1;

      sendJson(res, { result: "ok", bytes: prg.length });
      return;
    }

    if (url === "/v1/runners:run_crt" || url.startsWith("/v1/runners:run_crt?")) {
      const routeUrl = new URL(url, "http://mock.local");
      if (method === "PUT") {
        state.lastCrtFile = routeUrl.searchParams.get("file") ?? "";
        state.crtCount = (state.crtCount ?? 0) + 1;
        sendJson(res, { result: "run_crt", file: state.lastCrtFile });
        return;
      }
      if (method === "POST") {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        const contentType = String(req.headers["content-type"] ?? "");
        // Like the firmware, the cartridge is the first file part of a multipart upload.
        const parts = contentType.startsWith("multipart/form-data")
          ? [...(await new Response(body, { headers: { "content-type": contentType } }).formData()).values()]
          : null;
        if (parts && (parts.length === 0 || parts.some((part) => typeof part === "string"))) {
          sendJson(res, { errors: ["Upload of file failed."] }, 400);
          return;
        }
        const crt = parts ? Buffer.from(await parts[0].arrayBuffer()) : body;
        state.lastCrt = { name: parts ? parts[0].name : null, bytes: crt.length, crt };
        state.crtCount = (state.crtCount ?? 0) + 1;
        sendJson(res, { result: "run_crt", bytes: crt.length });
        return;
      }
    }

    if (method === "POST" && url === "/v1/runners:load_prg") {
      const chunks = [];
      for await (const chunk of req) {
        chunks.push(chunk);
      }

      const prg = Buffer.concat(chunks);
      state.lastLoadedPrg = prg;
      state.loadCount += 1;

      // Mirror Ultimate 64 firmware (c64_subsys.cc load_file_dma @8094c1661): the PRG body is placed at its
      // embedded load address without starting it, and VARTAB/ARYTAB/STREND are set to the end address.
      if (prg.length >= 2) {
        const loadAddress = prg.readUInt16LE(0);
        const body = prg.subarray(2);
        state.memory.set(body.subarray(0, 0x10000 - loadAddress), loadAddress);
        const endAddress = Math.min(0xffff, loadAddress + body.length);
        for (const pointer of [0x2d, 0x2f, 0x31]) {
          state.memory[pointer] = endAddress & 0xff;
          state.memory[pointer + 1] = endAddress >> 8;
        }
        // Also from load_file_dma: end address in $AE/$AF, load status $40, FRESPC $35/$36 = $A000.
        state.memory[0xae] = endAddress & 0xff;
        state.memory[0xaf] = endAddress >> 8;
        state.memory[0x90] = 0x40;
        state.memory[0x35] = 0x00;
        state.memory[0x36] = 0xa0;
        // The relink is not part of the DMA load: the boot-cart runner does it (`jsr $a533`, bootcrt.tas:598) because
        // load_prg runs RUNCODE_DMALOAD; only the exit-to-BASIC runner skips it (patched to BIT through $2C).
        relinkBasicProgram(state.memory);
      }

      sendJson(res, { result: "ok", bytes: prg.length });
      return;
    }

    if (url.startsWith("/v1/runners:sidplay")) {
      let routeUrl;
      try {
        routeUrl = new URL(url, "http://mock.local");
      } catch {
        routeUrl = null;
      }

      if (routeUrl) {
        const songnrParam = routeUrl.searchParams.get("songnr");
        const songnr = songnrParam === null ? null : Number.parseInt(songnrParam, 10);

        if (method === "PUT") {
          const file = routeUrl.searchParams.get("file") ?? "";
          state.sidplayCount += 1;
          state.lastSidplay = { file, songnr };
          sendJson(res, { result: "sidplay", file, songnr });
          return;
        }

        if (method === "POST") {
          const chunks = [];
          for await (const chunk of req) {
            chunks.push(chunk);
          }

          const attachment = Buffer.concat(chunks);
          // Like the firmware, a multipart upload is a list of files in part
          // order: the SID first, optional song lengths second. A text field
          // (for example a JSON-serialised Buffer) is not a SID upload.
          const contentType = String(req.headers["content-type"] ?? "");
          const files = contentType.startsWith("multipart/form-data")
            ? [...(await new Response(attachment, { headers: { "content-type": contentType } }).formData()).values()]
            : null;
          if (files && (files.length === 0 || files.some((part) => typeof part === "string"))) {
            sendJson(res, { errors: ["Upload of file failed."] }, 400);
            return;
          }
          const sid = files ? Buffer.from(await files[0].arrayBuffer()) : attachment;
          const songlengths = files?.[1] ? Buffer.from(await files[1].arrayBuffer()) : null;
          state.sidAttachmentCount += 1;
          state.lastSidAttachment = { songnr, bytes: sid.length, sid, songlengths };
          sendJson(res, { result: "sidplay_attachment", bytes: sid.length, songnr });
          return;
        }
      }
    }

    if (url.startsWith("/v1/runners:modplay")) {
      let routeUrl;
      try {
        routeUrl = new URL(url, "http://mock.local");
      } catch {
        routeUrl = null;
      }

      if (routeUrl) {
        if (method === "PUT") {
          const file = routeUrl.searchParams.get("file") ?? "";
          state.modplayCount += 1;
          state.lastModplay = { file };
          sendJson(res, { result: "modplay", file });
          return;
        }

        if (method === "POST") {
          const chunks = [];
          for await (const chunk of req) {
            chunks.push(chunk);
          }

          const attachment = Buffer.concat(chunks);
          state.modplayCount += 1;
          state.lastModplay = { file: null, bytes: attachment.length };
          sendJson(res, { result: "modplay_attachment", bytes: attachment.length });
          return;
        }
      }
    }

    if (method === "GET" && url.startsWith("/v1/machine:readmem")) {
      const routeUrl = new URL(url, "http://mock.local");
      const addressValue = routeUrl.searchParams.get("address");
      const lengthValue = routeUrl.searchParams.get("length") ?? "256";
      // Same checks and texts as the firmware (route_machine.cc readmem; recorded in test/fixtures/knowledge/rest).
      if (addressValue === null) {
        sendJson(res, { errors: ["Function readmem requires parameter address"] }, 400);
        return;
      }
      const address = parseFirmwareAddress(addressValue) ?? Number.NaN;
      if (!Number.isFinite(address)) {
        sendJson(res, { errors: ["Invalid address"] }, 400);
        return;
      }
      const length = Math.max(0, parseNumeric(lengthValue, 10));
      if (!(length >= 1 && length <= 65536)) {
        sendJson(res, { errors: ["Invalid length"] }, 400);
        return;
      }
      if (address + length > 65536) {
        sendJson(res, { errors: ["Memory read exceeds location $FFFF"] }, 400);
        return;
      }
      const bytes = Uint8Array.from(readMemoryWithHeartbeat(state, address, length));
      // SID registers $D400-$D418 are write-only; the Ultimate 64 reads them as $00. The unused VIC registers
      // $D02F-$D03F read $FF (U64 3.15a and C64U 1.2.1, recorded in test/fixtures/knowledge/rest).
      for (let i = 0; i < bytes.length; i += 1) {
        const target = address + i;
        if (target >= 0xd400 && target <= 0xd418) bytes[i] = 0;
        if (target >= 0xd02f && target <= 0xd03f) bytes[i] = 0xff;
      }
      // The firmware answers with the raw bytes whatever the Accept header says.
      res.setHeader("Content-Type", "application/octet-stream");
      res.end(Buffer.from(bytes));
      return;
    }

    if (method === "PUT" && url === "/v1/machine:reset") {
      state.resets += 1;
      sendJson(res, { result: "reset" });
      return;
    }

    if (method === "PUT" && url === "/v1/machine:reboot") {
      state.reboots += 1;
      sendJson(res, { result: "reboot" });
      return;
    }

    if (method === "PUT" && url.startsWith("/v1/machine:writemem")) {
      const routeUrl = new URL(url, "http://mock.local");
      // Firmware order (route_machine.cc writemem, texts recorded on C64U 1.2.1): required parameters, the address
      // (hex digits only), then the data.
      const addressValue = routeUrl.searchParams.get("address");
      const dataValue = routeUrl.searchParams.get("data");
      if (addressValue === null || dataValue === null) {
        sendJson(res, { errors: [`Function writemem requires parameter ${addressValue === null ? "address" : "data"}`] }, 400);
        return;
      }
      const address = parseFirmwareAddress(addressValue);
      if (address === null) {
        sendJson(res, { errors: ["Invalid address"] }, 400);
        return;
      }
      const rawData = dataValue.trim();
      if (rawData === "") {
        sendJson(res, { errors: ["Use this API call to write at least one byte!"] }, 400);
        return;
      }
      // Like the firmware: the first character that is not a hex digit is reported by position.
      const badChar = rawData.search(/[^0-9a-fA-F]/);
      if (badChar >= 0) {
        sendJson(res, { errors: [`Invalid char '${rawData[badChar]}' at position ${badChar}.`] }, 400);
        return;
      }
      const bytes = Buffer.from(normaliseHexString(rawData), "hex");
      // Firmware 3.15a (Ultimate 64 Elite, 2026-11-20): PUT takes at most 128 bytes and writes nothing beyond that.
      if (bytes.length > 128) {
        sendJson(res, { errors: ["Maximum length of 128 bytes exceeded. Consider using POST method with attachment."] }, 400);
        return;
      }
      if (address + bytes.length > 0x10000) {
        sendJson(res, { errors: ["Memory write exceeds location $FFFF"] }, 400);
        return;
      }

      state.memory.set(bytes, address);
      state.lastWrite = { address, bytes };
      state.writeLog.push({ address, bytes: Buffer.from(bytes) });
      cancelHeartbeatOnWrite(state, address, bytes.length);
      simulateKeyboardDrain(state, address);

      sendJson(res, { address: writtenRange(address, bytes.length) });
      return;
    }

    if (method === "POST" && url.startsWith("/v1/machine:writemem")) {
      const routeUrl = new URL(url, "http://mock.local");
      const addressValue = routeUrl.searchParams.get("address");
      if (addressValue === null) {
        sendJson(res, { errors: ["Function writemem requires parameter address"] }, 400);
        return;
      }
      const address = parseFirmwareAddress(addressValue);
      if (address === null) {
        sendJson(res, { errors: ["Invalid address"] }, 400);
        return;
      }

      const chunks = [];
      for await (const chunk of req) {
        chunks.push(chunk);
      }
      let bytes = Buffer.concat(chunks);
      // Firmware 3.15a (Ultimate 64 Elite, 2026-11-20): a body that runs past $FFFF is refused with 400,
      // except at $0000, where 65537 bytes were answered with 200 and only $0000-$FFFF was written.
      if (address + bytes.length > 0x10000) {
        if (address !== 0) {
          sendJson(res, { errors: ["Memory write exceeds location $FFFF"] }, 400);
          return;
        }
        bytes = bytes.subarray(0, 0x10000);
      }

      state.memory.set(bytes, address);
      state.lastWrite = { address, bytes };
      state.writeLog.push({ address, bytes: Buffer.from(bytes) });
      cancelHeartbeatOnWrite(state, address, bytes.length);
      simulateKeyboardDrain(state, address);

      sendJson(res, { address: writtenRange(address, bytes.length) });
      return;
    }

    if (method === "GET" && url === "/v1/configs") {
      sendJson(res, { categories: Object.keys(state.configs), configs: state.configs });
      return;
    }

    if (method === "POST" && url === "/v1/configs") {
      const payload = await readJson(req);
      state.configWrites.push(payload);
      // Like firmware 3.15a, refuse the whole request with 403 when it touches a read-only category.
      const refused = payload && typeof payload === "object"
        ? Object.keys(payload).find((category) => state.forbiddenConfigCategories.includes(category))
        : undefined;
      if (refused !== undefined) {
        sendJson(res, { errors: [`Forbidden: ${refused}`] }, 403);
        return;
      }
      // apply_config of route_configs.cc: every category and item is tried; an unknown name, a value that is not a
      // literal or a rejected value adds an error and the rest is still applied; any error makes the answer 400.
      // Measured on the C64U 1.2.1 (rest-conformance ULT-092 check).
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        sendJson(res, { errors: ["Root is not an object."] }, 400);
        return;
      }
      const errors = [];
      for (const [requested, items] of Object.entries(payload)) {
        const category = findCategoryExact(requested);
        if (category === undefined) {
          errors.push(`'${requested}' is not a valid configuration category name.`);
          continue;
        }
        if (!items || typeof items !== "object" || Array.isArray(items)) {
          errors.push(`Element '${requested}' should be an object.`);
          continue;
        }
        for (const [requestedItem, value] of Object.entries(items)) {
          const item = findItemExact(category, requestedItem);
          if (item === undefined) {
            errors.push(`'${requestedItem}' is not a valid item name in category '${category}'.`);
          } else if (value !== null && typeof value === "object") {
            errors.push(`Value given for '${requestedItem}' should be a literal.`);
          } else if (typeof value === "boolean") {
            errors.push(`Value given for '${requestedItem}' cannot be of type boolean.`);
          } else {
            const error = setConfigItem(category, item, String(value));
            if (error) errors.push(error);
          }
        }
      }
      state.lastConfigAction = { action: "batch_update", payload };
      if (errors.length > 0) {
        sendJson(res, { errors }, 400);
        return;
      }
      sendJson(res, { result: "batch_update", categories: Object.keys(payload ?? {}) });
      return;
    }

    if (url.startsWith("/v1/configs:")) {
      const routeUrl = new URL(url, "http://mock.local");
      const action = routeUrl.pathname.slice("/v1/configs:".length);

      if (method === "PUT" && action === "load_from_flash") {
        if (state.flashSnapshot) {
          state.configs = JSON.parse(JSON.stringify(state.flashSnapshot));
        }
        state.lastConfigAction = { action: "load_from_flash" };
        sendJson(res, { result: "loaded", restored: Boolean(state.flashSnapshot) });
        return;
      }

      if (method === "PUT" && action === "save_to_flash") {
        state.flashSnapshot = JSON.parse(JSON.stringify(state.configs));
        state.lastConfigAction = { action: "save_to_flash" };
        sendJson(res, { result: "saved" });
        return;
      }

      if (method === "PUT" && action === "reset_to_default") {
        state.configs = createDefaultConfigs(profile);
        state.lastConfigAction = { action: "reset_to_default" };
        sendJson(res, { result: "reset" });
        return;
      }
    }

    const categoryFlashRoute = /^\/v1\/configs\/([^/:]+):(load_from_flash|save_to_flash|reset_to_default)(?:\?|$)/.exec(url);
    if (categoryFlashRoute && method === "PUT") {
      const requested = decodeURIComponent(categoryFlashRoute[1]);
      const action = categoryFlashRoute[2];
      const category = Object.keys(state.configs).find((name) => name.toLowerCase() === requested.toLowerCase());
      if (!category) {
        sendJson(res, { errors: [`Category ${requested} not found`] }, 404);
        return;
      }
      const clone = (value) => JSON.parse(JSON.stringify(value));
      if (action === "load_from_flash") {
        if (state.flashSnapshot?.[category]) state.configs[category] = clone(state.flashSnapshot[category]);
      } else if (action === "save_to_flash") {
        state.flashSnapshot = state.flashSnapshot ?? {};
        state.flashSnapshot[category] = clone(state.configs[category]);
      } else {
        state.configs[category] = clone(createDefaultConfigs(profile)[category] ?? {});
      }
      state.lastConfigAction = { action, category };
      sendJson(res, { result: action, category });
      return;
    }

    if (url.startsWith("/v1/configs/")) {
      // Segments of the raw request path: new URL() would remove "." and ".." (also as %2E%2E), which the firmware does
      // not do. "configs/%2E%2E" is the category ".." and answers 404 "No configuration category matches '..'."
      // (C64U 1.2.1, raw request 2026-12-04; U64 measured 2026-11-20, data/ultimate/hardware.md ULT-089).
      const routeUrl = new URL(url, "http://mock.local");
      const segments = url.split("?")[0].split("/").filter(Boolean).slice(2).map((segment) => decodeURIComponent(segment)); // remove v1 + configs

      // Category and item names are patterns (firmwarePatternMatch, route_configs.cc). GET answers for every matching
      // category; PUT takes the first matching category and its first matching item and answers 404 when either is
      // missing, without creating state. Measured on the C64U 1.2.1 (rest-conformance definitions configs-wildcard-*
      // and configs-put-unknown-*).
      const matchingCategories = (pattern) => Object.keys(state.configs).filter((c) => firmwarePatternMatch(pattern, c));
      const noCategory = (name) => sendJson(res, { errors: [`No configuration category matches '${name}'.`] }, 404);

      if (segments.length === 1) {
        const [requested] = segments;

        if (method === "GET") {
          const categories = matchingCategories(requested);
          if (categories.length === 0) {
            noCategory(requested);
            return;
          }
          sendJson(res, Object.fromEntries(categories.map((c) => [c, { ...state.configs[c] }])));
          return;
        }
      }

      if (segments.length === 2) {
        const [requested, item] = segments;
        if (method === "GET") {
          const categories = matchingCategories(requested);
          if (categories.length === 0) {
            noCategory(requested);
            return;
          }
          // Firmware: { "<category>": { "<item>": { current, values | min, max, format, default } } } for every matching
          // item; a matching category without a matching item gives an empty object, with status 200.
          sendJson(res, Object.fromEntries(categories.map((c) => [c, Object.fromEntries(Object.keys(state.configs[c])
            .filter((name) => firmwarePatternMatch(item, name))
            .map((name) => [name, { current: state.configs[c][name], ...(itemMeta[c]?.[name] ?? {}) }]))])));
          return;
        }

        if (method === "PUT") {
          const queryValue = routeUrl.searchParams.get("value");
          const body = await readJson(req);
          const value = String(queryValue ?? body?.value ?? "");
          const [category] = matchingCategories(requested);
          if (category === undefined) {
            sendJson(res, { errors: [`There is no config category that matches '${requested}'`] }, 404);
            return;
          }
          const itemName = Object.keys(state.configs[category]).find((name) => firmwarePatternMatch(item, name));
          if (itemName === undefined) {
            sendJson(res, { errors: [`Item '${item}' not found in this configuration category [${category}].`] }, 404);
            return;
          }
          const error = setConfigItem(category, itemName, value);
          if (error) {
            sendJson(res, { errors: [error] }, 400);
            return;
          }
          state.lastConfigAction = { action: "set", category, item: itemName, value: String(state.configs[category][itemName]) };
          sendJson(res, {});
          return;
        }
      }
    }

    if (url.startsWith("/v1/streams/")) {
      const routeUrl = new URL(url, "http://mock.local");
      const match = /^\/v1\/streams\/([^:]+):(start|stop)$/.exec(routeUrl.pathname);
      if (match) {
        const stream = decodeURIComponent(match[1]);
        const action = match[2];
        if (!state.streams[stream]) {
          state.streams[stream] = { active: false, target: null };
        }

        if (action === "start" && method === "PUT") {
          // Firmware order (route_streams.cc, API_CALL parameter list): unknown parameters, the required `ip`,
          // then the stream name; texts recorded in test/fixtures/knowledge/rest.
          const unknownParameter = [...routeUrl.searchParams.keys()].find((k) => !profile.streamParameters.includes(k));
          if (unknownParameter !== undefined) {
            sendJson(res, { errors: [`Function start does not have parameter ${unknownParameter}`] }, 400);
            return;
          }
          const target = routeUrl.searchParams.get("ip");
          if (target === null) {
            sendJson(res, { errors: ["Function start requires parameter ip"] }, 400);
            return;
          }
          if (!["video", "audio", "debug"].includes(stream.toLowerCase())) {
            sendJson(res, { errors: [`Unrecognized stream name '${stream}'`] }, 404);
            return;
          }
          // Where the firmware has `palette`: 0 or 1, video only, checked before the host is resolved.
          const palette = routeUrl.searchParams.get("palette");
          if (palette !== null && (stream.toLowerCase() !== "video" || !["0", "1"].includes(palette))) {
            sendJson(res, { errors: ["Palette must be 0 or 1 and is only valid for the video stream"] }, 400);
            return;
          }
          // The firmware resolves a host name before it starts the stream; a name that does not resolve is 404.
          const host = parseStreamTarget(target, 0).host;
          let address = host;
          if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
            address = await dnsLookup(host, { family: 4 }).then((found) => found.address, () => null);
            if (!address) {
              sendJson(res, { errors: ["Network Host Resolve Error"] }, 404);
              return;
            }
          }
          const neighborReady = typeof state.streamNeighborReady === "function" ? state.streamNeighborReady(target) : state.streamNeighborReady;
          if (!neighborReady || state.streamHostResolveFailures > 0) {
            if (state.streamHostResolveFailures > 0) state.streamHostResolveFailures -= 1;
            state.streamActionLog.push({ action: "start-rejected", stream, target });
            sendJson(res, { errors: ["Network Host Resolve Error"] }, 404);
            return;
          }
          state.streams[stream] = { active: true, target, address, packetsSent: 0 };
          // Video and debug share hardware on the wire: the start of one ends the other.
          const partner = { video: "debug", debug: "video" }[stream];
          if (partner && state.streams[partner]?.active) {
            stopStreamEmitter(partner);
            state.streams[partner] = { ...state.streams[partner], active: false, target: null };
          }
          state.lastStreamAction = { action: "start", stream, target };
          state.streamActionLog.push({ action: "start", stream, target });
          startStreamEmitter(stream, target);
          if (state.streamStartResponseDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, state.streamStartResponseDelayMs));
          }
          sendJson(res, { result: "started", stream, target });
          return;
        }

        if (action === "stop" && method === "PUT") {
          stopStreamEmitter(stream);
          state.streams[stream] = { active: false, target: null, packetsSent: state.streams[stream]?.packetsSent ?? 0 };
          state.lastStreamAction = { action: "stop", stream };
          state.streamActionLog.push({ action: "stop", stream });
          sendJson(res, { result: "stopped", stream });
          return;
        }
      }
    }

    if (url.startsWith("/v1/drives/")) {
      let routeUrl;
      try {
        routeUrl = new URL(url, "http://mock.local");
      } catch {
        routeUrl = null;
      }
      if (routeUrl) {
        const match = /^\/v1\/drives\/([^:]+):(mount|remove|reset|on|off|load_rom|set_mode)$/.exec(routeUrl.pathname);
        if (match) {
          const driveId = decodeURIComponent(match[1]).toLowerCase();
          const action = match[2];
          if (!Object.hasOwn(FIRMWARE_DRIVE_BUS_IDS, driveId)) {
            sendJson(res, { errors: [`Invalid Drive '${decodeURIComponent(match[1])}'`] }, 400);
            return;
          }
          const driveState = ensureDriveState(driveId);

          const respond = (payload) => {
            sendJson(res, payload);
          };

          state.lastDriveOperation = {
            action,
            drive: driveId,
            params: Object.fromEntries(routeUrl.searchParams.entries()),
            method,
          };

          if (action === "mount" && method === "PUT") {
            const image = routeUrl.searchParams.get("image") ?? "";
            const type = routeUrl.searchParams.get("type") ?? null;
            const mode = routeUrl.searchParams.get("mode") ?? null;
            driveState.mountedImage = {
              image,
              type,
              mode,
            };
            respond({ result: "mounted", drive: driveId, image, type, mode });
            return;
          }

          if (action === "mount" && method === "POST") {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const body = Buffer.concat(chunks);
            const contentType = String(req.headers["content-type"] ?? "");
            const parts = contentType.startsWith("multipart/form-data")
              ? [...(await new Response(body, { headers: { "content-type": contentType } }).formData()).values()]
              : null;
            if (!parts || parts.length === 0 || parts.some((part) => typeof part === "string")) {
              sendJson(res, { errors: ["Upload of file failed."] }, 400);
              return;
            }
            const bytes = Buffer.from(await parts[0].arrayBuffer());
            const type = routeUrl.searchParams.get("type") ?? null;
            const mode = routeUrl.searchParams.get("mode") ?? null;
            driveState.mountedImage = { image: parts[0].name, type, mode, bytes: bytes.length };
            state.lastMountUpload = { drive: driveId, name: parts[0].name, type, mode, bytes: bytes.length, image: bytes };
            respond({ result: "mounted", drive: driveId, image: parts[0].name, type, mode });
            return;
          }

          if (action === "remove" && method === "PUT") {
            driveState.mountedImage = null;
            respond({ result: "removed", drive: driveId });
            return;
          }

          if (action === "reset" && method === "PUT") {
            driveState.resetCount += 1;
            respond({ result: "reset", drive: driveId, count: driveState.resetCount });
            return;
          }

          if (action === "on" && method === "PUT") {
            driveState.power = "on";
            respond({ result: "power_on", drive: driveId });
            return;
          }

          if (action === "off" && method === "PUT") {
            driveState.power = "off";
            respond({ result: "power_off", drive: driveId });
            return;
          }

          if (action === "load_rom" && (method === "PUT" || method === "POST")) {
            const file = routeUrl.searchParams.get("file") ?? "";
            driveState.lastRom = file;
            respond({ result: "rom_loaded", drive: driveId, file });
            return;
          }

          if (action === "set_mode" && method === "PUT") {
            const mode = routeUrl.searchParams.get("mode") ?? "1541";
            driveState.mode = mode;
            respond({ result: "mode_set", drive: driveId, mode });
            return;
          }
        }
      }
    }

    if (url.startsWith("/v1/files/")) {
      let routeUrl;
      try {
        routeUrl = new URL(url, "http://mock.local");
      } catch {
        routeUrl = null;
      }
      if (routeUrl) {
        const match = /^\/v1\/files\/([^:]+):(info|create_d64|create_d71|create_d81|create_dnp)$/.exec(routeUrl.pathname);
        if (match) {
          const encodedPath = match[1];
          const action = match[2];
          const decodedPath = decodeURIComponent(encodedPath);

          const respond = (payload) => {
            sendJson(res, payload);
          };

          if (action === "info" && method === "GET") {
            state.lastFileInfo = decodedPath;
            const created = state.createdImages.find((image) => image.path.toLowerCase() === decodedPath.toLowerCase() && image.size !== undefined);
            if (created) {
              const filename = created.path.slice(created.path.lastIndexOf("/") + 1);
              respond({ files: { path: created.path.replace(/^\/+/, ""), filename, size: created.size, extension: filename.split(".").pop().toUpperCase() } });
              return;
            }
            const hit = firmwareFileMatch(decodedPath);
            if (!hit) {
              // A directory that does not exist is reported as such (C64U 1.2.1); a missing file in an existing one as NOT FOUND.
              const dir = decodedPath.slice(0, decodedPath.lastIndexOf("/"));
              const dirExists = MOCK_FIRMWARE_FILES.some((f) => f.slice(0, f.lastIndexOf("/")).toLowerCase() === dir.toLowerCase());
              sendJson(res, { errors: [dirExists ? "NOT FOUND" : "PATH DOESN'T EXIST"] }, 404);
              return;
            }
            const filename = hit.slice(hit.lastIndexOf("/") + 1);
            respond({ files: { path: decodedPath, filename, size: 4096, extension: filename.split(".").pop().toLowerCase() }, errors: [] });
            return;
          }

          // The firmware never overwrites: creating an image at an existing path is HTTP 500 with FILE EXISTS.
          if (action.startsWith("create_") && method === "PUT"
            && (state.createdImages.some((image) => image.path === decodedPath) || (state.existingFiles ?? []).includes(decodedPath))) {
            sendJson(res, { errors: ["FILE EXISTS"] }, 500);
            return;
          }

          // route_files.cc create_*: the answer carries path (as given, without the leading slash), tracks where the
          // format has a choice, diskname (default: the file name without its extension) and bytes_written; the track
          // range is checked before the file is created. Texts recorded on C64U 1.2.1 (test/fixtures/knowledge/rest).
          if (action.startsWith("create_") && method === "PUT") {
            const type = action.slice("create_".length);
            const params = routeUrl.searchParams;
            if (type === "dnp" && !params.has("tracks")) {
              sendJson(res, { errors: ["Function create_dnp requires parameter tracks"] }, 400);
              return;
            }
            const out = { path: decodedPath.replace(/^\/+/, "") };
            const tracks = type === "d64" ? Number.parseInt(params.get("tracks") ?? "35", 10) : type === "d71" ? 70 : type === "dnp" ? Number.parseInt(params.get("tracks") ?? "0", 10) : null;
            if (tracks !== null) out.tracks = tracks;
            const filename = decodedPath.slice(decodedPath.lastIndexOf("/") + 1);
            const diskname = params.get("diskname") ?? filename.replace(/\.[^.]*$/, "");
            if (type !== "dnp") out.diskname = diskname;
            if (type === "d64" && !(tracks >= 35 && tracks <= 41)) {
              sendJson(res, { ...out, errors: ["Track count should be between 35 and 41."] }, 400);
              return;
            }
            if (type === "dnp" && !(tracks >= 1 && tracks <= 255)) {
              sendJson(res, { ...out, errors: ["Invalid number of tracks (1-255)."] }, 400);
              return;
            }
            if (type === "dnp") out.diskname = diskname;
            const size = type === "d64" ? (17 * (tracks - 35) + 683) * 256 : type === "d71" ? 683 * 2 * 256 : type === "d81" ? 3200 * 256 : tracks * 65536;
            out.bytes_written = size;
            state.createdImages.push({ type, path: decodedPath, tracks: tracks ?? undefined, diskname, size });
            respond(out);
            return;
          }
        }
      }
    }

    res.statusCode = 404;
    res.end();
  });

  server.listen(options.port ?? 0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Unable to determine mock server address");
  }

  // A new server may get a port that an earlier, stopped server had. Clients keep a per-URL back-off after a
  // request without a response (src/loggingHttpClient.ts, RequestQueue), so the URL starts without one.
  globalThis[Symbol.for("c64bridge.requestQueues")]?.delete(`http://127.0.0.1:${address.port}`);

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    state,
    async close() {
      if (!server.listening) return;
      stopAllStreams();
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
    reset: resetState,
  };
}

function parseStreamTarget(value, defaultPort) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) {
    return { host: "127.0.0.1", port: defaultPort };
  }
  const separator = trimmed.lastIndexOf(":");
  if (separator <= 0 || separator === trimmed.length - 1) {
    return { host: trimmed, port: defaultPort };
  }
  const host = trimmed.slice(0, separator);
  const port = Number.parseInt(trimmed.slice(separator + 1), 10);
  return {
    host,
    port: Number.isFinite(port) && port > 0 && port <= 65535 ? port : defaultPort,
  };
}

function buildMockVideoFramePackets(frameNumber, sequenceStart) {
  const width = 384;
  const height = 272;
  const linesPerPacket = 4;
  const bytesPerLine = width / 2;
  const packets = [];
  let sequence = sequenceStart & 0xffff;

  for (let line = 0; line < height; line += linesPerPacket) {
    const header = Buffer.alloc(12);
    header.writeUInt16LE(sequence, 0);
    header.writeUInt16LE(frameNumber & 0xffff, 2);
    const isLastPacket = line + linesPerPacket >= height;
    header.writeUInt16LE(isLastPacket ? (line | 0x8000) : line, 4);
    header.writeUInt16LE(width, 6);
    header.writeUInt8(linesPerPacket, 8);
    header.writeUInt8(4, 9);
    header.writeUInt16LE(0, 10);

    const payload = Buffer.alloc(bytesPerLine * linesPerPacket);
    let offset = 0;
    for (let y = 0; y < linesPerPacket; y += 1) {
      const absoluteLine = line + y;
      for (let x = 0; x < width; x += 2) {
        const low = (frameNumber + absoluteLine + x) & 0x0f;
        const high = (frameNumber + absoluteLine + x + 1) & 0x0f;
        payload[offset++] = low | (high << 4);
      }
    }

    packets.push(Buffer.concat([header, payload]));
    sequence = (sequence + 1) & 0xffff;
  }

  return packets;
}

function mockSoundPair(index, signal) {
  // Both channels carry the same sawtooth plus a different constant offset, like the real stream.
  const wave = signal ? Math.sin(2 * Math.PI * signal.frequency * index / signal.sampleRate) : ((index % 256) - 128) * 128;
  const left = signal ? Math.round(wave * signal.amplitude + signal.leftOffset) : wave + 8000;
  const right = signal ? Math.round(wave * signal.amplitude * signal.rightGain + signal.rightOffset) : wave + 5000;
  return [left, right];
}

function buildMockAudioPacket(sequence, sampleIndex, signal = null) {
  const header = Buffer.alloc(2);
  header.writeUInt16LE(sequence & 0xffff, 0);

  const payload = Buffer.alloc(768);
  for (let index = 0; index < 192; index += 1) {
    const [left, right] = mockSoundPair(sampleIndex + index, signal);
    payload.writeInt16LE(left, index * 4);
    payload.writeInt16LE(right, index * 4 + 2);
  }

  return Buffer.concat([header, payload]);
}
