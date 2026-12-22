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

export const SAFE_DEFINE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const SAFE_DEFINE_VALUE = /^[A-Za-z0-9_$.+-]{1,64}$/;

const COMMAND = /(?:^|[\s;:`"'/\\])64tass(?:\.exe)?\s+(-.*|\S+\.(?:asm|s|a|tas|65s)\b.*)$/im;
const LETTERS = new Map<string, keyof TassOptions>([["a", "ascii"], ["B", "longBranch"], ["i", "undocumented"], ["C", "caseSensitive"]]);
const WORDS = new Map<string, keyof TassOptions>([["--ascii", "ascii"], ["--long-branch", "longBranch"], ["--m6502", "undocumented"], ["--case-sensitive", "caseSensitive"]]);
/** Short options whose value follows; the letters behind them are no options. */
const WITH_VALUE = /^[oDIlLMEW]$/;

/** The options of the first command line for 64tass in the text, or undefined when it has none. */
export function namedTassOptions(text: string): TassOptions | undefined {
  const command = COMMAND.exec(text)?.[1];
  if (command === undefined) return undefined;
  const options: { -readonly [K in keyof TassOptions]: TassOptions[K] } = {};
  const defines: Record<string, string> = {};
  const words = command.split(/\s+/);
  const define = (word: string | undefined) => {
    const [name = "", value = ""] = (word ?? "").split(/=(.*)/s);
    if (SAFE_DEFINE_NAME.test(name) && SAFE_DEFINE_VALUE.test(value)) defines[name] = value;
  };
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!;
    const long = WORDS.get(word);
    if (long) { Object.assign(options, { [long]: true }); continue; }
    if (!/^-[A-Za-z]/.test(word)) continue;
    for (let at = 1; at < word.length; at += 1) {
      const letter = word[at]!;
      const option = LETTERS.get(letter);
      if (option) Object.assign(options, { [option]: true });
      if (!WITH_VALUE.test(letter)) continue;
      const rest = word.slice(at + 1);
      const value = rest !== "" || letter === "W" ? rest : words[index += 1];
      if (letter === "D") define(value);
      break;
    }
  }
  return { ...options, ...(Object.keys(defines).length > 0 ? { defines } : {}) };
}

/** The flags as a user writes them, for a message. */
export function tassFlags(options: TassOptions): string {
  return [
    ...(options.caseSensitive ? ["-C"] : []), ...(options.ascii ? ["-a"] : []), ...(options.longBranch ? ["-B"] : []), ...(options.undocumented ? ["-i"] : []),
    ...Object.entries(options.defines ?? {}).map(([name, value]) => `-D ${name}=${value}`),
  ].map((flag) => ` ${flag}`).join("");
}
