// Firmware features of the network, modem and sidecar cases that exist from one 1541ultimate commit on, and the builds
// of the bench devices decided against them (builds.mjs). The C64U 1.2.1 source is not public, so its entry in KNOWN is a
// statement of the task owner (the defects of GideonZ/1541ultimate#1188 and #1189 are present in C64U 1.2.1, build
// 31687dbd), not a git ancestry.
import { buildContains } from "./builds.mjs";

/** Commit (merge commit or the change itself) that introduces each feature in 1541ultimate master. */
export const FEATURE_COMMITS = Object.freeze({
  // GideonZ/1541ultimate#1190: the modem AT parser keeps an A pending, and drops a partial command when DTR goes low (#1188).
  modemParser: "efaa8c757",
  // GideonZ/1541ultimate#1191: the .cfg of a file without extension is read under its full name (#1189).
  sidecarFullName: "79176cf8d",
  // READ_SOCKET on an empty socket answers at once (merge 8094c1661 of #1087).
  readNoWait: "8094c1661",
  // OPEN_UDP_LOCAL (03 0A) and a UDP control block pool of 12 (merge 125b90bdc of #1016).
  udpLocal: "125b90bdc",
  // The UCI network target runs on its own task; a C64 reset aborts a command in flight (19d521876).
  networkTask: "19d521876",
  // NET_MAX_SOCKETS 32 and the listen() backlog (#1140).
  sockets32: "a022d2192",
});

/**
 * Features that each bench build contains, decided in the 1541ultimate clone on 2026-12-11 with
 * `git merge-base --is-ancestor <feature commit> <build>` (fallback without a clone). Only the U2+L build bc1e47f85 contains
 * one of them (networkTask 19d521876). The C64U 1.2.1 entry is the statement of the task owner, not a git ancestry.
 */
export const KNOWN = Object.freeze({
  ea0ec5432: [],
  bc1e47f85: ["networkTask"],
  "31687dbd": [],
});

/** The `known` map of buildContains for one feature: build -> whether the list says the build contains it. */
export const knownFor = (feature) => Object.fromEntries(Object.entries(KNOWN).map(([hash, features]) => [hash, features.includes(feature)]));

/** { feature: { contains: true|false|null, how } } for the build `hash` of /v1/info. `git` and `repo` as buildContains. */
export function buildFeatures(hash, opts = {}) {
  const out = {};
  for (const [name, commit] of Object.entries(FEATURE_COMMITS)) out[name] = buildContains(hash, commit, { known: knownFor(name), ...opts });
  return out;
}

/** "fixed" when the build has the feature, "defect" when it does not, "unknown" when that cannot be decided. */
export function featureState(result) {
  return result.contains === true ? "fixed" : result.contains === false ? "defect" : "unknown";
}

/** Largest number of UDP sockets that can be open at once: the lwIP UDP control block pool of the build (8, or 12 with udpLocal). */
export function udpPoolSize(features) {
  return featureState(features.udpLocal) === "fixed" ? 12 : featureState(features.udpLocal) === "defect" ? 8 : null;
}

/** lwIP netconns of the build (MEMP_NUM_NETCONN, which is also NET_MAX_SOCKETS): 16 before #1140, 32 after. */
export function socketLimit(features) {
  return featureState(features.sockets32) === "fixed" ? 32 : featureState(features.sockets32) === "defect" ? 16 : null;
}
