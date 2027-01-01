# 0013. The server is reachable from its own computer only, and passwords stay out of its output

Date: 2026-12-31

Topic: Safety

Status: Accepted

## Context

The server can change files and devices, and it holds the network passwords of the devices. The check of Host and Origin protects against DNS rebinding and requests from other origins (`src/mcp-server.ts`). Why no option opens the port to the network is not documented.

Accepted on 2026-12-31 on the delegation of the maintainer, who did not name this record. After the open questions on the records, the maintainer wrote:

> "Answer any question like a principal engineer would"

## Decision

- The default transport is stdio. The optional HTTP transport listens on `127.0.0.1` and refuses other Host and Origin values. No option opens it to the network.
- Standard output carries only the MCP protocol; logs go to standard error.
- Passwords do not appear in results, logs, diagnostics or errors. A configuration snapshot or diff holds them only with `includeSecretValues`.
- A password is sent only to the device for which it was configured.

## Consequences

- Use from another computer needs a tunnel that the user sets up.
- Without `C64BRIDGE_HTTP_TOKEN` every local process can call the HTTP port; the server warns about it.

## How it is checked

`test/mcpServerHttp.test.mjs`, `test/secretRedaction.test.mjs`, `test/configSecretRedaction.test.mjs` and `test/config.test.mjs`.

## Links

- [src/mcp-server.ts](../../src/mcp-server.ts)
- [src/redact.ts](../../src/redact.ts)
- [src/bootstrap/stdio-logger.ts](../../src/bootstrap/stdio-logger.ts)
- [src/config.ts](../../src/config.ts)
- [SECURITY.md](../../SECURITY.md)
