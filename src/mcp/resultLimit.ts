/**
 * The limit for the text of a result. A client sends every result again with each later request, so a long one is
 * written to a file, and the client gets its beginning, its end and the path. The structured data stays complete.
 */
import { shortenText, type ShortenedText } from "./shortenText.js";
import { writeSessionArtifact } from "../runArtifacts.js";

/** A smaller limit leaves no room for the note with the path. */
const MIN_LIMIT = 500;
/** Characters of the text of one result. */
export const RESULT_TEXT_LIMIT = 4000;
/** Another limit in characters; 0 returns every result complete, for a client that cannot read files of this computer. */
export const RESULT_LIMIT_ENV_VAR = "C64BRIDGE_MAX_RESULT_CHARS";

/** The limit in characters that the environment sets, or the general one. */
export function resultLimit(env: NodeJS.ProcessEnv = process.env): number {
  const text = env[RESULT_LIMIT_ENV_VAR]?.trim();
  if (!text || !/^\d+$/.test(text)) return RESULT_TEXT_LIMIT;
  return Number(text) === 0 ? Infinity : Math.max(Number(text), MIN_LIMIT);
}

/** The text within `own` characters, or within the general limit. `name` goes into the name of the file. Without a file to write to, the text stays complete. */
export function limitResultText(text: string, name = "result", own?: number, env: NodeJS.ProcessEnv = process.env): string {
  const limit = own ?? resultLimit(env);
  if (text.length <= limit) return text;
  let file: string;
  try { file = writeSessionArtifact(`${name.replace(/[^\w.-]+/g, "-")}.txt`, text); }
  catch { return text; }
  const note = ({ shownLines, lines }: ShortenedText) =>
    `[${shownLines < lines ? `${shownLines} of ${lines} lines` : "Long lines cut"}, ${text.length} characters in all. Complete: ${file}]`;
  const reserve = note({ text, shownLines: 0, lines: text.length }).length + 1;
  const short = shortenText(text, Math.max(limit - reserve, 200));
  return `${short.text}\n${note(short)}`;
}
