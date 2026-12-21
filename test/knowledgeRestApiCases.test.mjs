import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openapiPaths, registered } from '../scripts/hil/knowledge/rest-api-lib.mjs';
import { infoFields, routeClasses } from '../scripts/hil/knowledge/cases/rest-api-basics.mjs';
import { IMAGE_BYTES, driveEntry, titleOk } from '../scripts/hil/knowledge/cases/rest-api-files-drives.mjs';
import { counterProgram, hasReady, psidFile } from '../scripts/hil/knowledge/cases/rest-api-memory-runners.mjs';
import { ipForMac, receiver, wifiVerdict } from '../scripts/hil/knowledge/cases/stream-control.mjs';

const YAML = "openapi: 3.1.0\npaths:\n  /v1/configs:\n    get:\n  '/v1/machine:debugreg':\n    get:\n  /v1/version:\ncomponents:\n  /v1/x:\n";

test('openapiPaths reads the paths section only, quoted and unquoted keys', () => {
  assert.deepEqual(openapiPaths(YAML), ['/v1/configs', '/v1/machine:debugreg', '/v1/version']);
  assert.deepEqual(openapiPaths(''), []);
});
test('routeClasses finds Ultimate 64 only routes and register-like paths', () => {
  const u64 = routeClasses(['/v1/machine:debugreg', '/v1/streams/{stream}:start', '/v1/streams/{stream}:stop', '/v1/machine:reset']);
  assert.equal(u64.u64Only.length, 3);
  assert.deepEqual(u64.registerLike, []);
  assert.deepEqual(routeClasses(['/v1/machine:registers']).registerLike, ['/v1/machine:registers']);
  assert.equal(routeClasses(['/v1/version']).u64Only.length, 0);
});
test('infoFields requires core_version on the Ultimate 64 family only', () => {
  const base = { product: 'x', firmware_version: '1', git_commit_hash: 'a', fpga_version: '1', hostname: 'h', unique_id: 'u', ethernet_mac: 'e', wifi_mac: 'w' };
  assert.equal(infoFields({ ...base, core_version: '1.50' }, 'u64').ok, true);
  assert.equal(infoFields(base, 'u64').ok, false);
  assert.equal(infoFields(base, 'u2').ok, true);
  assert.equal(infoFields({ ...base, core_version: '1.50' }, 'u2').ok, false);
  assert.deepEqual(infoFields({ ...base, wifi_mac: undefined, core_version: 'x' }, 'u64').missing.length, 0);
  const { wifi_mac, ...noWifi } = base;
  assert.deepEqual(infoFields({ ...noWifi, core_version: 'x' }, 'u64').missing, ['wifi_mac']);
});
test('titleOk reads the disk name at the header offset of each image type', () => {
  const d64 = Buffer.alloc(IMAGE_BYTES.d64);
  d64.write('KCDISK', 357 * 256 + 0x90, 'latin1');
  assert.equal(titleOk('d64', d64, 'KCDISK'), true);
  assert.equal(titleOk('d64', Buffer.alloc(IMAGE_BYTES.d64), 'KCDISK'), false);
  const d81 = Buffer.alloc(IMAGE_BYTES.d81);
  d81.write('KCDISK', 1560 * 256 + 4, 'latin1');
  assert.equal(titleOk('d81', d81, 'KCDISK'), true);
  assert.equal(titleOk('d81', d64, 'KCDISK'), false);
  const dnp = Buffer.alloc(IMAGE_BYTES.dnp);
  dnp.write('KCDISK', 20, 'latin1');
  assert.equal(titleOk('dnp', dnp, 'KCDISK'), true);
  assert.equal(titleOk('dnp', null, 'KCDISK'), false);
  assert.equal(IMAGE_BYTES.d81, 3200 * 256);
});
test('driveEntry picks the drive by key', () => {
  const list = [{ a: { enabled: true } }, { b: { enabled: false } }];
  assert.equal(driveEntry(list, 'b').enabled, false);
  assert.equal(driveEntry(list, 'x'), undefined);
});
test('psidFile has three songs, start song 2, init at $1000; counterProgram can zero the link pointer; READY is found in screen codes', () => {
  const f = psidFile();
  assert.equal(f.subarray(0, 4).toString(), 'PSID');
  assert.equal(f.readUInt16BE(14), 3);
  assert.equal(f.readUInt16BE(16), 2);
  assert.equal(f.readUInt16BE(10), 0x1000);
  assert.ok(counterProgram(0xc100, { badLink: true }).includes('.word $ffff, 10'));
  assert.ok(counterProgram(0xc100).includes('.word $080b, 10'));
  const screen = Buffer.alloc(1000, 0x20);
  assert.equal(hasReady(screen), false);
  Buffer.from([0x12, 0x05, 0x01, 0x04, 0x19, 0x2e]).copy(screen, 80);
  assert.equal(hasReady(screen), true);
});
test('ipForMac finds the address of a hardware address and ignores failed entries', () => {
  const neigh = '192.168.1.129 dev e lladdr 3c:dc:75:48:67:44 REACHABLE\n192.168.1.9 dev e lladdr 3c:dc:75:48:67:45 STALE\n192.168.1.200 dev e FAILED\n';
  assert.equal(ipForMac(neigh, '3C:DC:75:48:67:44'), '192.168.1.129');
  assert.equal(ipForMac(neigh, '3C:DC:75:48:67:99'), null);
  assert.equal(ipForMac('192.168.1.5 dev e lladdr 3c:dc:75:48:67:44 FAILED', '3C:DC:75:48:67:44'), null);
});
test('registered treats 404 without a body as an unknown route', () => {
  assert.equal(registered({ status: 404, json: undefined }), false);
  assert.equal(registered({ status: 404, json: { errors: ['x'] } }), true);
  assert.equal(registered({ status: 400, json: {} }), true);
});
test('receiver records datagram sources', async () => {
  const r = await receiver(0);
  const { createSocket } = await import('node:dgram');
  const s = createSocket('udp4');
  await new Promise((res) => s.send(Buffer.from('x'), r.port, '127.0.0.1', res));
  // Wait for the datagram itself: on a loaded host it can be delivered later than any short fixed delay.
  for (const end = Date.now() + 10000; r.got.length === 0 && Date.now() < end;) await new Promise((res) => setTimeout(res, 10));
  s.close(); r.close();
  assert.equal(r.got.length, 1);
  assert.equal(r.got[0].address, '127.0.0.1');
});

