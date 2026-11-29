import test from "#test/runner";
import assert from "#test/assert";
import { FTPError } from "basic-ftp";
import { openFtpSession } from "../src/deviceFtp.js";

// Stub of the basic-ftp Client that records every call and can fail chosen ones.
function stubClient(failures = {}) {
  const calls = [];
  const record = (name) => async (...args) => {
    calls.push([name, ...args]);
    if (failures[name]) throw failures[name](...args);
    return name === "list" ? [] : name === "size" ? 1 : undefined;
  };
  return {
    calls,
    access: record("access"),
    cd: record("cd"),
    send: record("send"),
    list: record("list"),
    size: record("size"),
    uploadFrom: record("uploadFrom"),
    close: () => calls.push(["close"]),
  };
}

const endpoint = { host: "192.0.2.1", password: "secret" };

test("the adapter logs in with the network password and creates folders with MKD", async () => {
  const client = stubClient();
  const session = await openFtpSession(endpoint, () => client);
  await session.makeDir("/USB2/new folder");
  assert.deepEqual(client.calls[0].slice(0, 1), ["access"]);
  assert.equal(client.calls[0][1].password, "secret");
  assert.deepEqual(client.calls[1], ["send", "MKD /USB2/new folder"]);
});

test("the adapter refuses CR, LF and other control characters before anything is sent", async () => {
  for (const bad of ["a\r\nDELE x", "a\nb", "a\u0000b", "a\u007fb"]) {
    const client = stubClient();
    const session = await openFtpSession(endpoint, () => client);
    const before = client.calls.length;
    await assert.rejects(() => session.makeDir(`/USB2/${bad}`), /control character/);
    await assert.rejects(() => session.upload("/USB2", bad, "/tmp/x"), /control character/);
    await assert.rejects(() => session.upload(`/USB2/${bad}`, "x.prg", "/tmp/x"), /control character/);
    assert.equal(client.calls.length, before, `nothing was sent for ${JSON.stringify(bad)}`);
  }
});

test("a failed MKD is reported as a folder creation error naming the folder", async () => {
  const client = stubClient({ send: () => new FTPError({ code: 550, message: "550 Requested action not taken." }) });
  const session = await openFtpSession(endpoint, () => client);
  await assert.rejects(() => session.makeDir("/USB2/ro"), /Could not create folder \/USB2\/ro.*550/);
});
