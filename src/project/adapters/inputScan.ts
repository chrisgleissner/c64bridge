import fs from "node:fs";
import path from "node:path";
import { ToolValidationError } from "../../tools/errors.js";
import { isWithin } from "../../hostPaths.js";

const MAX_INCLUDE_DEPTH = 32;
const MAX_SCANNED_FILES = 2000;

export interface InputDirective {
  /**
   * Matches one source line. Group 1 is the directive name without the dot, group 2 the rest of the line
   * (starting with the file argument).
   */
  pattern: RegExp;
  /** Lower-case names of directives that read binary data; their files are checked but not scanned further. */
  binary: ReadonlySet<string>;
}

/**
 * Refuses sources that read files outside the project directory, for assemblers that resolve `.include` and
 * binary-include directives themselves (64tass, ca65). Every directive in the `roots` and in the files they
 * include must take a plain string literal as its first argument; the file it names (relative to the including
 * file) must exist inside the project directory after links are resolved. Limitation: the scan is textual. A path
 * built by an expression, a macro parameter or a symbol is refused because it cannot be checked, and a directive
 * in a skipped conditional branch is checked as well.
 */
export function checkProjectInputs(projectDir: string, roots: readonly string[], directive: InputDirective): void {
  const seen = new Set<string>();
  const visit = (file: string, depth: number): void => {
    if (seen.has(file)) return;
    seen.add(file);
    if (seen.size > MAX_SCANNED_FILES || depth > MAX_INCLUDE_DEPTH) throw new ToolValidationError("The sources include too many files or nest includes too deeply.", { path: "$.sources" });
    const rel = path.relative(projectDir, file);
    for (const [index, line] of fs.readFileSync(file, "utf8").split(/\r?\n/).entries()) {
      const m = directive.pattern.exec(line);
      if (!m) continue;
      const name = m[1]!.toLowerCase();
      const where = `${rel}:${index + 1}`;
      const literal = /^\s*(?:"([^"]*)"|'([^']*)')\s*(?:,|;|$)/.exec(m[2]!);
      if (!literal) throw new ToolValidationError(`${where}: .${name} must name its file with a plain string literal; an expression cannot be checked.`, { path: where });
      const requested = literal[1] ?? literal[2]!;
      let real: string;
      try {
        real = fs.realpathSync(path.resolve(path.dirname(file), requested));
      } catch {
        // A missing file is reported by the assembler, but only for a path that stays inside the project.
        if (!isWithin(projectDir, path.resolve(path.dirname(file), requested))) throw new ToolValidationError(`${where}: ${requested} is outside the project directory.`, { path: where });
        continue;
      }
      if (!isWithin(projectDir, real)) throw new ToolValidationError(`${where}: ${requested} is outside the project directory.`, { path: where });
      if (!directive.binary.has(name) && fs.statSync(real).isFile()) visit(real, depth + 1);
    }
  };
  for (const root of roots) visit(fs.realpathSync(path.resolve(projectDir, root)), 0);
}
