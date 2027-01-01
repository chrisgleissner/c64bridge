@AGENTS.md

## Decision records

The overview and the records on direction and process are imported here. Read the other records in `doc/adr/` as well before you propose, write or review a change.

@doc/adr/README.md
@doc/adr/0001-measurable-benefit.md
@doc/adr/0002-scope-of-the-product.md
@doc/adr/0003-limits-of-the-benefit.md
@doc/adr/0004-publish-complete-measurements.md
@doc/adr/0020-decisions-are-recorded-and-binding.md
@doc/adr/0021-neutral-review.md
@doc/adr/0022-new-interface-element-needs-a-record.md

## Claude Code

- Keep this file small and treat `AGENTS.md` as the shared cross-tool contract.
- Put Claude-specific reusable rules in `.claude/rules/` only.
- Use `.github/skills/*/SKILL.md` as the execution source of truth for every workflow.
