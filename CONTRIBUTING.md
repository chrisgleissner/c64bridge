# Contributing to C64 Bridge

Thanks for wanting to help! C64 Bridge is an MCP server that lets AI agents
write programs, compose music and control a Commodore 64: C64 Ultimate and
Ultimate 64 hardware, U2-family cartridges and the VICE emulator.

The short version:

1. **Small fixes:** open a pull request against `main`.
2. **Anything bigger:** open an issue first and agree the approach.
3. **Test first:** a change to behaviour comes with tests that fail without it.

## Small fixes and bigger changes

Bug fixes, small improvements, tests and documentation fixes need no
discussion. Link the issue if there is one. Not sure whether your change is
small? Ask in [Discussions (Q&A)](https://github.com/chrisgleissner/c64bridge/discussions/categories/q-a).

Open an issue **before** writing most of the code if your change:

- adds a tool, an operation (`op`), a resource, a prompt, a skill, an
  environment variable or a configuration setting
- changes how an existing operation behaves, beyond fixing a bug
- adds a runtime dependency
- writes to device storage or host files, or changes what the access modes
  (`C64BRIDGE_ACCESS`) or host path checks allow
- restructures shared code such as `src/c64Client.ts`, the tool registry or
  the task runner
- will likely exceed about 300 lines, not counting tests

Describe the problem, the backends it affects (`c64u`, `u2`, `vice`) and your
planned approach, including tool and `op` names. Once the maintainer agrees,
go ahead. A draft pull request is a fine way to show a prototype.

Keep work easy to merge: one problem per issue, at most one issue per pull
request, no scope changes once review starts, and each pull request standing
on its own against current `main`.

The maintainer, @chrisgleissner, reviews every pull request and decides on
the tool surface and architecture.

## MCP server practices

Most users of this server are AI agents. They pick a tool, operation and
arguments from the tool descriptions alone, so every extra tool costs context
and adds a chance of a wrong choice. The project follows current MCP tool
design guidance, such as Anthropic's
[Writing effective tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents)
and the [MCP specification](https://modelcontextprotocol.io/specification),
plus a few choices of its own, marked below. It once had about 88 tools and
was consolidated into today's grouped tools; new work keeps it that way.

- **Group by domain, select with `op`** (project choice). A new capability is
  normally a new `op` on the tool whose domain it fits (`c64_program`,
  `c64_memory`, `c64_disk`, ...). Propose a new tool only for a new domain.
- **One way to do one thing.** Two operations an agent could confuse are a
  defect. Extend an operation that almost fits.
- **Build for the agent's task,** such as "upload and run this program", not
  one operation per REST endpoint.
- **Consistent names.** Tools are `c64_<domain>`, operations are `snake_case`
  verbs, and a parameter keeps its name and format everywhere (`path`,
  `address`, `drive`, `timeoutMs`, `verify`, `overwrite`).
- **State every limit in the description,** as briefly as possible: backends,
  what it changes, caps, and what it doesn't do.
- **Small `tools/list`** (project choice). Full per-operation schemas appear
  only with `C64BRIDGE_VERBOSE_SCHEMA=1`, so the `op` enum and descriptions
  must be enough to choose.
- **Useful results.** Return `structuredContent` with a short text summary,
  leave out bulk data unless asked, and say when a result was cut short.
  Report losses, approximations and partial results; never claim success for
  partial work.
- **Actionable errors.** Bad arguments return a tool error (`isError`, through
  `ToolValidationError`) naming the argument and the fix.
- **Declare effect and backends.** Each operation declares `read`, `write` or
  `destructive` and its backends (`operationPlatforms`). The access modes
  enforce the effect, and the MCP annotations are derived from it; clients
  must treat annotations as untrusted hints. The definitions in
  `src/tools/access.ts`:
  - `read`: changes nothing on the machine, emulator or host
  - `write`: changes state that a reset undoes, or writes a host file
  - `destructive`: survives a reset or interrupts availability, for example
    power, reboot, flash, disk image creation, debug registers, or files on
    device storage
- **Safe defaults over settings.** Prefer a parameter or a safe default to a
  new environment variable. Replace files only with `overwrite: true`. Host
  paths go through the existing checks (`C64BRIDGE_ALLOWED_DIRS`).
- **Knowledge in resources, workflows in skills.** Reference material is a
  `c64://` resource. Tool sequences live in `.github/skills/*/SKILL.md`;
  update the matching skill when a workflow changes.
- **Long operations run as tasks** (`src/tasks/allowlist.ts`). They report
  progress when the request has a progress token, and stop when cancelled or
  are bounded by a count or timeout. No ad hoc background flags.
- **Use what the firmware offers.** Check the REST API
  ([C64U](doc/c64u/c64-openapi.yaml), [U2](doc/u2/u2-openapi.yaml)) and the
  firmware defaults before building your own mechanism.
- **Try it with an agent.** Check that an agent picks and calls a new
  operation correctly from its description alone, and say what you tried.

## Code

- Match the surrounding code: TypeScript (ESM), two-space indentation. Don't
  reformat or move code your change doesn't need.
- Keep it simple; extract a helper when a second caller needs it.
- Avoid new runtime dependencies; justify any in the issue.
- Use `homeDirectory()` from `src/hostPaths.ts`, never `os.homedir()`: Bun
  ignores `$HOME` there, which would let tests touch a real home directory.
- Comments say why, about the code as it is.

## Testing

You need Node.js 24+ and Bun 1.3+. CI must pass; a maintainer may need to
approve the first run. Commands are in the [developer guide](doc/developer.md).

- **Red/green.** Write the test first, run it once against the unchanged code
  to see it fail, then make it pass, and say in the pull request what failed.
  Don't keep "old behaviour" switches for repeating the red run.
  Documentation-only changes need no tests.
- **Test the real implementation** through its public interface or the mock
  device. No copied logic, no test-only hooks.
- **Hermetic and stable.** Tests run with a scratch `HOME`
  (`test/setup/hermetic-state.mjs`) and must not touch the real `~/.c64bridge`.
  Performance checks measure CPU time, not wall-clock time; wait for
  conditions, not fixed delays.
- **Before you push:**
  - `npm run build` succeeds; commit the regenerated README sections and
    `mcp/` files
  - `./build test:matrix` passes (needs [VICE](README.md#vice-setup))
  - `npm run test:node` passes completely
  - `./build coverage` keeps line coverage at 90% or more

### Mocks

- **C64 Ultimate / Ultimate 64:** `scripts/mockC64Server.mjs` implements the
  REST API in-process: memory, drives, configuration, UDP streams, the network
  password and fault injection. Extend it rather than writing another. To
  compare it with a device you own, run
  `C64_REAL_BASE=http://<device> npm run compare:rest`. This heavily changes
  the device (memory, configuration, reboots, programs) and needs network
  protection off, so snapshot the configuration first.
- **U2 cartridges:** the same mock with `C64_MODE=u2`, which leaves out what
  the cartridge firmware lacks (`machine:input`, debug registers, power-off,
  streaming).
- **VICE:** `src/vice/mockServer.ts`, or a real VICE with
  `./build test --platform vice --target device`.

### Hardware-in-the-loop testing

Mocks can't prove that the firmware behaves as we think. A change that adds
or changes behaviour on the `c64u` or `u2` backend, including bug fixes and
changes to shared device code such as `src/c64Client.ts`, is also tested on
the device it targets:

| Target | Test on |
| --- | --- |
| C64 Ultimate / Ultimate 64 | an Ultimate 64 (any model) or Commodore 64 Ultimate |
| U2 family | an Ultimate-II+L (or II, II+) in a real C64 |
| Both | one of each |

Pure logic that never reaches the device needs unit tests only. A VICE-only
change uses the real VICE leg. No access to the device? Say so in the issue;
the maintainer can run the test or agree what evidence is enough.

1. Record the device: `curl http://<device>/v1/info` (add
   `-H 'X-Password: <password>'` if needed).
2. Describe it in a config file outside the checkout, for example
   `~/.c64bridge/hil.json` with `{ "c64u": { "host": "<device>" } }` (or
   `"u2"` plus `C64_MODE=u2`), and `"networkPassword"` if set.
3. On an Ultimate 64 or C64 Ultimate, run
   `./build test --real --base-url http://<device>`. It resets and reboots the
   machine; set `C64U_PASSWORD` if network protection is on.
4. Build, start
   `C64BRIDGE_CONFIG=$HOME/.c64bridge/hil.json C64BRIDGE_HTTP_TOKEN=<token> npm start -- --http 3000`,
   and call your operation as shown in
   [HTTP invocation](README.md#http-invocation), adding
   `-H 'Authorization: Bearer <token>'`. An MCP client running
   `node dist/index.js` works too. Check the result on the machine itself,
   for example with `c64_memory read_screen`, a `capture_frame` PNG, or a
   photo on a U2.
5. Repeat on `main` (rebuild and restart) to show red/green.
6. Leave the device as you found it. Don't flash firmware or switch power
   unless that is the feature.

Add a **Hardware test** section to the pull request: the device and its
`/v1/info` versions (and the C64 model for a cartridge), the commit, the calls
with results on your branch and on `main`, the real-device suite summary, a
screenshot or photo, and anything untested. Remove passwords and addresses you
don't want to share.

## Documentation

User-facing changes update `AGENTS.md`, the matching skill under
`.github/skills/`, and `README.md` or `doc/` in the same pull request.
`npm run build` generates the README reference sections; `CHANGELOG.md` is
written at release time.

## Pull requests

- Use draft status until it's ready.
- Title it as a Conventional Commit (`feat:`, `fix:`, `docs:`, `test:`); it
  becomes the commit message on `main`.
- Add files by name; builds leave files in `dist/`, `coverage/` and
  `artifacts/`.
- Don't force-push during review; push new commits and merge `main` when
  needed. Pull requests are squash-merged.
- Describe the problem (`Fixes #123`), what you changed and why, how you
  tested it (what failed before, the VICE version, any hardware test), what
  is missing, and the AI models used with the adversarial review findings.

## Using AI tools

AI-assisted development is strongly encouraged. C64 Bridge exists so that AI
agents can build software for the C64, and the project is developed the same
way: the maintainer sets the direction and reviews every change, and AI
coding agents do much of the implementation, held to the same tests, CI and
hardware checks as any other code. You remain the author and must be able to
explain the change.

As of **November 2026**, for changes that need an issue:

| Step | Model |
| --- | --- |
| Requirements and design | top tier with high reasoning effort: Claude Opus 5.5, Claude Fable 5.2 or Sol 6.2 |
| Implementation | Claude Sonnet 5.5 or better |
| Adversarial review | top tier, as for design |

Design mistakes are the most expensive to undo, so they get the strongest
model; the implementation is then held to the agreed design by the tests, CI
and review. An equivalent or newer top-tier model from another vendor is
fine; ask in the issue if unsure.

- **Tooling:** an agentic coding tool that can run the tests, such as Claude
  Code or Codex CLI, pointed at this file and `AGENTS.md`.
- **Adversarial review** is required for every AI-assisted change to code or
  tests: a fresh top-tier session, not the one that wrote the code, given the
  diff, the issue and this file, and asked to find problems. Fix the findings
  or explain why they don't apply; repeat after substantial fixes.
- **Check the agent's work:** that new tests fail for the right reason, that
  claims match the code and the device, and that the change stays in scope.

## Working together

Most work here happens in spare time. Be kind and assume good intent, discuss
ideas with concrete evidence, keep discussion in the issue or pull request,
and build on decisions once made. If a thread goes quiet for a couple of
weeks, a friendly reminder is welcome.

## Issues, questions and security

- **Questions, early ideas, things you made:**
  [Discussions](https://github.com/chrisgleissner/c64bridge/discussions).
- **Bugs and feature requests:** use the
  [issue forms](https://github.com/chrisgleissner/c64bridge/issues/new/choose).
  Startup problems: check the [troubleshooting guide](doc/troubleshooting-mcp.md)
  first.
- **Security problems:** report privately as described in
  [SECURITY.md](SECURITY.md), never in a public issue.

## License

GNU General Public License v2, see [LICENSE](LICENSE). Contributions are
accepted under the same terms.
