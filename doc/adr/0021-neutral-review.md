# 0021. A change that touches a record needs a neutral review before merge

Date: 2026-12-31

Topic: Process

Status: Accepted

## Context

The maintainer, 2026-12-31:

> "The reviewer works for me, not for the lead, and did not write the work."

> "It writes PASS or BLOCK with commit, evidence and what was not checked. Only I overrule a BLOCK."

> "For all later work: no merge and no claim of success on a change that touches an ADR without such a review. Nobody loosens a test, threshold or measure to reach a result."

## Decision

- A change that touches a record is not merged and not called a success without a neutral review.
- The reviewer did not write the work and works for the maintainer.
- The reviewer checks: does the code follow the record; is a reason or rule invented; is an important decision missing; are the words of the maintainer weakened; can the tests be bypassed.
- The verdict is PASS or BLOCK, with the commit, the evidence and what was not checked.
- Only the maintainer overrules a BLOCK.

## Consequences

- The review comes in addition to the tests and to the adversarial review in CONTRIBUTING.md.

## How it is checked

No test enforces it. The pull request template asks for the verdict.

## Links

- [CONTRIBUTING.md](../../CONTRIBUTING.md)
- [.github/pull_request_template.md](../../.github/pull_request_template.md)
- [Check a change](README.md#check-a-change)
