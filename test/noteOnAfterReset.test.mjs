import test from "#test/runner";
import assert from "#test/assert";
import { audioModule } from "../src/tools/audio.js";
import { C64Client } from "../src/c64Client.js";

const logger = { debug() {}, info() {}, warn() {}, error() {} };

/** A client on a backend that records writes and whose SID registers a reset or a program start clears. */
function machine(type = "c64u") {
  const registers = new Uint8Array(0x20);
  const volumeWrites = [];
  const cleared = async () => { registers.fill(0); return { success: true }; };
  const facade = {
    type,
    async readMemory(address, length) {
      return Uint8Array.from({ length }, (_, i) => {
        const at = address + i;
        if (at === 0x02a6) return 1;
        // Only the emulator returns the write-only registers.
        return at >= 0xd400 && at < 0xd420 ? (type === "vice" ? registers[at - 0xd400] : 0xff) : 0;
      });
    },
    async writeMemory(address, bytes) {
      if (address <= 0xd418 && address + bytes.length > 0xd418) volumeWrites.push(bytes[0xd418 - address]);
      bytes.forEach((byte, i) => { if (address + i >= 0xd400 && address + i < 0xd420) registers[address + i - 0xd400] = byte; });
    },
    reset: cleared, reboot: cleared, poweroff: cleared, powerCycle: cleared, runPrg: cleared, loadPrg: cleared,
    runPrgFile: cleared, runCrtFile: cleared, sidplayFile: cleared,
  };
  const client = new C64Client("http://127.0.0.1:1");
  client.facadePromise = Promise.resolve(facade);
  const noteOn = () => audioModule.invoke("sid_note_on", { voice: 1, note: "A4" }, { client, logger, platform: { id: type, features: [], limitedFeatures: [] } });
  return { client, facade, registers, volumeWrites, noteOn };
}

const RESTARTS = {
  reset: (client) => client.reset(),
  reboot: (client) => client.reboot(),
  poweroff: (client) => client.poweroff(),
  "run a PRG": (client) => client.runPrg(Buffer.from([1, 8, 0])),
  "load a PRG": (client) => client.loadPrg(Buffer.from([1, 8, 0])),
  "run a PRG file": (client) => client.runPrgFile("/USB0/a.prg"),
  "run a cartridge": (client) => client.runCrtFile("/USB0/a.crt"),
  "play a SID file": (client) => client.sidplayFile("/USB0/a.sid"),
};

for (const type of ["c64u", "vice"]) {
  for (const [name, restart] of Object.entries(RESTARTS)) {
    test(`note_on is audible after: ${name} (${type})`, async () => {
      const { client, registers, noteOn } = machine(type);
      await noteOn();
      assert.equal(registers[0x18] & 0x0f, 15);
      const restarted = await restart(client);
      assert.equal(restarted.success, true, JSON.stringify(restarted));
      assert.equal(registers[0x18], 0, "the machine cleared the volume");
      const reply = await noteOn();
      assert.equal(registers[0x18] & 0x0f, 15);
      assert.match(reply.content[0].text, /Master volume was set to 15/);
    });
  }
}

test("note_on is audible after a power cycle", async () => {
  const { client, registers, noteOn } = machine("vice");
  await noteOn();
  assert.equal((await client.powerCycle()).success, true);
  await noteOn();
  assert.equal(registers[0x18] & 0x0f, 15);
});

test("note_on leaves a volume and filter mode in use alone", async () => {
  const { client, volumeWrites, registers, noteOn } = machine();
  await client.sidSetVolume(9, undefined, { filterMode: 1 });
  await noteOn();
  assert.deepEqual(volumeWrites, [0x19]);
  // a direct write to $D418 counts as well
  await client.writeMemory("$D418", "$25");
  await noteOn();
  assert.equal(registers[0x18], 0x25);
});

test("on VICE note_on reads $D418 and does not disturb the volume and filter of a playing program", async () => {
  const { client, registers, volumeWrites, noteOn } = machine("vice");
  await client.runPrg(Buffer.from([1, 8, 0]));
  registers[0x18] = 0x1c; // the program plays with the low-pass filter at volume 12
  const reply = await noteOn();
  assert.deepEqual(volumeWrites, []);
  assert.doesNotMatch(reply.content[0].text, /Master volume/);
  registers[0x18] = 0x10; // muted: only the volume is raised
  await noteOn();
  assert.equal(registers[0x18], 0x1f);
});

test("on hardware note_on says that it had to set an unknown $D418", async () => {
  const { client, noteOn } = machine();
  await client.runPrg(Buffer.from([1, 8, 0]));
  assert.match((await noteOn()).content[0].text, /set to 15 and the filter modes to off, because \$D418 is write-only/);
  await client.sidSetVolume(0);
  assert.match((await noteOn()).content[0].text, /set to 15 because it was muted/);
});

test("on VICE an unreadable $D418 falls back to the last written value", async () => {
  const { client, facade, volumeWrites, noteOn } = machine("vice");
  await client.sidSetVolume(7);
  facade.readMemory = async () => { throw new Error("the monitor is busy"); };
  await noteOn();
  assert.deepEqual(volumeWrites, [7]);
});
