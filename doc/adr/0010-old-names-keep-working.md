# 0010. A renamed tool, operation or address keeps its old name, and a break is named in the changelog

Date: 2026-12-31

Topic: Tools

Status: Accepted

## Context

Tools, arguments and resource addresses are written into prompts, scripts and client settings. The score operations moved from `c64_sound` to `c64_sidsource` in 1.9.0, and SIDWave was renamed to SIDSource; the old names still work. The reason is not documented. The maintainer has not stated a rule on compatibility; this rule is derived from the project.

Accepted on 2026-12-31 on the delegation of the maintainer, who did not name this record. After the open questions on the records, the maintainer wrote:

> "Answer any question like a principal engineer would"

## Decision

- When a name changes, calls with the old name keep working: tools, operations, arguments, task keys, `c64://` addresses and settings. Only the new name is listed.
- The access mode and the effect of an old name are those of the new one.
- A change that breaks a call, such as a refused argument, is listed under "Breaking Changes" in `CHANGELOG.md`. The project has made such changes in minor and in patch versions (1.3.1, 1.3.2).

## Consequences

- Old names are collected in one place for calls and one for addresses.
- Behaviour can change in any version. Only names are kept.

## How it is checked

`test/sidsourceToolAlias.test.mjs` for the renamed tools. No test notices the removal of a name in general; this depends on review.

## Links

- [test/sidsourceToolAlias.test.mjs](../../test/sidsourceToolAlias.test.mjs)
- [src/tools/registry/sidsource.ts](../../src/tools/registry/sidsource.ts)
- [src/mcp-server.ts](../../src/mcp-server.ts)
- [src/config.ts](../../src/config.ts)
- [CHANGELOG.md](../../CHANGELOG.md)
