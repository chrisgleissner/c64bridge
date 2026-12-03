# Security policy

## Reporting a vulnerability

Please don't report security problems in a public issue, discussion or pull
request. Report them privately through
[GitHub's private vulnerability reporting](https://github.com/chrisgleissner/c64bridge/security/advisories/new).

Include the C64 Bridge version, the backend (`c64u`, `u2` or `vice`), the
transport (stdio or `--http`), the access mode (`C64BRIDGE_ACCESS`), and the
steps to reproduce the problem. Remove passwords and tokens from anything you
attach.

The maintainer will reply in the advisory, agree a fix and a release with you,
and credit you in the advisory unless you prefer not to be named.

## Supported versions

Fixes are made on `main` and published in the next release. Only the latest
release on npm is supported.

## Scope

Examples of problems in scope:

- a tool call that reads or writes a host file outside the allowed <!-- A:TOOL-854 -->
  directories (`C64BRIDGE_ALLOWED_DIRS`)
- an operation that runs although `C64BRIDGE_ACCESS` should block it <!-- A:TOOL-855 -->
- the HTTP transport accepting requests it should refuse: a missing or wrong <!-- A:TOOL-856 -->
  `C64BRIDGE_HTTP_TOKEN`, or a non-loopback Host or Origin header
- credentials, such as the network password, appearing in results, logs or <!-- A:TOOL-857 -->
  snapshots where they should be redacted

The Ultimate firmware, VICE and MCP clients are separate projects; report
problems in them to those projects.
