import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countMatches, dynamicAddresses, imageOf, matchCalls, matchInsideCall } from '../scripts/hil/knowledge/sidsourcePlayer.mjs';

// init at $0900: $1000 = A (the song number); play at $0910: $1000 += 1, $1001 = $1000 * 2.
const code = new Uint8Array(0x20);
code.set([0x8d, 0x00, 0x10, 0x60], 0); // STA $1000, RTS
code.set([0xee, 0x00, 0x10, 0xad, 0x00, 0x10, 0x0a, 0x8d, 0x01, 0x10, 0x60], 0x10);
const image = imageOf(code, 0x0900);
image[0x1002] = 0x77; // a byte the player never writes
const spec = { image, init: 0x0900, initA: 2, play: 0x0910, from: 0x1000, to: 0x1004 };

test('the addresses that the player changes are found', () => {
  assert.deepEqual(dynamicAddresses(spec, 5), [0x1000, 0x1001]);
});

test('a snapshot after a whole number of play calls is matched, with the song number as part of the state', () => {
  const dynamic = dynamicAddresses(spec, 40);
  const after = (songA, calls) => Uint8Array.of(songA + calls, 2 * (songA + calls), 0x77, 0);
  assert.deepEqual(matchCalls(spec, after(2, 7), dynamic, { highest: 40 }), { calls: 7, staticEqual: true });
  // The song number is part of the state: bytes of song 5 after 4 calls are the bytes of song 2 after 7 calls.
  assert.equal(matchCalls(spec, after(5, 4), dynamic, { highest: 40 })?.calls, 7);
  assert.equal(matchCalls({ ...spec, initA: 3 }, after(2, 7), dynamic, { highest: 3 }), null);
});

test('a byte outside the dynamic set that differs from the machine is reported', () => {
  const dynamic = dynamicAddresses(spec, 10);
  const snapshot = Uint8Array.of(5, 10, 0x78, 0);
  assert.deepEqual(matchCalls(spec, snapshot, dynamic, { highest: 10 }), { calls: 3, staticEqual: false });
});

test('no match within the searched range gives null', () => {
  const dynamic = dynamicAddresses(spec, 10);
  assert.equal(matchCalls(spec, Uint8Array.of(99, 198, 0x77, 0), dynamic, { highest: 10 }), null);
});

test('a sound effect call after a named play call is part of the emulated state', () => {
  // sfx at $0920: $1002 = A. The effect call follows play call 3.
  const withSfx = Uint8Array.from(image);
  withSfx.set([0x8d, 0x02, 0x10, 0x60], 0x0920);
  const sfxSpec = { ...spec, image: withSfx, sfx: [{ at: 3, call: 0x0920, a: 9 }] };
  const dynamic = dynamicAddresses(sfxSpec, 10);
  assert.deepEqual(dynamic, [0x1000, 0x1001, 0x1002]);
  const snapshot = Uint8Array.of(2 + 5, 14, 9, 0);
  assert.deepEqual(matchCalls(sfxSpec, snapshot, dynamic, { lowest: 5, highest: 5 }), { calls: 5, staticEqual: true });
  // Without the effect call the byte at $1002 stays $77 and differs from the machine.
  assert.deepEqual(matchCalls({ ...sfxSpec, sfx: [] }, snapshot, dynamicAddresses({ ...sfxSpec, sfx: [] }, 10), { lowest: 5, highest: 5 }), { calls: 5, staticEqual: false });
});

test('a snapshot taken inside a play call is matched between two stores', () => {
  const dynamic = dynamicAddresses(spec, 10);
  // Play call 4 has stored $1000 = 6 but not yet $1001 (which still holds 2 * 5 from call 3).
  const inside = Uint8Array.of(6, 10, 0x77, 0);
  assert.equal(matchCalls(spec, inside, dynamic, { highest: 10 }), null);
  assert.deepEqual(matchInsideCall(spec, inside, dynamic, { highest: 10 }), { calls: 3, staticEqual: true });
  // A state that no store sequence reaches is not matched.
  assert.equal(matchInsideCall(spec, Uint8Array.of(6, 99, 0x77, 0), dynamic, { highest: 10 }), null);
});

test('the number of call counts with the same state is counted', () => {
  // A player whose state only changes every call (counter): each count has its own state.
  assert.equal(countMatches(spec, Uint8Array.of(7, 14, 0x77, 0), dynamicAddresses(spec, 20), 20), 1);
  // Restricted to the byte at $1002, which the player never changes, every count 0..20 matches.
  assert.equal(countMatches({ ...spec }, Uint8Array.of(0, 0, 0x77, 0), [0x1002], 20), 21);
});

import { pollCalls, voice3Gates, voice3Silent } from '../scripts/hil/knowledge/sidsourcePlayer.mjs';

test('voice 3 gates come from the emulated image and the poll length from the runs of the gate', () => {
  // play: $D412 = (counter & 4) >> 2 ... a gate that is on for 4 calls and off for 4 calls.
  const code = new Uint8Array(0x40);
  code.set([0xa9, 0x00, 0x8d, 0x00, 0x10, 0x60], 0); // init: counter = 0
  code.set([0xee, 0x00, 0x10, 0xad, 0x00, 0x10, 0x29, 0x04, 0x4a, 0x4a, 0x8d, 0x12, 0xd4, 0x60], 0x10); // play
  const spec = { image: imageOf(code, 0x0900), init: 0x0900, play: 0x0910, from: 0x1000, to: 0x1001 };
  const gates = voice3Gates(spec, 40);
  assert.equal(gates.length, 41);
  assert.equal(gates[0], 0);
  assert.deepEqual([...gates.slice(1, 13)], [0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 1]);
  // Runs of 4 calls start at 4, 12, ... From a start in [2, 6]: start 6 leaves only 2 calls of the first run, so the poll
  // reaches the run at 12 plus 3 calls of margin (12 + 3 - 6 = 9), and 3 more calls of margin in total: 12.
  assert.equal(pollCalls(gates, 2, 6, 3), 12);
  assert.equal(voice3Silent(Uint8Array.of(0, 0, 0), 1), true);
  assert.equal(voice3Silent(Uint8Array.of(0, 0, 1), 1), false);
  assert.equal(pollCalls(Uint8Array.of(0, 0, 0, 0), 0, 1, 2), null);
});
