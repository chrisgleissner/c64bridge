# 0003. No measured model does worse with C64 Bridge than without it

Date: 2026-12-31

Topic: Direction

Status: Proposed

## Context

[0001](0001-measurable-benefit.md) demands a measurable benefit in time, quality and tokens with a variety of models, but names no numbers. Without limits, a series could be read as a success although one model or one task kind got worse. The limits below make the demand testable.

## Decision

For each measured model, over the whole published task set and with the same tasks, computer and time limit on both sides:

- Tokens: the total with C64 Bridge is lower than without it.
- Time: the total time with C64 Bridge is lower than without it.
- Quality: the result of the checkers and of a reviewer who does not know the side is not lower on any task, and higher over all tasks.
- Each task runs at least three times on each side.

A published series is complete: an interrupted series is finished first, and every task and run of it is published, those included in which C64 Bridge was not better. Leaving out a remark does not make an incomplete series complete.

## Consequences

- A model that misses one limit blocks the claim of a benefit for that model.
- Not met yet: `main` has no measurement, so none of these limits is shown to hold.

## How it is checked

No test enforces it. A benchmark run and a neutral review decide.

## Links

- [0001](0001-measurable-benefit.md)
- [0004](0004-publish-complete-measurements.md)
