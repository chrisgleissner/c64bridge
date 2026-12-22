/** Options of 64tass that change what a source assembles to, as a source for it names them in a comment such as `64tass -a game.asm -o game.prg`. */

export interface TassOptions {
  /** `-a`: text in the source is Unicode and becomes PETSCII; without it its bytes stay as they are. */
  readonly ascii?: boolean;
  /** `-B`: a conditional branch that is too far becomes a jump. */
  readonly longBranch?: boolean;
  /** `-i`: the undocumented instructions of the 6502. */
  readonly undocumented?: boolean;
  /** `-C`: names that differ in case only are different names. */
  readonly caseSensitive?: boolean;
  /** `-D name=value`. */
  readonly defines?: Readonly<Record<string, string>>;
}

/** The options of a command line in a comment. */
export interface NamedTassOptions extends TassOptions {
  /** `-I directory`: where included files are looked for as well. */
  readonly search?: readonly string[];
  /** Options that can change the program and that this server does not take over. */
  readonly unused?: readonly string[];
}

export const SAFE_DEFINE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const SAFE_DEFINE_VALUE = /^[A-Za-z0-9_$.+-]{1,64}$/;

/** A command has an option or a source file behind the name, in the same line. */
const COMMAND = /(?:^|[ \t;:`"'/\\])64tass(?:\.exe)?[ \t]+(-[-A-Za-z].*|\S+\.(?:asm|s|a|tas|65s)\b.*)$/im;
/** What ends a command in a shell, and the end of quoted code. */
const COMMAND_END = /[;|<>&`]/;
const WORD = /(?:"[^"]*"|'[^']*'|[^\s"'])+/g;

const TAKEN = new Map<string, keyof TassOptions>([
  ["-a", "ascii"], ["--ascii", "ascii"], ["-B", "longBranch"], ["--long-branch", "longBranch"], ["-i", "undocumented"], ["--m6502", "undocumented"],
  ["-C", "caseSensitive"], ["--case-sensitive", "caseSensitive"],
]);
/** Short options whose value follows; the letters behind them are no options. */
const WITH_VALUE = "oDIlLMEW";
/** Options for messages, lists and the usual output, which leave the bytes of the program as they are. */
const HARMLESS = /^(?:-[qwmsolLMEWV]|--(?:quiet|no-warn|cbm-prg|output|labels|list|error|error-append|no-error|dependencies|dependencies-append|make-phony|no-caret-diag|macro-caret-diag|map|map-append|no-map|vice-labels|vice-labels-numeric|dump-labels|export-labels|normal-labels|simple-labels|mesen-labels|ctags-labels|labels-append|labels-root|labels-section|labels-add-prefix|list-append|no-monitor|no-source|line-numbers|tab-size|verbose-list|m65xx))$/;
/** The short options of 64tass; a group with another letter, such as `-autostart`, is none. */
const SHORT = /^-[aBCDEIMqTwWobfnXceitxlLmsV]+$/;

/** The words of the command up to its end, without their quotes. */
function wordsOf(command: string): string[] {
  const words: string[] = [];
  for (const [word] of command.matchAll(WORD)) {
    const bare = word.replace(/"[^"]*"|'[^']*'/g, (quoted) => "_".repeat(quoted.length));
    const end = bare.search(COMMAND_END);
    const text = (end < 0 ? word : word.slice(0, end)).replace(/"([^"]*)"|'([^']*)'/g, "$1$2");
    if (text !== "") words.push(text);
    if (end >= 0) break;
  }
  return words;
}

/** The options of the first command line for 64tass in the text, or undefined when it has none. */
export function namedTassOptions(text: string): NamedTassOptions | undefined {
  const command = COMMAND.exec(text)?.[1];
  if (command === undefined) return undefined;
  const taken: { -readonly [K in keyof TassOptions]: TassOptions[K] } = {};
  const defines: Record<string, string> = {};
  const search: string[] = [];
  const unused: string[] = [];
  const words = wordsOf(command);
  const use = (option: string, value?: string) => {
    const known = TAKEN.get(option);
    if (known) { Object.assign(taken, { [known]: true }); return; }
    const [name = "", defined = ""] = (value ?? "").split(/=(.*)/s);
    if (option === "-D" && SAFE_DEFINE_NAME.test(name) && SAFE_DEFINE_VALUE.test(defined)) defines[name] = defined;
    else if (option === "-I" && value) search.push(value);
    else if (!HARMLESS.test(option)) unused.push(value === undefined ? option : `${option} ${value}`);
  };
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!;
    if (/^--[a-z]/.test(word)) { use(word.split("=")[0]!); continue; }
    if (!/^-[A-Za-z]/.test(word)) continue;
    const group = word.slice(0, 1 + (word.slice(1).search(new RegExp(`[${WITH_VALUE}]`)) + 1 || word.length));
    if (!SHORT.test(group)) { unused.push(word); continue; }
    for (const letter of group.slice(1)) {
      if (!WITH_VALUE.includes(letter)) { use(`-${letter}`); continue; }
      const rest = word.slice(group.length);
      use(`-${letter}`, rest !== "" || letter === "W" ? rest : words[index += 1] ?? "");
    }
  }
  return {
    ...taken, ...(Object.keys(defines).length > 0 ? { defines } : {}), ...(search.length > 0 ? { search } : {}), ...(unused.length > 0 ? { unused } : {}),
  };
}

/** The sentence about options of the command in the comment that were not taken over. */
export const notUsed = (options: readonly string[]): string => `Not used of its options in the comment: ${options.join(", ")}.`;

/** The flags as a user writes them, for a message. */
export function tassFlags(options: NamedTassOptions): string {
  return [
    ...(options.caseSensitive ? ["-C"] : []), ...(options.ascii ? ["-a"] : []), ...(options.longBranch ? ["-B"] : []), ...(options.undocumented ? ["-i"] : []),
    ...(options.search ?? []).map((directory) => `-I ${directory}`),
    ...Object.entries(options.defines ?? {}).map(([name, value]) => `-D ${name}=${value}`),
  ].map((flag) => ` ${flag}`).join("");
}
