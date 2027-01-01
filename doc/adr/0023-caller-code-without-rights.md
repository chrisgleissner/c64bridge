# 0023. Code of the caller runs in a separate process without rights

Date: 2026-12-31

Topic: Safety

Status: Accepted

## Context

`c64_program run_js` runs JavaScript that the client writes, on the host. An object of the process around that code would lead it to the functions of Node, and with them to files and processes (`src/testing/code/sandbox.ts`). That would go past the access mode ([0011](0011-declared-effects-and-one-access-check.md)) and the rules for host files ([0012](0012-host-files.md)).

Node.js describes neither its permissions nor a `vm` context as a protection against malicious code (README).

Accepted on 2026-12-31 on the delegation of the maintainer, who did not name this record. After the open questions on the records, the maintainer wrote:

> "Answer any question like a principal engineer would"

## Decision

- Code of the caller does not run in the process of the server.
- It runs in a Node.js process of its own, started with `--permission` and without rights for files, other processes, worker threads and native add-ons. It gets none of the environment variables of the server, on Windows only `SystemRoot`.
- In that process it runs in a context without modules, network and timers. No object from outside this context reaches it; the only connection takes and gives strings.
- Time and memory are limited, and the process ends with the server.
- Without a suitable Node.js the operation is refused. It does not fall back to a run with more rights.

## Consequences

- The operation needs Node.js 24 or later, also when the server runs on Bun.
- The permissions of Node.js 24 do not cover the network; only the context keeps the code away from it.
- `C64BRIDGE_ACCESS=read-only` blocks the operation.

## How it is checked

`test/codeProcess.test.mjs`: no way to files, processes, modules or the network; no object of the outer process; refusal by Node itself; limits of time and memory. A new operation that runs caller code in another way is not noticed; this depends on review.

## Links

- [src/testing/code/sandbox.ts](../../src/testing/code/sandbox.ts)
- [src/testing/code/codeProcess.ts](../../src/testing/code/codeProcess.ts)
- [test/codeProcess.test.mjs](../../test/codeProcess.test.mjs)
- [README.md](../../README.md)
- [CHANGELOG.md](../../CHANGELOG.md)
