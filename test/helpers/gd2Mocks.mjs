// Mock backends for the gd2 tests: a c64u REST mock and a VICE monitor mock behind one C64Client.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { C64Client } from "../../src/c64Client.js";
import { clearViceSymbols } from "../../src/tools/translation/symbolRegistry.js";
import { startViceMockServer } from "../../src/vice/mockServer.js";
import { startMockC64Server } from "../../scripts/mockC64Server.mjs";

const logger = { debug() {}, info() {}, warn() {}, error() {} };

export const context = (client, id) => ({
  client, logger, platform: { id, features: [], limitedFeatures: [] }, setPlatform: () => ({ id }),
});

/** Runs `fn(client, vice, c64u)` with a client whose two backends are mock servers; `mode` is C64_MODE. */
export async function withMocks(mode, fn) {
  const c64u = await startMockC64Server();
  const vice = await startViceMockServer({ host: "127.0.0.1", port: 0 });
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-mock-"));
  const config = path.join(directory, "config.json");
  fs.writeFileSync(config, JSON.stringify({ c64u: { baseUrl: c64u.baseUrl }, vice: { host: "127.0.0.1", port: vice.port } }));
  const previous = { C64BRIDGE_CONFIG: process.env.C64BRIDGE_CONFIG, C64_MODE: process.env.C64_MODE };
  Object.assign(process.env, { C64BRIDGE_CONFIG: config, C64_MODE: mode });
  try {
    await fn(new C64Client(c64u.baseUrl, { forceC64uFacade: false }), vice, c64u);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    clearViceSymbols();
    await Promise.all([c64u.close(), vice.stop()]);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
