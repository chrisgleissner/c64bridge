/** Texts for the keyboard buffer of the KERNAL: characters and {TOKEN} names as PETSCII codes. */
import { lookupNamedPetscii, petsciiControlName } from "../petscii.js";
import { ToolValidationError } from "./errors.js";

// {TOKEN} names and codes come from the shared control-code table in ../petscii.ts (also used
// for BASIC text), so both tools accept the same names. Bytes are queued through KERNAL
// keyboard-buffer injection on both C64U and VICE.
export function validTokenNames(): string[] {
  const names: string[] = [];
  for (let code = 0; code < 256; code += 1) {
    const name = petsciiControlName(code);
    if (name !== undefined) names.push(`{${name.replace(/ /g, "_").toUpperCase()}}`);
  }
  return names;
}

// ASCII a-z are shifted graphics characters in PETSCII, so typed "print" would
// reach BASIC as graphics and give ?SYNTAX ERROR. Literal letters are therefore
// sent as the unshifted PETSCII letters $41-$5A; {tokens} keep their codes.
// Newline is RETURN, also when it arrives as the two characters \n: a caller that escapes its JSON twice sends that, and
// the C64 has no backslash ({$5C} types the pound sign). Any other character without a PETSCII equivalent, and any
// unknown {TOKEN}, is rejected instead of being typed as something else.
function describeChar(char: string): string {
  const codePoint = char.codePointAt(0) ?? 0;
  return `'${codePoint < 0x20 ? "" : char}' (U+${codePoint.toString(16).toUpperCase().padStart(4, "0")})`;
}

/** Names of keys whose character has another name, or none, in the token table. */
export const KEY_ALIASES = new Map([["SPACE", 0x20], ["ENTER", 0x0d]]);

export function expandPetsciiTokens(text: string, path = "$.text"): string {
  return text.replace(/\{([^}]+)\}|\r\n|\\r\\n|\\[nr]|[\s\S]/gu, (match: string, token: string | undefined, offset: number) => {
    if (token === undefined) {
      if (/^(?:[\r\n]+|(?:\\[nr])+)$/.test(match)) {
        return String.fromCharCode(13);
      }
      const code = match.codePointAt(0) ?? 0;
      if (code >= 0x61 && code <= 0x7a) {
        return match.toUpperCase();
      }
      if (code >= 0x20 && code <= 0x7e) {
        return match;
      }
      throw new ToolValidationError(
        `Character ${describeChar(match)} at position ${offset + 1} of the text has no PETSCII mapping. Use printable ASCII, \\n for RETURN, or a {TOKEN}.`,
        { path },
      );
    }
    const upper = token.trim().toUpperCase();
    const code = lookupNamedPetscii(upper);
    if (code !== undefined) {
      return String.fromCharCode(code);
    }
    // Numeric form: {$1D} or {29}. Anchored, so {12AB} is not read as {12}.
    let num = NaN;
    if (/^\$[0-9A-F]{1,2}$/.test(upper)) {
      num = parseInt(upper.slice(1), 16);
    } else if (/^\d{1,3}$/.test(upper)) {
      num = parseInt(upper, 10);
    }
    if (!isNaN(num) && num >= 0 && num <= 255) {
      return String.fromCharCode(num);
    }
    throw new ToolValidationError(
      `Unknown token {${token}} at position ${offset + 1} of the text. Valid tokens: ${validTokenNames().join(", ")}, or a numeric code such as {$1D} or {29} (0-255).`,
      { path },
    );
  });
}

/** A key as the KERNAL has it in its buffer. `shifted` is the code of a capital while the lower-case character set is shown. */
export interface TypedKey { readonly code: number; readonly shifted?: number; readonly name: string }

/** The keys of a text such as `Bach{RETURN}`, for a program that is typed into one key at a time. */
export function typedKeys(text: string, path: string): TypedKey[] {
  return [...text.matchAll(/\{[^}]+\}|\r\n|\\r\\n|\\[nr]|[\s\S]/gu)].map(([part]) => {
    const alias = KEY_ALIASES.get(part.slice(1, -1).trim().toUpperCase());
    const code = alias ?? expandPetsciiTokens(part, path).charCodeAt(0);
    return { code, name: code === 13 ? "{RETURN}" : part, ...(/^[A-Z]$/.test(part) ? { shifted: code | 0x80 } : {}) };
  });
}
