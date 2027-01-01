/**
 * Which VICE resources may be read or written through the MCP tools.
 * Shared by c64_vice and by c64_config on the VICE backend, so neither path
 * can reach a resource the other refuses (several VICE resources hold host
 * file names).
 */
export const RESOURCE_NAME_PATTERN = /^[A-Z][A-Za-z0-9_.-]{0,63}$/;

export const SAFE_RESOURCE_PREFIXES = [
  "C64",
  "Machine",
  "Sid",
  "VIC",
  "VICII",
  "CIA",
  "Joy",
  "Sound",
  "Warp", // InitialWarpMode (VICE 3.10): a plain on/off switch
] as const;

/** Exact resource names that are allowed without a safe prefix: the REU switch and size. REUfilename and REUImageWrite stay refused. */
export const SAFE_RESOURCE_NAMES = ["REU", "REUsize"] as const;

// VICE looks resource names up case-insensitively, so every test below compares lower-cased names.
/** Resources that name host files or directories, even under a safe prefix (for example SoundRecordDeviceArg). */
const HOST_FILE_RESOURCE_PATTERN = /(file|filename|image|dir|directory|path|arg|name|log|command|cmd|dev)\d*$/;

/** VICE looks names up case-insensitively. A new value of these makes it power-cycle the C64 (machine_change_timing in c64.c). */
export const powerCyclesMachine = (name: string) => /^Machine(VideoStandard|PowerFrequency)$/i.test(name);

/** What a result says when a resource write power-cycled the C64; empty when it did not. `details` is that of the write. */
export function machineResetInfo(...details: readonly unknown[]): { machineReset?: true; note?: string } {
  if (!details.some((entry) => (entry as { machineReset?: unknown } | null | undefined)?.machineReset === true)) return {};
  return { machineReset: true, note: "VICE power-cycles the C64 when the video standard changes: start the program again." };
}

export type ResourceNameProblem =
  | { readonly kind: "pattern"; readonly message: string }
  | { readonly kind: "prefix"; readonly message: string }
  | { readonly kind: "host_file"; readonly message: string };

/** What to use instead of a refused resource. */
const alternative = (name: string) => (/palette/i.test(name)
  ? "The colours that VICE shows are listed in c64://graphics/vic/spec#vice-default-palette."
  : "To set it, start VICE with the option in VICE_ARGS.");

/** Returns why a resource name is refused, or undefined when it is allowed. */
export function resourceNameProblem(name: string): ResourceNameProblem | undefined {
  if (!RESOURCE_NAME_PATTERN.test(name)) {
    return {
      kind: "pattern",
      message: "Resource names must start with an uppercase letter and use letters, numbers, dashes, underscores, or periods.",
    };
  }
  if (!SAFE_RESOURCE_PREFIXES.some((prefix) => name.toLowerCase().startsWith(prefix.toLowerCase()))
    && !SAFE_RESOURCE_NAMES.some((safe) => safe.toLowerCase() === name.toLowerCase())) {
    return { kind: "prefix", message: `Resource name must start with one of: ${SAFE_RESOURCE_PREFIXES.join(", ")}. ${alternative(name)}` };
  }
  if (HOST_FILE_RESOURCE_PATTERN.test(name.toLowerCase())) {
    return { kind: "host_file", message: `Resource '${name}' refers to a host file or directory and cannot be accessed through this tool. ${alternative(name)}` };
  }
  return undefined;
}
