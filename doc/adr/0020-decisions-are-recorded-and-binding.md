# 0020. Important decisions are recorded here and bind every language model

Date: 2026-12-31

Topic: Process

Status: Accepted

## Context

Most changes to this project are written by language models that start without knowledge of earlier decisions. Such a model can undo a decision without noticing it, for example by adding a tool or by loosening a limit. The decisions therefore stand in the repository, in a form that every model reads before it works.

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
