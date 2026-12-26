import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { registerSecret } from "./redact.js";
import { homeDirectory } from "./hostPaths.js";
import { parseStreamDefaults, type StreamOptions } from "./streamLink.js";

export interface C64BridgeConfig {
  c64_host: string;
  baseUrl: string;
  c64_port: number;
  networkPassword?: string;
  vicePrewarm: boolean;
  /** Resolved endpoint per Ultimate profile. The top-level host/port/password
   * fields above are the profile selected by C64_MODE. */
  ultimate: { c64u: ResolvedUltimateEndpoint; u2: ResolvedUltimateEndpoint };
  /** True when the config document uses the legacy top-level endpoint fields
   * (baseUrl, c64_host, c64_ip, c64_port) instead of a c64u section. */
  legacyUltimateEndpoint: boolean;
  /** Defaults for the video and audio streams of the C64U profile (`c64u.stream`). */
  streamDefaults: StreamOptions;
  /** Parsed selected config document, retained so all facade construction uses
   * the exact same authoritative source and precedence decision. */
  backendConfig: {
    c64u?: UltimateSectionConfig;
    u2?: UltimateSectionConfig;
    vice?: Record<string, unknown>;
  };
}

export interface UltimateSectionConfig {
  host?: string;
  hostname?: string;
  baseUrl?: string;
  port?: number | string;
  networkPassword?: string;
  /** Defaults for video and audio streams: interface, channelMode, sampleRate, frameInterval, palette. */
  stream?: unknown;
}

export interface ResolvedUltimateEndpoint {
  host: string;
  port: number;
  baseUrl: string;
  /** Host label with the port appended when it is not 80. */
  c64_host: string;
  networkPassword?: string;
}

const DEFAULT_HOST = "c64u";
const DEFAULT_PORT = 80;

/**
 * Configuration files in the order they are tried: C64BRIDGE_CONFIG, ./.c64bridge.json, ~/.c64bridge.json, then a
 * .c64bridge.json next to the package. The package-adjacent file is deliberately last: it is useful for source
 * checkouts but must never override a project or user config.
 */
export function configCandidatePaths(locations: { env?: string; cwd: string; home: string; packageDir: string }): Array<string | undefined> {
  return [locations.env, join(locations.cwd, ".c64bridge.json"), join(locations.home, ".c64bridge.json"), join(locations.packageDir, ".c64bridge.json")];
}

