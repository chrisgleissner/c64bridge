# 0015. Knowledge is in resources and workflows are in skills only

Date: 2026-12-31

Topic: Knowledge

Status: Accepted

## Context

Tool descriptions are sent with every request; resources and skills are read when they are needed. `.github/copilot-instructions.md` calls a tool sequence outside the skills a defect.

Accepted on 2026-12-31 on the delegation of the maintainer, who did not name this record. After the open questions on the records, the maintainer wrote:

> "Answer any question like a principal engineer would"

## Decision

- C64 and device knowledge is in `data/` and is served as `c64://` resources. It is not in tool descriptions.
- The steps of a workflow are only in `.github/skills/*/SKILL.md`. Prompts and agent files name the skill and do not repeat its steps.
- The skills are served from one catalogue, as `skill://` and `c64://skills/<name>`.
- Documents for contributors, such as this folder, are not served, not indexed for the search and not packaged.

## Consequences

- A change of an operation includes its skill.
- An agent needs one more read before it has a detail.

## How it is checked

`test/skillCatalogue.test.mjs` checks the names of tools and operations in the skills. `npm run knowledge:check` compares what is served, indexed and packaged with `doc/knowledge/inventory.tsv`. Whether a prompt repeats steps depends on review.

## Links

- [.github/copilot-instructions.md](../../.github/copilot-instructions.md)
- [src/mcp/skills.ts](../../src/mcp/skills.ts)
- [src/rag/knowledgeIndex.ts](../../src/rag/knowledgeIndex.ts)
- [src/prompts/registry.ts](../../src/prompts/registry.ts)
- [CONTRIBUTING.md](../../CONTRIBUTING.md)
