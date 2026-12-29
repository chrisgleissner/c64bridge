# Examples

| Directory | Purpose | Shipped in the npm package | Served to the LLM |
| --- | --- | --- | --- |
| [`starfall/`](starfall/README.md) | Reference game and template for new games. It follows the `c64://gamedev/index` conventions: `c64project.json`, test hook, crash record and scenarios. | Yes | Yes, as `c64://gamedev/exemplar` and `c64://gamedev/exemplar/<path>` |
| [`pulse-guard/`](https://github.com/chrisgleissner/c64bridge/tree/main/examples/pulse-guard) | SIDSource music showcase game with build, record, render and verify scripts. It is not a template. It has its own conventions (no test hook, no project manifest). | No | No |

The MCP server serves exactly one game pattern to the LLM, Starfall. Pulse Guard is not an MCP resource and is not in the knowledge or RAG index.
