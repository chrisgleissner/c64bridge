# 0021. A change that touches a record needs a neutral review before merge

Date: 2026-12-31

Topic: Process

Status: Accepted

## Context

The author of a change, person or model, tends to confirm the own work and to overlook where it departs from a record. Tests find only what they were written for, and the author can change them together with the code. A reviewer who did not write the change closes this gap.

## Decision

- A change that touches a record is not merged and not called a success without a neutral review.
- The reviewer did not write the work and works for the maintainer.
- The reviewer checks: does the code follow the record; is a reason or rule invented; is an important decision missing; is a rule of a record weakened; can the tests be bypassed.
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
