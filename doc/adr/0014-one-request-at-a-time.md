# 0014. A device gets one REST request at a time, and a change is sent once

Date: 2026-12-31

Topic: Safety

Status: Accepted

## Context

Several tool calls, tasks and clients in the server can address the same device. The Ultimate firmware serves REST requests on a single thread, so the server sends every request to one device through one queue (comment on `RequestQueue` in `src/loggingHttpClient.ts`).

Accepted on 2026-12-31 on the delegation of the maintainer, who did not name this record. After the open questions on the records, the maintainer wrote:

> "Answer any question like a principal engineer would"

## Decision

- All REST requests to one device pass one queue (`RequestQueue`), whichever part of the server sends them.
- A request that changes something is not repeated when its connection ends without an answer, because the device may have carried it out.
- Tools do not create an HTTP client of their own for a device.

## Consequences

- Calls to one device do not run in parallel.
- Streams (UDP) and file uploads (FTP) use their own connections and are outside the queue.

## How it is checked

`test/transportHardening.test.mjs` (cases R-06) and `test/requestSentOnce.test.mjs`. A new client outside the queue is not noticed; this depends on review.

## Links

- [src/loggingHttpClient.ts](../../src/loggingHttpClient.ts)
- [src/device.ts](../../src/device.ts)
- [test/transportHardening.test.mjs](../../test/transportHardening.test.mjs)
- [test/requestSentOnce.test.mjs](../../test/requestSentOnce.test.mjs)
