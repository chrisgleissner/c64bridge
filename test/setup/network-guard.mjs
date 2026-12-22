// Test-process guard: a test must not reach a real device or any other host on the network.
//
// The default device host is `c64u`, so a code path that runs without a configuration would send requests to a machine on
// the developer's network. In a run against the mock, connections to anything but this computer are refused with
// ECONNREFUSED, the error of an absent device. `--real` and an explicit base URL switch the guard off.
// Set C64BRIDGE_TEST_NETWORK_LOG to a file to record each refused host.
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";

// Addresses and names reserved for documentation and tests; they lead nowhere (RFC 5737, RFC 2606).
const RESERVED = /^(?:192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)\d+$|(?:^|\.)(?:invalid|test|example)$/;

export function isAllowedHost(host) {
  if (host === undefined || host === null || host === "") return true; // Node's default is localhost
  const name = String(host).toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (name === "localhost" || name.endsWith(".localhost") || name === "::1" || name === "::" || name === "0.0.0.0") return true;
  return /^(?:::ffff:)?127\.\d+\.\d+\.\d+$/.test(name) || RESERVED.test(name);
}

export function guardEnabled(env = process.env) {
  return env.C64_TEST_TARGET !== "real" && !env.C64_TEST_BASE_URL;
}

function refusal(host) {
  if (process.env.C64BRIDGE_TEST_NETWORK_LOG) {
    fs.appendFileSync(process.env.C64BRIDGE_TEST_NETWORK_LOG, `${host}\t${process.argv.slice(1).join(" ")}\n`);
  }
  return Object.assign(new Error(`connect ECONNREFUSED ${host} (refused by test/setup/network-guard.mjs)`), { code: "ECONNREFUSED", syscall: "connect", address: String(host) });
}

/** The host of a `net` connect call: (options), (port, host), (path) or Node's internal normalized array. */
export function connectHost(args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first !== null && typeof first === "object") return first.path ? undefined : first.host;
  return typeof args[1] === "string" ? args[1] : undefined;
}

/** The host of an `http.request` call: (url), (url, options) or (options). */
export function requestHost(args) {
  const [first, second] = args;
  const options = typeof first === "string" || first instanceof URL ? second : first;
  if (options !== null && typeof options === "object" && (options.hostname ?? options.host)) return options.hostname ?? options.host;
  return typeof first === "string" || first instanceof URL ? new URL(first).hostname : undefined;
}

export function installNetworkGuard() {
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function guardedConnect(...args) {
    const host = connectHost(args);
    if (isAllowedHost(host)) return connect.apply(this, args);
    const error = refusal(host);
    process.nextTick(() => this.destroy(error));
    return this;
  };
  if (!process.versions.bun) return;
  // Bun's http and fetch do not go through net.Socket. A refused request goes to a closed port of this computer.
  for (const module of [http, https]) {
    for (const method of ["request", "get"]) {
      const original = module[method];
      module[method] = function guardedRequest(...args) {
        const host = requestHost(args);
        if (isAllowedHost(host)) return original.apply(this, args);
        refusal(host);
        const options = args.find((arg) => arg !== null && typeof arg === "object" && !(arg instanceof URL)) ?? {};
        const callback = args.find((arg) => typeof arg === "function");
        return original.call(this, { ...options, protocol: undefined, host: "127.0.0.1", hostname: "127.0.0.1", port: 1 }, callback);
      };
    }
  }
  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async function guardedFetch(input, init) {
    const host = new URL(typeof input === "string" || input instanceof URL ? input : input.url).hostname;
    if (!isAllowedHost(host)) throw new TypeError("fetch failed", { cause: refusal(host) });
    return originalFetch(input, init);
  }, originalFetch);
}
