# VICE support matrix

The [generated tool tables](../../README.md#tools) show operation-level compatibility. <!-- A:VICE-001 -->
A checkmark in the VICE column means the operation is exposed by the public VICE backend. <!-- A:VICE-002 -->
Calls to operations outside that compatibility list return `unsupported_platform`. <!-- A:VICE-003 -->

VICE uses its Binary Monitor and emulator resources for program execution, memory and screen access, input, debugging, snapshots, and supported drive operations. <!-- A:VICE-004 -->
Ultimate REST features such as file system searches on the device, flash configuration, streaming, and printing require an Ultimate backend. <!-- A:VICE-005 -->
See the individual operation rows for differences within a tool.

The runtime registry in [`src/tools/registry/`](../../src/tools/registry/) supplies the platform metadata for the generated tables and [static MCP interface](../../mcp/). <!-- A:VICE-006 -->
Builds regenerate both, and the package check in CI verifies they are current. <!-- A:VICE-007 -->
Mock-only experiments can be exercised in tests before they become part of the public VICE contract. <!-- A:VICE-008 -->

[VICE setup](../../README.md#vice-setup) · [Binary Monitor reference](../../data/vice/vice-binary-monitor-spec.md)
