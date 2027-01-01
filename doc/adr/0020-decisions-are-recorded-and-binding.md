# 0020. Important decisions are recorded here and bind every language model

Date: 2026-12-31

Topic: Process

Status: Accepted

## Context

The maintainer, 2026-12-31:

> "Every important decision of this project is written down as an architecture decision record (ADR), those already applied included. Every language model has to read them and must not work against them."

> "every language model, subagents included, reads all ADRs before it proposes, writes or reviews a change. At a conflict it stops, names the record and asks me. No workaround, and no change of a record to fit the change. Proposed records are treated the same way until I decide."

> "An accepted record is not rewritten; a new one supersedes it. Only I accept, reject or supersede."

> "Larger changes start with a spec from a template: need, evidence, what was tried and test scenarios come before the design."

## Decision

- Important decisions are records in this folder, in the format of `_TEMPLATE.md`.
- Every language model, subagents included, reads all records before it proposes, writes or reviews a change.
- At a conflict it stops, names the record and asks the maintainer. It does not work around the record and does not change the record to fit the change.
- A proposed record is treated the same way until the maintainer decides.
- An accepted record is not rewritten. A new record supersedes it. Only the maintainer accepts, rejects or supersedes.
- A larger change starts with a spec from `_SPEC_TEMPLATE.md`: need, evidence, what was tried and test scenarios come before the design.

## Consequences

- A change can wait for a decision of the maintainer.
- The records cost tokens in every session, so they are kept short.

## How it is checked

`test/adr.test.mjs` checks numbers, format, overview, and that the agent files lead here. That a model read the records, that it stopped at a conflict, that an accepted record was not rewritten and that the maintainer set a status depend on review.

## Links

- [AGENTS.md](../../AGENTS.md)
- [CLAUDE.md](../../CLAUDE.md)
- [GEMINI.md](../../GEMINI.md)
- [.github/copilot-instructions.md](../../.github/copilot-instructions.md)
- [test/adr.test.mjs](../../test/adr.test.mjs)