export function loadConfig(): C64BridgeConfig {
  const configPath = process.env.C64BRIDGE_CONFIG;
  const candidatePaths = configCandidatePaths({
    env: configPath,
    cwd: process.cwd(),
    home: homeDirectory(),
    packageDir: join(dirname(fileURLToPath(import.meta.url)), ".."),
  });

  let rawConfig: any;
  for (const candidatePath of candidatePaths) {
    if (!candidatePath) {
      continue;
    }

    try {
      rawConfig = JSON.parse(readFileSync(candidatePath, "utf-8"));
      break;
    } catch (error) {
      if (candidatePath === configPath && (error as NodeJS.ErrnoException).code === "ENOENT") {
        // A named file that does not exist (for example a typo) must not hand control to the
        // working-directory or home configuration either, which may name another machine.
        throw new Error(`C64BRIDGE_CONFIG file '${candidatePath}' does not exist; fix the path or unset C64BRIDGE_CONFIG`);
      }
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        if (candidatePath === configPath) {
          // An explicitly named file that cannot be used must not silently
          // hand control to another candidate, which may be another machine.
          // The parser message is omitted because it can quote file content.
          throw new Error(`C64BRIDGE_CONFIG file '${candidatePath}' cannot be parsed (${error instanceof Error ? error.name : "unreadable"}); fix or remove it`);
        }
        // Deliberately omit file contents/credentials. Configuration mistakes
        // should not prevent the MCP server from exposing a recoverable path.
        console.error(`[c64bridge] ignoring configuration '${candidatePath}': ${error instanceof Error ? error.name : "unreadable"}`);
      }
    }
  }

  rawConfig ??= {};

  // New schema: choose the configured Ultimate hardware profile; retain
  // c64u and legacy fields as the default when C64_MODE is not set to u2.
  const c64u = ultimateSection(rawConfig?.c64u);
  const u2 = ultimateSection(rawConfig?.u2);
  const useU2 = process.env.C64_MODE?.trim().toLowerCase() === "u2";
  // Legacy top-level endpoint fields describe the single Ultimate of a
  // pre-profile config, so they configure a backend only when the document
  // has neither a c64u nor a u2 section. Each backend otherwise uses its own
  // section, so one device's host, port or password never reaches the other.
  const legacyUltimateEndpoint = !c64u && !u2 && LEGACY_ENDPOINT_KEYS.some((key) => hasLegacyValue(rawConfig?.[key]));
  // Without a u2 section the U2 profile borrows the C64U settings. When U2_HOST names the U2,
  // that host is another device, so the borrowed C64U password is left out (a credential goes only
  // to the host it was configured for); U2_PASSWORD still applies.
  const u2Borrowed = !u2 && nonEmptyString(process.env.U2_HOST) !== undefined;
  const u2Section = u2 ?? (u2Borrowed && c64u ? withoutPassword(c64u) : c64u);
  const u2Legacy = u2Borrowed ? withoutPassword(rawConfig) : rawConfig;
  const ultimate = {
    c64u: resolveUltimateEndpoint("c64u", c64u, c64u || !u2 ? rawConfig : undefined),
    u2: resolveUltimateEndpoint("u2", u2Section, u2 ? undefined : u2Legacy, Boolean(u2)),
  };
  // The selected profile reported by loadConfig keeps the documented fallback
  // between sections and to the legacy fields.
  const selected = useU2
    ? resolveUltimateEndpoint("u2", u2Section, u2Legacy, Boolean(u2))
    : resolveUltimateEndpoint("c64u", c64u ?? u2, rawConfig);
  const vice = rawConfig?.vice as {
    prewarm?: boolean | string | number;
  } | undefined;

  const config: C64BridgeConfig = {
    c64_host: selected.c64_host,
    baseUrl: selected.baseUrl,
    c64_port: selected.port,
    networkPassword: selected.networkPassword,
    vicePrewarm: firstDefined(
      configuredBoolean(process.env.VICE_PREWARM),
      configuredBoolean(vice?.prewarm),
      configuredBoolean(rawConfig?.vicePrewarm),
    ) ?? false,
    ultimate,
    legacyUltimateEndpoint,
    streamDefaults: parseStreamDefaults(c64u?.stream, "c64u.stream"),
    backendConfig: {
      ...(c64u ? { c64u } : {}),
      ...(u2 ? { u2 } : {}),
      ...(rawConfig?.vice && typeof rawConfig.vice === "object" && !Array.isArray(rawConfig.vice) ? { vice: rawConfig.vice } : {}),
    },
  };

  return config;
}

/** Top-level fields from the pre-profile config schema that name an endpoint. */
const LEGACY_ENDPOINT_KEYS = ["baseUrl", "c64_host", "c64_ip", "c64_port"] as const;

function withoutPassword<T extends object>(value: T): T {
  if (!value || typeof value !== "object" || !("networkPassword" in value)) return value;
  const { networkPassword: _omitted, ...rest } = value as T & { networkPassword?: unknown };
  return rest as T;
}

function hasLegacyValue(value: unknown): boolean {
  return (typeof value === "string" && value.trim().length > 0) || (typeof value === "number" && Number.isFinite(value));
}

function ultimateSection(value: unknown): UltimateSectionConfig | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as UltimateSectionConfig : undefined;
}

/**
 * The single host/port/password precedence for an Ultimate profile, used by
 * loadConfig() and by every C64U/U2 backend construction:
 * env > section host/hostname/port > legacy top-level c64_host/c64_ip/c64_port
 * > section baseUrl > legacy top-level baseUrl > defaults. Passwords: env >
 * section > legacy top-level networkPassword. For the u2 profile the env
 * variables are U2_*, with C64U_* as fallback only when `hasU2Section` is false.
 */
