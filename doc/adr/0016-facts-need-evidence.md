# 0016. Every technical fact that is served can be traced to evidence

Date: 2026-12-31

Topic: Knowledge

Status: Accepted

## Context

Agents act on the served facts without checking them (CONTRIBUTING.md). A wrong address or cycle count becomes a fault in the program of a user, where its source is hard to find. Much of the C64 literature repeats errors, and a model can state a wrong fact as surely as a right one, so a statement without evidence is not enough.

## Decision

- A technical statement in `data/`, a skill, the README or `AGENTS.md` has a marker `A:<DOMAIN>-<nnn>` and a row in `doc/knowledge/assertions/` that names target and evidence.
- Evidence is source code of a named version, ROM bytes, a publication, a VICE experiment or a measurement on a device. Another document of this repository, a mock or a passing call is not evidence.
- What was derived and not measured says so.
- A number is not used again after its statement is removed.

## Consequences

- A changed fact costs more work than the change of its text.
- A measurement on a device is stored in `evidence/ledger.jsonl`; a pull request that adds rows is merged with a merge commit.

## How it is checked

`npm run knowledge:check`, which is part of `npm test`, and the tests in `test/knowledge/`. A new statement without a marker is not always noticed; this depends on review.

## Links

- [doc/knowledge/conventions.md](../../doc/knowledge/conventions.md)
- [scripts/knowledge.mjs](../../scripts/knowledge.mjs)
- [evidence/ledger.jsonl](../../evidence/ledger.jsonl)
- [CONTRIBUTING.md](../../CONTRIBUTING.md)
