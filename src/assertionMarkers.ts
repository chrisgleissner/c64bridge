/*
C64 Bridge - assertion marker stripping
GPL-2.0-only
*/

/**
 * Assertion markers (`<!-- A:UCI-011 A:UCI-012 -->`) tie a statement in the Markdown knowledge to the
 * registry in doc/knowledge/assertions. They are for maintainers; agents must not pay tokens for them.
 * The marker and one space before it are removed; any other HTML comment is left untouched.
 */
const ASSERTION_MARKER_RE = / ?<!--[ \t]*A:[A-Z]+-\d+[a-z]?(?:[ \t]+A:[A-Z]+-\d+[a-z]?)*[ \t]*-->/g;

export function stripAssertionMarkers(text: string): string {
  return text.includes("<!--") ? text.replace(ASSERTION_MARKER_RE, "") : text;
}