export function resolveUltimateEndpoint(
  profile: "c64u" | "u2",
  section?: UltimateSectionConfig,
  legacy?: Record<string, unknown>,
  hasU2Section = false,
): ResolvedUltimateEndpoint {
  // The U2 profile falls back to the C64U_* variables only when the config has
  // no u2 section (C64_MODE=u2 with just C64U_* set). With a u2 section the
  // C64U_* variables belong to the C64U and must not retarget the U2.
  const u2UsesC64uEnv = profile === "u2" && !hasU2Section;
  const envHost = profile === "u2" ? process.env.U2_HOST ?? (u2UsesC64uEnv ? process.env.C64U_HOST : undefined) : process.env.C64U_HOST;
  const envPort = profile === "u2" ? process.env.U2_PORT ?? (u2UsesC64uEnv ? process.env.C64U_PORT : undefined) : process.env.C64U_PORT;
  // A U2 host set through U2_HOST is another device than the C64U, so C64U_PASSWORD never goes to it.
  const u2UsesC64uPassword = u2UsesC64uEnv && nonEmptyString(process.env.U2_HOST) === undefined;
  const envPassword = profile === "u2" ? process.env.U2_PASSWORD ?? (u2UsesC64uPassword ? process.env.C64U_PASSWORD : undefined) : process.env.C64U_PASSWORD;

  const envHostName = profile === "u2" && process.env.U2_HOST !== undefined ? "U2_HOST" : "C64U_HOST";
  const envPortName = profile === "u2" && process.env.U2_PORT !== undefined ? "U2_PORT" : "C64U_PORT";
  const parsedSectionHost = parseEndpoint(configuredString(section?.host), `${profile}.host`);
  const parsedSectionHostname = parseEndpoint(configuredString(section?.hostname), `${profile}.hostname`);
  const parsedLegacyHost = parseEndpoint(configuredString(legacy?.c64_host), "c64_host");
  const parsedLegacyIp = parseEndpoint(configuredString(legacy?.c64_ip), "c64_ip");
  const parsedEnvHost = parseEndpoint(configuredString(envHost), envHostName);
  const parsedBaseOverrides = [
    parseEndpoint(normaliseBaseUrl(configuredString(section?.baseUrl)), `${profile}.baseUrl`),
    parseEndpoint(normaliseBaseUrl(configuredString(legacy?.baseUrl)), "baseUrl"),
  ];

  const hostCandidates = [
    parsedEnvHost.hostname,
    parsedSectionHost.hostname,
    parsedSectionHostname.hostname,
    parsedLegacyHost.hostname,
    parsedLegacyIp.hostname,
    ...parsedBaseOverrides.map((entry) => entry.hostname),
  ];

  const portCandidates = [
    configuredPort(envPort, envPortName),
    parsedEnvHost.port,
    configuredPort(section?.port, `${profile}.port`),
    parsedSectionHost.port,
    parsedSectionHostname.port,
    configuredPort(legacy?.c64_port, "c64_port"),
    parsedLegacyHost.port,
    parsedLegacyIp.port,
    ...parsedBaseOverrides.map((entry) => entry.port),
  ];

  const host = firstDefined(...hostCandidates) ?? DEFAULT_HOST;
  // When the host comes from a baseUrl, keep its scheme and path (for example
  // https://proxy/c64u), applying only an explicit port override. An explicit
  // host builds http://host:port as documented.
  const baseOnly = parsedBaseOverrides.find((entry) => entry.hostname !== undefined);
  const explicitHost = firstDefined(...hostCandidates.slice(0, -parsedBaseOverrides.length));
  const explicitPort = firstDefined(...portCandidates.slice(0, -parsedBaseOverrides.length));
  const keepBaseUrl = baseOnly?.fullUrl !== undefined && explicitHost === undefined;
  const schemeDefaultPort = keepBaseUrl && baseOnly!.fullUrl!.startsWith("https:") ? 443 : DEFAULT_PORT;
  const port = firstDefined(...portCandidates) ?? schemeDefaultPort;
  const hostLabel = formatHost(host);
  let baseUrl = buildBaseUrl(host, port);
  if (keepBaseUrl) {
    const url = new URL(baseOnly!.fullUrl!);
    if (explicitPort !== undefined) url.port = String(explicitPort);
    baseUrl = stripTrailingSlash(url.toString());
  }
  const networkPassword = firstDefined(
    nonEmptyString(envPassword),
    nonEmptyString(section?.networkPassword),
    nonEmptyString(legacy?.networkPassword),
  );
  registerSecret(networkPassword);
  return {
    host,
    port,
    baseUrl,
    c64_host: port === schemeDefaultPort ? hostLabel : `${hostLabel}:${port}`,
    networkPassword,
  };
}

