import fs from "node:fs";
import path from "node:path";
import { ToolValidationError } from "../../tools/errors.js";
import { isWithin } from "../../hostPaths.js";

const MAX_INCLUDE_DEPTH = 32;
const MAX_SCANNED_FILES = 2000;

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
      candidate = fs.realpathSync.native(joined);
    } else {
      const parent = fs.realpathSync.native(joined.slice(0, joined.length - last.length).replace(/[\\/]+$/, "") || path.sep);
      candidate = path.join(parent, last);
    }
  } catch {
    // A missing file is reported by the assembler, but only for a path that stays inside the project.
    const lexical = path.resolve(fromDir, requested);
    if (!isWithin(projectDir, lexical)) return { path: lexical, exists: false };
    return undefined;
  }
  try {
    return { path: fs.realpathSync.native(candidate), exists: true };
  } catch {
    return isWithin(projectDir, candidate) ? undefined : { path: candidate, exists: false };
  }
}

export interface InputDirective {
  /**
   * Matches one source line; with several patterns the first that matches is used. Group 1 is the directive name
   * (without the dot of an assembler directive), group 2 the rest of the line, starting with the file argument.
   */
  pattern: RegExp | readonly RegExp[];
  /** Lower-case names of directives that read binary data; their files are checked but not scanned further. */
  binary: ReadonlySet<string>;
  /** How a directive is named in messages; default `.name`. */
  label?: (name: string) => string;
}

/**
 * Refuses sources that read files outside the project directory, for toolchains that resolve include and
 * binary-include directives themselves (64tass, ca65, oscar64). Every directive in the `roots` and in the files they
 * include must take a plain string literal as its first argument; the file it names (relative to the including
 * file) must exist inside the project directory after links are resolved. Limitation: the scan is textual. A path
 * built by an expression, a macro parameter or a symbol is refused because it cannot be checked, and a directive
 * in a skipped conditional branch is checked as well.
 */
export function checkProjectInputs(projectDir: string, roots: readonly string[], directive: InputDirective): void {
  const patterns = Array.isArray(directive.pattern) ? directive.pattern as readonly RegExp[] : [directive.pattern as RegExp];
  const label = directive.label ?? ((name: string) => `.${name}`);
  const seen = new Set<string>();
  const visit = (file: string, depth: number): void => {
    if (seen.has(file)) return;
    seen.add(file);
    if (seen.size > MAX_SCANNED_FILES || depth > MAX_INCLUDE_DEPTH) throw new ToolValidationError("The sources include too many files or nest includes too deeply.", { path: "$.sources" });
    const rel = path.relative(projectDir, file);
    for (const [index, line] of fs.readFileSync(file, "utf8").split(/\r?\n/).entries()) {
      const m = patterns.map((pattern) => pattern.exec(line)).find((match) => match !== null);
      if (!m) continue;
      const name = m[1]!.toLowerCase();
      const where = `${rel}:${index + 1}`;
      const literal = /^\s*(?:"([^"]*)"|'([^']*)')\s*(?:[,;)/]|$)/.exec(m[2]!);
      if (!literal) throw new ToolValidationError(`${where}: ${label(name)} must name its file with a plain string literal; an expression cannot be checked.`, { path: where });
      const requested = literal[1] ?? literal[2]!;
      const real = resolveInclude(projectDir, path.dirname(file), requested);
      if (real === undefined) continue;
      if (!isWithin(projectDir, real.path)) throw new ToolValidationError(`${where}: ${requested} is outside the project directory.`, { path: where });
      if (real.exists && !directive.binary.has(name) && fs.statSync(real.path).isFile()) visit(real.path, depth + 1);
    }
  };
  for (const root of roots) {
    const real = fs.realpathSync(path.resolve(projectDir, root));
    if (!isWithin(projectDir, real)) throw new ToolValidationError(`${root} is outside the project directory.`, { path: "$.sources" });
    visit(real, 0);
  }
}
