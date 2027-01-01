# 0006. Tools are grouped by domain, and each job has one default way

Date: 2026-12-31

Topic: Tools

Status: Accepted

## Context

An agent sees every tool definition in its context. CONTRIBUTING.md gives the reason: every extra tool costs context and adds a chance of a wrong choice. The server once had about 88 single-purpose tools and was consolidated.

Accepted on 2026-12-31 on the delegation of the maintainer, who did not name this record. After the open questions on the records, the maintainer wrote:

> "Answer any question like a principal engineer would"

## Decision

- Each tool covers one domain, is named `c64_<domain>` and selects its operation with `op`. `c64_batch` is the one tool without `op`.
- A new capability is a new operation of the tool of its domain. A new tool needs a new domain.
- One call does what an agent wants done; an operation is not a copy of a REST endpoint.
- Nothing is added that an existing operation does. Two operations that an agent could confuse are a defect.
- A document or skill names one default for each job, and an alternative only with the condition for its use.

## Consequences

- An operation that almost fits is extended.
- The tools stay few (20 on the date of this record) and the operations are many (179).

## How it is checked

`test/toolListingText.test.mjs` checks that the words of a request find its tool. The interface test of [0022](0022-new-interface-element-needs-a-record.md) stops a new tool or operation without a record. Whether two operations do the same job depends on review.

## Links

- [src/tools/registry/index.ts](../../src/tools/registry/index.ts)
- [CONTRIBUTING.md](../../CONTRIBUTING.md)
- [data/gamedev/tools.md](../../data/gamedev/tools.md)
- [doc/plans/tool-consolidation/plan.md](../../doc/plans/tool-consolidation/plan.md)