function configuredString(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  const trimmed = configuredString(value);
  return trimmed ? trimmed : undefined;
}

/** An absent or empty value is "not set"; any other value must be a valid port. */
function configuredPort(value: unknown, source: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string" && !value.trim()) return undefined;
  let parsed: number | undefined;
  if (typeof value === "number") {
    parsed = value;
  } else if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    parsed = Number(value.trim());
  }
  if (parsed !== undefined && Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) {
    return parsed;
  }
  throw new Error(`Invalid port ${JSON.stringify(typeof value === "string" ? value.trim() : value)} in ${source}: expected an integer from 1 to 65535`);
}

function configuredBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (value === 1) return true;
    if (value === 0) return false;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(normalized)) return true;
    if (["0", "false", "no", "off"].includes(normalized)) return false;
  }
  return undefined;
}

function normaliseBaseUrl(value?: string): string | undefined {
  const input = configuredString(value);
  if (!input) return undefined;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) {
    return `http://${input}`;
  }
  return stripTrailingSlash(input);
}

function parseEndpoint(value: string | undefined, source: string): { hostname?: string; port?: number; baseUrl?: string; fullUrl?: string } {
  const input = configuredString(value);
  if (!input) return {};
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(input);
  // A bare IPv6 address (two or more colons, no brackets) is not a valid URL
  // authority until it is bracketed.
  const bareIpv6 = !hasScheme && !input.startsWith("[") && (input.match(/:/g)?.length ?? 0) >= 2 && !input.includes("/");
  let url: URL;
  try {
    url = new URL(hasScheme ? input : `http://${bareIpv6 ? `[${input}]` : input}`);
  } catch {
    // Drop any user:password@ prefix before echoing the value.
    const shown = input.replace(/^([a-z][a-z0-9+.-]*:\/\/)?[^@/]*@/i, "$1");
    throw new Error(`Invalid host ${JSON.stringify(shown)} in ${source}: expected a host name or IP address, optionally with a port`);
  }
  {
    const hostname = url.hostname || undefined;
    const port = url.port ? configuredPort(url.port, source) : undefined;
    const baseUrl = stripTrailingSlash(`${url.protocol}//${url.host}`);
    // Scheme and path prefix kept, for an Ultimate reached through a reverse proxy.
    const fullUrl = stripTrailingSlash(`${url.protocol}//${url.host}${url.pathname}`);
    return { hostname, port, baseUrl, fullUrl };
  }
}

function stripTrailingSlash(input: string): string {
  return input.replace(/\/+$/, "");
}

function firstDefined<T>(...values: Array<T | undefined>): T | undefined {
  for (const value of values) {
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function buildBaseUrl(host: string, port: number): string {
  const normalizedPort = Number.isInteger(port) && port > 0 ? port : DEFAULT_PORT;
  const hostPart = formatHost(host);
  const suffix = normalizedPort === DEFAULT_PORT ? "" : `:${normalizedPort}`;
  return `http://${hostPart}${suffix}`;
}

function formatHost(host: string): string {
  if (host.includes(":") && !host.startsWith("[")) {
    return `[${host}]`;
  }
  return host;
}

export function __resetConfigCacheForTests(): void {
  // Kept as a no-op compatibility hook: config is intentionally reloaded for
  // each construction so startup and facade creation cannot disagree.
}
