# 0004. Benefits are published after an improvement, with measurements that need no provisions

Date: 2026-12-31

Topic: Direction

Status: Accepted

## Context

Readers decide by the README and the GitHub page whether the server is worth its tokens, so the measurements belong there, in a form that is understood without knowledge of the benchmark. A figure from an interrupted series, or one with a list of excuses, misleads the reader and harms the trust in all other figures.

## Decision

- Upon a significant improvement of C64 Bridge, the README and the GitHub page show its benefits, with the measurements in a form that is easy to understand.
- The comparison with and without C64 Bridge is shown prominently in the README when it shows a benefit. Until then C64 Bridge is improved first.
- Published results carry no provisions.
- What was not measured is reported as unmeasured.
- Nobody loosens a test, threshold or measure to reach a result.
- A good figure that breaks a record in this folder counts as a failure.

## Consequences

- An improvement comes before its publication.
- [0003](0003-limits-of-the-benefit.md) proposes what a complete series is.
- What is not met yet is listed in the [overview](README.md#not-met-yet).

## How it is checked

No test on `main` enforces it. It depends on review.

## Links

- [README.md](../../README.md)
- [site](../../site)
- [0001](0001-measurable-benefit.md)
