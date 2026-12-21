// Which memory a VICE access means: a loaded program goes to RAM, the screen is what the VIC-II displays, registers are the
// chips, and the memory tools read what the CPU reads. The mock's `banked` option keeps RAM, I/O and ROM apart.
import test from "#test/runner";
import assert from "#test/assert";
import { ViceBackend } from "../src/device.js";
import { MOCK_ROM_BYTE, startViceMockServer } from "../src/vice/mockServer.js";
import { setPlatform } from "../src/platform.js";

setPlatform("vice");
const RAM = 1, IO = 3;

/** Runs `fn(backend, mock)` against the banked mock; the backend manages no process. */
async function withBankedVice(fn) {
  const mock = await startViceMockServer({ banked: true });
  const backend = new ViceBackend({ host: "127.0.0.1", port: mock.port });
  backend.manageProcess = false;
  try {
    return await fn(backend, mock);
  } finally {
    await ViceBackend.endAllSessions();
    await mock.stop();
  }
}

const bank = (mock, address, length, id) => Array.from({ length }, (_, i) => mock.peek(address + i, id));

/** $CFFE-$E001: one contiguous file whose middle lies under the I/O registers. */
const underIo = Uint8Array.from([0xfe, 0xcf, 0xea, 0xea, ...new Array(0x1000).fill(0x5a), 0xa5, 0xa5]);

for (const [name, load] of [["runPrg", (b) => b.runPrg(underIo)], ["loadPrg", (b) => b.loadPrg(underIo)]]) {
  test(`${name} puts bytes for $D000-$DFFF into RAM and leaves the chip registers alone`, async () => {
    await withBankedVice(async (backend, mock) => {
      const registers = bank(mock, 0xd000, 0x1000, IO);
      assert.equal((await load(backend)).success, true);
      assert.deepEqual(bank(mock, 0xd000, 0x1000, RAM), new Array(0x1000).fill(0x5a));
      assert.deepEqual(bank(mock, 0xe000, 2, RAM), [0xa5, 0xa5]);
      assert.deepEqual(bank(mock, 0xd000, 0x1000, IO), registers);
    });
  });
}

test("a memory write to $D020 still reaches the register, as on an Ultimate", async () => {
  await withBankedVice(async (backend, mock) => {
    await backend.writeMemory(0xd020, Uint8Array.of(2));
    assert.deepEqual([mock.peek(0xd020, IO), mock.peek(0xd020, RAM)], [2, 0]);
    assert.equal((await backend.readMemory(0xe000, 1))[0], MOCK_ROM_BYTE);
  });
});
