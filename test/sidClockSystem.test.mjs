// The clock that note_on tunes to: the System Mode of the device, which $02A6 does not follow until the next reset.
import test from "#test/runner";
import assert from "#test/assert";
import { C64Client } from "../src/c64Client.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { startMockC64Server } from "../scripts/mockC64Server.mjs";

const noop = () => {};
const logger = { debug: noop, info: noop, warn: noop, error: noop };
const CLOCKS = { PAL: 985_248, NTSC: 1_022_727 };

test("[A:TOOL-742b] A4 is 440 Hz in every System Mode, also when $02A6 holds the flag of another one", async () => {
  const mock = await startMockC64Server();
  try {
    const client = new C64Client(mock.baseUrl);
    const ctx = { client, rag: {}, logger, platform: { id: "c64u", features: [], limitedFeatures: [] }, setPlatform: noop };
    for (const [mode, clock] of [["NTSC", "NTSC"], ["PAL", "PAL"], ["PAL-60", "NTSC"], ["PAL-60/L", "NTSC"], ["NTSC-50", "PAL"], ["NTSC-50/L", "PAL"]]) {
      for (const flag of [1, 0]) {
        mock.state.configs["U64 Specific Settings"]["System Mode"] = mode;
        await client.writeMemory("$02A6", `$0${flag}`);
        const result = await toolRegistry.invoke("c64_sound", { op: "note_on", note: "A4", waveform: "tri" }, ctx);
        assert.equal(result.isError, undefined);
        const written = mock.state.memory;
        const value = written[0xd400] | (written[0xd401] << 8);
        assert.ok(Math.abs((value * CLOCKS[clock]) / 16_777_216 - 440) < 0.05, `${mode}, $02A6 = ${flag}: ${(value * CLOCKS[clock]) / 16_777_216} Hz`);
        assert.match(result.content[0].text, new RegExp(`${clock} timing \\(System Mode ${mode}\\)`));
      }
    }
  } finally {
    await mock.close();
  }
});
