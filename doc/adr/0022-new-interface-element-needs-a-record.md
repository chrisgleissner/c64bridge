# 0022. A new element of the public interface needs an accepted record

Date: 2026-12-31

Topic: Process

Status: Accepted

## Context

The maintainer, 2026-12-31:

> "Where a schema, public interface or format exists: a new element fails until an accepted record covers it."

> "Accepted is only what I said or approved."

## Decision

A new element of a schema, public interface or format fails the tests until an accepted record covers it.

## Consequences

- [Write a record](README.md#write-a-record) shows how a record names the elements that it covers.
- A proposed record does not cover anything yet.
- Elements that no test checks yet are listed in the [overview](README.md#not-met-yet).

## How it is checked

`test/publicInterface.test.mjs` compares the interface that the code offers with the accepted records and with `test/fixtures/public-interface.json`, the list of the elements that existed on 2026-12-31. This list does not grow. It is guarded by a checksum in the test; that nobody changes both depends on review.

## Links

- [test/publicInterface.test.mjs](../../test/publicInterface.test.mjs)
- [test/fixtures/public-interface.json](../../test/fixtures/public-interface.json)
- [CONTRIBUTING.md](../../CONTRIBUTING.md)