test('runVice returns status and combined output of a bounded run', async () => {
  const { runVice } = await import('../scripts/hil/knowledge/cases/vice-cmdline.mjs');
  const r = runVice(process.execPath, ['-e', "console.error(\"Unknown option '-x'\"); process.exit(255)"], process.env);
  assert.equal(r.status, 255);
  assert.match(r.output, /Unknown option '-x'/);
  assert.equal(runVice(process.execPath, ['-e', 'process.exit(0)'], process.env).status, 0);
});
test('classify names the U2 run_prg outcomes', async () => {
  const { classify } = await import('../scripts/hil/knowledge/cases/u2-cartridge-preference.mjs');
  assert.equal(classify(200, [], true), 'runs');
  assert.equal(classify(500, ['Internal Error'], false), '500 Internal Error');
  assert.equal(classify(200, [], false), '200 not run');
});

test('infoFields fails when a base field is missing even if core_version is right', () => {
  const base = { product: 'x', firmware_version: '1', git_commit_hash: 'a', fpga_version: '1', hostname: 'h', unique_id: 'u', ethernet_mac: 'e', core_version: '1.50' };
  assert.equal(infoFields(base, 'u64').ok, false);
});
test('wifiVerdict requires the wired source for both requests', () => {
  const w = (src) => ({ status: 200, datagrams: 375, sources: src });
  const good = { where: { requestToWired: w(['H']), requestToWifi: w(['H']) }, wiredIp: 'H' };
  assert.equal(wifiVerdict(good), true);
  assert.equal(wifiVerdict({ ...good, where: { requestToWired: w(['H']), requestToWifi: w(['W']) } }), false, 'WiFi source is not the wired source');
  assert.equal(wifiVerdict({ ...good, where: { requestToWired: w(['W']), requestToWifi: w(['H']) } }), false);
  assert.equal(wifiVerdict({ ...good, where: { requestToWired: w(['H', 'W']), requestToWifi: w(['H']) } }), false);
  assert.equal(wifiVerdict({ ...good, where: { requestToWired: w(['H']), requestToWifi: { ...w(['H']), datagrams: 0 } } }), false);
  assert.equal(wifiVerdict({ ...good, where: { requestToWired: w(['H']), requestToWifi: { ...w(['H']), status: 404 } } }), false);
  assert.equal(wifiVerdict({ ...good, where: { requestToWired: w(['H']) } }), false);
});
