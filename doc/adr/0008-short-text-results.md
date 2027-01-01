# 0008. A result is short text that leaves out no fact

Date: 2026-12-31

Topic: Tools

Status: Accepted

## Context

A client sends every result again with each later request, so a long result is paid many times. Some clients drop the text of a result when it also has `structuredContent` (CONTRIBUTING.md).

Accepted on 2026-12-31 on the delegation of the maintainer, who did not name this record. After the open questions on the records, the maintainer wrote:

> "Answer any question like a principal engineer would"

## Decision

- A result is sent as short text lines. `structuredContent` is sent only with `C64BRIDGE_STRUCTURED_CONTENT=1`.
- The text has at most 4,000 characters. A longer one is written to a file, and the answer has an excerpt and the path. `C64BRIDGE_MAX_RESULT_CHARS` sets another limit, and `0` lifts it for a client that cannot read files of the computer.
- The text states every fact that the handler returns. Bulk data, such as raw pixels, is sent only on request.
- A result that was cut says so.

## Consequences

- A handler returns data; the server writes the text. A handler does not send JSON as text.
- A client that needs the data as JSON has to set the variable.

## How it is checked

`test/wireResultCompleteness.test.mjs` (no fact lost, no JSON in the text) and `test/resultLimit.test.mjs`.

## Links

- [src/mcp/resultLimit.ts](../../src/mcp/resultLimit.ts)
- [src/mcp/resultText.ts](../../src/mcp/resultText.ts)
- [test/wireResultCompleteness.test.mjs](../../test/wireResultCompleteness.test.mjs)
- [CONTRIBUTING.md](../../CONTRIBUTING.md)
