import fs from "node:fs";
import path from "node:path";
import { ToolValidationError } from "../../tools/errors.js";
import { isWithin } from "../../hostPaths.js";

const MAX_INCLUDE_DEPTH = 32;
const MAX_SCANNED_FILES = 2000;

/**
 * Real path of `p` as the operating system resolves it: segment by segment, so a symbolic link is followed before a
 * following `..` is applied (`link/..` is the parent of the link target, not the directory holding the link). Bun's
 * `fs.realpathSync.native` shortens `link/..` as text, so neither realpath variant is used on a string with `..`.
 * Throws like `fs.realpathSync` when a segment does not exist.
 */
export function physicalRealpath(p: string): string {
  const absolute = path.isAbsolute(p) ? p : `${process.cwd()}${path.sep}${p}`;
  const root = path.parse(absolute).root;
  let current = fs.realpathSync(root);
  for (const segment of absolute.slice(root.length).split(/[\\/]+/)) {
    if (segment === "" || segment === ".") continue;
    current = segment === ".." ? path.dirname(current) : fs.realpathSync(path.join(current, segment));
  }
  return current;
}

/**
 * Resolves an include target the way the operating system does: symbolic links in the directory part are followed
 * before `..` is applied, so `link/../x` is not shortened to `x`. The parent directory is resolved with the native
 * realpath, then the last segment is joined and, when the file exists, resolved as well. Returns undefined for a
 * file whose directory does not exist and that lies lexically inside the project (the assembler reports it).
 */
function resolveInclude(projectDir: string, fromDir: string, requested: string): { path: string; exists: boolean } | undefined {
  const joined = path.isAbsolute(requested) ? requested : `${fromDir}${path.sep}${requested}`;
  const last = requested.split(/[\\/]/).filter((s) => s !== "").pop() ?? "";
  let candidate: string;
  try {
    if (last === "" || last === "." || last === ".." || /[\\/]$/.test(requested)) {
      candidate = physicalRealpath(joined);
    } else {
      const parent = physicalRealpath(joined.slice(0, joined.length - last.length).replace(/[\\/]+$/, "") || path.sep);
      candidate = path.join(parent, last);
    }
  } catch {
    // A missing file is reported by the assembler, but only for a path that stays inside the project.
    const lexical = path.resolve(fromDir, requested);
    if (!isWithin(projectDir, lexical)) return { path: lexical, exists: false };
    return undefined;
  }
  try {
    return { path: physicalRealpath(candidate), exists: true };
  } catch {
    return isWithin(projectDir, candidate) ? undefined : { path: candidate, exists: false };
  }
}

export interface InputUse {
  readonly name: string;
  readonly rest: string;
  /** A function call: the file stands in parentheses. */
  readonly call?: boolean;
}

export interface CheckInputsOptions {
  /** Whether a file outside the project directory may be read as well; `real` has no symbolic links. Default: none may. */
  readonly permits?: (real: string) => boolean;
  /** Directories in which the assembler looks for a file that is not beside the including one, in this order. */
  readonly search?: readonly string[];
  /** The name of a file for messages. Default: the path in the project directory. */
  readonly nameOf?: (file: string) => string;
  /** A line that ends in a backslash goes on in the next one. */
  readonly continued?: boolean;
}

export interface InputDirective {
  /** What a source line reads: the directive or function name without a dot, and the text behind it, which begins with the file argument. */
  uses(line: string): Iterable<InputUse>;
  /** Lower-case names of directives that read binary data; their files are checked but not scanned further. */
  binary: ReadonlySet<string>;
}

/** The lines with their numbers; with `continued` a line and those that continue it are one, with the number of the first. */
function* sourceLines(text: string, continued: boolean): Generator<{ number: number; text: string }> {
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const number = index + 1;
    let line = lines[index]!;
    while (continued && line.endsWith("\\") && index + 1 < lines.length) line = line.slice(0, -1) + lines[index += 1]!;
    yield { number, text: line };
  }
}

/**
 * Refuses sources that read files outside the project directory, for assemblers that resolve `.include` and
 * binary-include directives themselves (64tass, ca65). Every directive in the `roots` and in the files they
 * include must take a plain string literal as its first argument; the file it names (relative to the including
 * file, else to a directory of `search`) must lie inside the project directory after links are resolved. The result
 * tells whether every named file was found. Limitation: the scan is textual. A path
 * built by an expression, a macro parameter or a symbol is refused because it cannot be checked, and a directive
 * in a skipped conditional branch is checked as well.
 */
export function checkProjectInputs(projectDir: string, roots: readonly string[], directive: InputDirective, options: CheckInputsOptions = {}): { complete: boolean } {
  const permits = (real: string) => isWithin(projectDir, real) || options.permits?.(real) === true;
  const seen = new Set<string>();
  let complete = true;
  const visit = (file: string, depth: number): void => {
    if (seen.has(file)) return;
    seen.add(file);
    if (seen.size > MAX_SCANNED_FILES || depth > MAX_INCLUDE_DEPTH) throw new ToolValidationError("The sources include too many files or nest includes too deeply.", { path: "$.sources" });
    const rel = options.nameOf?.(file) ?? path.relative(projectDir, file);
    for (const { number, text } of sourceLines(fs.readFileSync(file, "utf8"), options.continued === true)) {
      for (const { name, rest, call } of directive.uses(text)) {
        const where = `${rel}:${number}`;
        const literal = (call ? /^\s*(?:"([^"]*)"|'([^']*)')\s*[,)]/ : /^\s*(?:"([^"]*)"|'([^']*)')\s*(?:,|;|$)/).exec(rest);
        if (!literal) throw new ToolValidationError(`${where}: ${call ? `${name}()` : `.${name}`} must name its file with a plain string literal; an expression cannot be checked.`, { path: where });
        const requested = literal[1] ?? literal[2]!;
        // The assembler reads the first file that exists. Without one, no directory may lead to a place outside.
        const places = [path.dirname(file), ...(options.search ?? [])].map((directory) => resolveInclude(projectDir, directory, requested));
        const found = places.find((place) => place?.exists);
        for (const place of found ? [found] : places) {
          if (place && !permits(place.path)) throw new ToolValidationError(`${where}: ${requested} is outside the project directory.`, { path: where });
        }
        if (!found) complete = false;
        else if (!directive.binary.has(name) && fs.statSync(found.path).isFile()) visit(found.path, depth + 1);
      }
    }
  };
  for (const root of roots) {
    const real = fs.realpathSync(path.resolve(projectDir, root));
    if (!isWithin(projectDir, real)) throw new ToolValidationError(`${root} is outside the project directory.`, { path: "$.sources" });
    visit(real, 0);
  }
  return { complete };
}
