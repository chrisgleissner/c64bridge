# 0025. A stream of another program is not taken over

Date: 2026-12-31

Topic: Safety

Status: Accepted

## Context

Several programs can use one device, and the device sends a stream to one receiver on each link. Taking over or stopping a stream interrupts the work of whoever receives it (`src/streamLink.ts`).

Accepted on 2026-12-31 on the delegation of the maintainer, who did not name this record. After the open questions on the records, the maintainer wrote:

> "Answer any question like a principal engineer would"

## Decision

- A capture or a stream start does not replace a stream that another program receives. When no link is free, it starts nothing and names the receivers.
- `c64_stream` `stop` leaves a stream that another client has taken over, and says so. It ends such a stream only when the call names its receiver in `target`.
- Only the person who runs the server can allow a start to replace such a stream, with `C64BRIDGE_STREAM_TAKEOVER=1`. A capture then gives the stream back.

## Consequences

- A capture can be refused although the device could serve it.

## How it is checked

`test/streamOwnership.test.mjs`, `test/streamLinks.test.mjs` and `test/streamRecords.test.mjs`.

## Links

- [src/streamLink.ts](../../src/streamLink.ts)
- [test/streamOwnership.test.mjs](../../test/streamOwnership.test.mjs)
- [README.md](../../README.md)
