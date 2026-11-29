# Contributing to C64 Bridge

Thanks for wanting to help! C64 Bridge is an MCP server that lets AI agents
write programs, compose music and control a Commodore 64: C64 Ultimate and
Ultimate 64 hardware, U2-family cartridges, and the VICE emulator. New ideas,
bug reports and fixes are all welcome.

This page explains how to get your work merged smoothly. The short version:

1. **Small fixes:** open a pull request against `main`.
2. **Anything bigger:** open an issue first and agree the plan.
3. **Work test first:** every change to behaviour comes with tests, written
   before the code, and the pull request shows them failing without the
   change.

## Small fixes: just open a pull request

Bug fixes, small improvements, new tests and documentation fixes don't need
any discussion first. If there's an issue for it, link it.

Not sure whether your change counts as small? Ask in
[Discussions (Q&A)](https://github.com/chrisgleissner/c64bridge/discussions/categories/q-a).
It's quick.

## Bigger changes: open an issue first

Open an issue, or comment on an existing one, **before** you write most of the
code if your change does any of these:

- adds a tool, an operation (`op`), a resource, a prompt, a skill, an
  environment variable or a configuration setting
- changes how an existing tool or operation behaves, beyond fixing a bug
- adds a runtime dependency to `package.json`
- writes to device storage or host files, or changes what the access modes
  (`C64BRIDGE_ACCESS`) or host path checks allow
- changes the overall architecture, or restructures shared code such as
  `src/c64Client.ts`, the tool registry or the task runner
- is likely to grow beyond about 300 lines, not counting tests

In the issue, describe the problem you want to solve, which backends it
affects (`c64u`, `u2`, `vice`), and roughly how you plan to solve it,
including the tool and `op` names you have in mind. A few paragraphs is
plenty. Once the maintainer has replied that they're happy with the approach,
go ahead. This applies to issues you open yourself too: opening the issue
starts the conversation, the reply is the go-ahead.

You're free to keep exploring in your fork while the discussion goes on. If a
prototype helps explain the idea, open it as a draft pull request and link it
from the issue. Prototypes often change quite a bit on the way to being
merged.

## Keeping work easy to merge

- **One problem per issue, at most one issue per pull request.** If you find
  something else along the way, open a new issue for it and link the two,
  rather than adding it to the one you're working on.
- **Keep the scope you agreed.** Once a pull request is under review, only
  change it to answer the review. New ideas go into a new issue.
- **Each pull request stands on its own.** It should apply to current `main`,
  build, pass CI, and be useful without any other open pull request. If the
  work needs several steps, open the next one after the previous one is
  merged.
- **Have only a few open at once.** Finishing one pull request before starting
  the next gets all of them merged sooner.

## Who to ask

The maintainer, @chrisgleissner, reviews every pull request and makes the
final call on the tool surface and the architecture. Ask in
[Discussions](https://github.com/chrisgleissner/c64bridge/discussions), or
mention the maintainer in your issue or pull request.

## MCP server practices we follow

Most users of this server are AI agents. An agent sees every tool
definition in its context window and has to pick the right tool, operation and
arguments from the descriptions alone. Each extra tool costs context and adds
a chance of a wrong choice. The project follows current guidance on MCP tool
design, such as Anthropic's
[Writing effective tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents)
and the [MCP specification](https://modelcontextprotocol.io/specification),
and adds a few project-specific choices, marked as such below. The server
once exposed about 88 single-purpose tools and was consolidated into the
grouped tools it has today; new work keeps it that way.

### A small, consistent tool surface

- **Group by domain, select with `op`** (project choice). Each tool covers one domain
  (`c64_program`, `c64_memory`, `c64_disk`, `c64_sound`, `c64_stream`, ...) and
  selects its operation with a required `op` argument. A new capability is
  normally a new `op` on the tool whose domain it belongs to. Propose a new
  tool only for a new domain, and say in the issue why no existing tool fits.
- **One way to do one thing.** Before adding an operation or parameter, check
  that nothing already does the same job. Two operations an agent could
  confuse are a defect. Where an existing operation almost fits, extend it.
- **Build for the agent's task, not for the API.** An operation should do what
  an agent wants done in one call, such as "upload and run this program",
  instead of mirroring one REST endpoint per operation and leaving the agent to
  chain them.
- **Consistent names.** Tools are named `c64_<domain>` and operations are
  `snake_case` verbs. A parameter that means the same thing has the same name
  and format everywhere: `path`, `address` (`$HHHH` or decimal), `drive`,
  `timeoutMs`, `verify`, `overwrite`. Reuse the shared schema helpers instead
  of defining a new variant.
- **Say everything the agent needs in the description.** Keep each
  operation description as short as possible while stating every limit:
  which backends it runs on, what it changes, size caps, and what it does not
  do. An agent can't respect a constraint it was never told about.
- **Keep `tools/list` small** (project choice). The full per-operation
  schemas are left out of `tools/list` unless `C64BRIDGE_VERBOSE_SCHEMA=1` is
  set, which keeps the listing small for clients that load every tool into
  context. The `op` enum and the descriptions must therefore be enough to
  choose the operation.

### Results and errors

- **Return what the agent needs next.** Results carry `structuredContent` and a
  short text summary. Leave out bulk data unless asked for it (for example,
  raw pixels only with `includePixels: true`), cap large results, and say when
  a result was cut short (`truncated: true`).
- **Errors the agent can act on.** Invalid arguments come back as a tool error
  (`isError`) naming the argument and how to fix it, through
  `ToolValidationError`, so the agent can correct its next call. An operation
  that is not available on the active backend says which backends support it.
- **Results tell the truth.** Report losses, approximations, warnings and
  partial results in the result. Never return success for something that was
  only partly done.

### Safety

- **Declare the effect and the backends.** Every operation declares its effect
  (`read`, `write` or `destructive`) and the backends it runs on
  (`operationPlatforms`). The access modes (`C64BRIDGE_ACCESS`) enforce the
  effect, and the MCP tool annotations (`readOnlyHint`, `destructiveHint`,
  `idempotentHint`, `openWorldHint`) are derived from it. The specification
  says clients must treat annotations as untrusted hints, so safety never
  relies on them. The effects are defined in `src/tools/access.ts`:
  - `read`: changes nothing on the machine, the emulator or the host.
  - `write`: changes machine or emulator state that a reset undoes, or writes
    a host file.
  - `destructive`: survives a reset or interrupts availability, for example
    power off, reboot, flash save or reset, disk image creation, debug
    register writes, or files written to device storage.
- **Prefer safe defaults over settings.** Don't add an environment variable
  where a parameter or a safe default works. Replace existing files only with
  `overwrite: true`. Host paths in arguments go through the existing host path
  checks (`C64BRIDGE_ALLOWED_DIRS`); don't add a second allowlist.

### The rest of the protocol

- **Knowledge belongs in resources.** Reference material, such as the memory
  map or the SID registers, is a resource (`c64://...`) the agent reads when
  it needs it, not text in a tool description.
- **Workflows live in skills.** Step-by-step tool sequences belong in
  `.github/skills/*/SKILL.md`, which the server also serves through the MCP
  Skills extension. Prompts only route to a skill. Update the matching skill
  when your operation changes a workflow.
- **Long operations run as tasks.** An operation that can take more than a
  second or two belongs in the task allowlist (`src/tasks/allowlist.ts`), so
  clients get a task handle through the MCP Tasks extension or `start_task`.
  It reports progress when the request carries a progress token, and either
  stops when cancelled or is bounded by a count or a timeout. Don't add a
  parameter of its own that runs it in the background.
- **Use what the firmware already offers.** Check the Ultimate REST API
  ([`doc/c64u/c64-openapi.yaml`](doc/c64u/c64-openapi.yaml),
  [`doc/u2/u2-openapi.yaml`](doc/u2/u2-openapi.yaml)) and the firmware's
  defaults before building a mechanism of your own. For example, the video
  and audio streams default to multicast addresses, which several listeners
  can receive at once.
- **Try it with an agent.** Before opening the pull request for a new or
  changed operation, give an agent a realistic request through an MCP client
  and check that it chooses your operation and calls it correctly from the
  descriptions alone. Say in the pull request what you tried.

## Fitting in with the code

- **Match the code around you.** TypeScript (ESM), two-space indentation, and
  the patterns of the file you're editing. Don't reformat, rename or move code
  your change doesn't need.
- **Keep it simple.** Prefer a small, direct implementation over a general
  framework. Move logic into a shared helper when a second caller needs it,
  not before.
- **Avoid new dependencies.** Each runtime dependency is installed by every
  user. Use Node's standard library or an existing dependency where you can,
  and explain in the issue why a new package is needed.
- **Validate input at the boundary.** Arguments are checked by the tool's
  schema. Report bad input with `ToolValidationError` and the argument path,
  so an agent can correct its call.
- **Use the home directory helper.** Code under `src/` uses `homeDirectory()`
  from `src/hostPaths.ts`, never `os.homedir()` directly. Bun's
  `os.homedir()` ignores `$HOME`, which would let tests write to a real home
  directory.
- **Comments say why.** Describe the code as it is, not how it got there. Git
  keeps the history.

## Testing

This project is developed test first. Every change to behaviour comes with
tests. Documentation-only changes need none, and a pull request that only
adds tests for existing behaviour has no red run to show. CI runs the full
build and test matrix on each pull request, and it must pass. You need
Node.js 24 or later and Bun 1.3 or later. On your first pull request, a
maintainer may need to approve the CI run before it starts. Setup and the
full command reference are in the [developer guide](doc/developer.md).

- **Work red/green.** Write the test first and run it against the code
  without your change, where it should fail. Then run it with your change,
  where it should pass. For a new feature, the test shows the feature
  working. Red/green is a check you run, not something the code base keeps:
  don't add switches or "old behaviour" paths so the red run can be repeated.
  Run the new tests once against the unchanged code, and say in the pull
  request what failed.
- **Test the production code.** Tests call the real implementation. Don't
  copy logic into a test, and don't add test-only hooks to production code
  when a test through the public interface or the mock device can show the
  behaviour.
- **Reuse what's there.** Tests live in `test/`. Ultimate hardware is
  simulated by the mock server in `scripts/mockC64Server.mjs`; extend it
  rather than writing a new one, and keep it faithful to the real firmware.
  VICE tests can run against a mock or a real VICE.
- **Keep tests hermetic.** Tests run with `HOME` and the state directories
  pointed at a scratch directory (`test/setup/hermetic-state.mjs`). A test
  must never touch the real `~/.c64bridge` or depend on files outside the
  repository.
- **No timing flakes.** Performance checks measure CPU time
  (`process.cpuUsage()`), not wall-clock time, because CI machines are often
  busy. Wait for conditions, not for fixed delays.
- **Run the suites before you push:**
  - `npm run build` must succeed. It also regenerates the README reference
    sections and the files in `mcp/`; commit those changes with your change,
    since CI fails if they are stale.
  - `./build test:matrix` runs the mock legs and the real VICE leg, so it
    needs VICE installed (see the [VICE setup](README.md#vice-setup)).
  - `npm run test:node` must pass completely. Any failure there is real.
  - `./build coverage`: line coverage stays at 90% or more (CI enforces
    this), and new code should be covered close to 100%.
- **Test on real targets.** Mocks keep the suite fast, but they don't replace
  the real machine. See
  [Hardware-in-the-loop testing](#hardware-in-the-loop-testing) below for
  when a test on a physical device is required and how to run one.
- **Check the test itself.** If a check fails unexpectedly, make sure the
  check is right before you change the code.

### How the devices are mocked

The automated suite runs without hardware. Each backend has a mock:

- **C64 Ultimate and Ultimate 64:** `scripts/mockC64Server.mjs` is an HTTP
  server that implements the Ultimate REST API in the test process. It keeps
  C64 memory (starting with a `READY.` screen), drives, configuration and
  streams. It sends real UDP stream packets to the requested target, checks
  the network password, and can inject faults such as hang-ups, errors,
  truncated responses and stalls. `test/mockC64ServerFidelity.test.mjs` checks
  it against values read from a real Ultimate 64. When you extend the mock,
  you can compare it with a real device you own:
  `C64_REAL_BASE=http://<device> npm run compare:rest`. Always set
  `C64_REAL_BASE`. The script needs network protection turned off, and it
  changes the device heavily: it writes memory, debug registers and
  configuration, resets and reboots the machine, runs programs, and starts
  streams and drive operations. Take a `c64_config snapshot` first and
  `restore` it afterwards.
- **U2-family cartridges (Ultimate-II, II+, II+L):** the same mock server,
  with the client in the `u2` profile (`C64_MODE=u2`). This profile leaves out
  the operations the cartridge firmware doesn't offer, such as `machine:input`,
  debug registers, power-off and streaming.
- **VICE:** `src/vice/mockServer.ts` simulates the VICE Binary Monitor
  protocol. The VICE legs can also run against a real VICE
  (`./build test --platform vice --target device`).

A mock is only as good as its knowledge of the firmware, so it can't prove
that a feature works on the machine.

### Hardware-in-the-loop testing

**When it is required.** If your change adds or changes behaviour on the
`c64u` or `u2` backend, including a bug fix in an operation that only runs on
Ultimate hardware, test it on the physical device it targets. Mocks are
written from our knowledge of the firmware, and only the device shows
whether that knowledge is right. This applies to changes in shared code that
talks to the device, such as `src/c64Client.ts`, too. Pure logic that never
reaches the device, such as an assembler or a converter, is covered by unit
tests alone.

| The feature targets | Test it on |
| --- | --- |
| C64 Ultimate or Ultimate 64 (for example streaming, `machine:input`, power control, Ultimate configuration or storage) | an Ultimate 64 (any model) or a Commodore 64 Ultimate |
| U2-family cartridges | an Ultimate-II+L (or II, II+) plugged into a real C64 |
| Both | one device of each kind |

**If you don't have the device.** Say so in the issue before you start. The
maintainer can run the hardware test, or agree with you what evidence is
enough. Don't list a backend in `operationPlatforms` that nobody has tested
on.

A change that works only on VICE needs the real VICE leg instead
(`./build test --platform vice --target device`). The mock tests are still
required in every case, and the hardware test comes in addition to them.

**How to run it.**

1. **Record the device.** `curl http://<device>/v1/info` returns the
   product, firmware version, FPGA version and host name. Add
   `-H 'X-Password: <password>'` if network protection is on.
2. **Point C64 Bridge at it.** Put the device in a configuration file of its
   own outside the checkout, such as `~/.c64bridge/hil.json`, so your usual
   `~/.c64bridge.json` stays untouched and a password can't be committed by
   accident:
   `{ "c64u": { "host": "<device>" } }`
   For a U2-family cartridge use `{ "u2": { "host": "<device>" } }`, and set
   `C64_MODE=u2` when you start the server. Add `"networkPassword"` if the
   device has one. Don't export `C64BRIDGE_CONFIG` in your shell; set it only
   on the server command in step 4.
3. **Run the real-device suite** on an Ultimate 64 or C64 Ultimate (there
   is no such suite for U2 cartridges, so skip this step for a U2-only
   change):
   `./build test --real --base-url http://<device>`. It resets and reboots
   the machine and runs a BASIC program, so don't run it while someone else
   is using the device. The suite doesn't read the password from the
   configuration file: set `C64U_PASSWORD=<password>` for this command, or
   turn network protection off.
4. **Run your feature end to end on your branch.** Build with `npm run build`
   and start the server with the loopback HTTP transport and a token, so no
   other local process can drive the device through it:
   `C64BRIDGE_CONFIG=$HOME/.c64bridge/hil.json C64BRIDGE_HTTP_TOKEN=<token> npm start -- --http 3000`.
   Then call your operation with `curl` (the example runs a PRG built on
   your machine; use your own operation and arguments), as in the
   [HTTP invocation](README.md#http-invocation) section of the README:

   ```bash
   curl -s http://127.0.0.1:3000/mcp \
     -H 'Content-Type: application/json' \
     -H 'Accept: application/json, text/event-stream' \
     -H 'Authorization: Bearer <token>' \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"c64_program","arguments":{"op":"run_prg","path":"build/game.prg","location":"host"}}}'
   ```

   You can also drive it from your MCP client, with the client configured to
   run `node dist/index.js` from your checkout and `C64BRIDGE_CONFIG` set to
   the absolute path of the file in the client's `env` block. Check the outcome on the
   machine itself, not only in the tool result. For example, read the screen with `c64_memory read_screen`, or capture a frame with
   `c64_graphics capture_frame` and `format: "png"` on an Ultimate 64 or C64
   Ultimate. A U2 cartridge has no video stream, so photograph the screen.
5. **Run it red/green.** Repeat step 4 on `main`, or with your change
   reverted (rebuild and restart the server after switching), and show that the result differs as expected. For a new
   operation, the red run is the error that the operation doesn't exist.
6. **Leave the device as you found it.** Remove test files, and restore any
   configuration you changed (`c64_config snapshot` before, `restore` after).
   Don't flash firmware or switch power as part of a test unless the feature
   is about exactly that.

**Evidence in the pull request.** Add a "Hardware test" section to the pull
request description with:

- the device or devices: product, firmware and FPGA versions from
  `/v1/info`, and for a cartridge the C64 model it was plugged into
- the commit you tested
- the commands or tool calls you ran, with their results on your branch and
  on `main` (red/green)
- the summary of the real-device suite run (Ultimate 64 or C64 Ultimate)
- a screenshot, frame capture or photo where the result is visible on the
  machine
- anything you could not test, and why

Attach longer logs as files. Before you post a configuration, a log or a
`/v1/info` response, replace passwords with `***` and remove host names or
addresses you don't want to share.

## Documentation

User-facing changes update the documentation in the same pull request:

- [`AGENTS.md`](AGENTS.md) for anything an agent using the server needs to
  know, such as a new operation, an effect or a backend limit
- the matching skill under `.github/skills/`
- [`README.md`](README.md) and `doc/` where users read about the feature

The README's tool reference and contents list are generated by
`npm run build`; don't edit those sections by hand. `CHANGELOG.md` is written
at release time, so you don't need to edit it.

## Writing the pull request

- **Use GitHub's draft status** while the work isn't ready for review.
- **Title it as a Conventional Commit**, such as `feat: ...`, `fix: ...`,
  `docs: ...` or `test: ...`. The title becomes the commit message on `main`.
- **Commit only source.** Builds and test runs leave files in `dist/`,
  `coverage/` and `artifacts/`, so add files by name rather than with
  `git add -A`.
- **Preserve pull request history.** Avoid force-pushing or rewriting commits
  once a pull request is under review. Push new commits instead, and merge
  `main` into your branch when needed. Pull requests are squash-merged, so
  there is no need to tidy the history yourself.
- **Keep the description short.** It needs five things:
  - the problem, with a link to the issue (`Fixes #123`)
  - what you changed, and why you chose this approach
  - how you tested it: the commands you ran, which tests failed before your
    change and pass after it, and the VICE version you used. For a change
    to behaviour on Ultimate hardware, add the hardware test evidence
    described under
    [Hardware-in-the-loop testing](#hardware-in-the-loop-testing)
  - anything you know is missing or untested
  - if you used AI tools: the models and tool used, and the findings of the
    adversarial review (see below)

## Using AI tools

AI-assisted development is strongly encouraged. C64 Bridge exists so that AI
agents can build software for the C64, and the project is developed the same
way: the maintainer sets the direction and reviews every change, and AI
coding agents do much of the implementation, held to the same tests, CI and
hardware checks as any other code. Using one is the expected way to
contribute here, and the rules below describe how to do it well. You are still the author: you must
understand the change and be able to explain it in review. The rules below are current as of **November 2026** and will be
updated as models change.

The model table applies to changes that need an issue first (see
[Bigger changes](#bigger-changes-open-an-issue-first)), because those are the
changes with a design step. The adversarial review applies to every change to
code or tests that was written with AI help. These rules are taken on trust:
what decides whether a pull request is merged is still the tests, the
evidence and the review.

### Which models to use for each step

| Step | Required model |
| --- | --- |
| Requirements and design: the issue, the proposed tools and operations, the test plan | A top-tier model, with high reasoning effort: Claude Opus 5.5, Claude Fable 5.2 or Sol 6.2 |
| Implementation: code and tests, following the agreed design | Claude Sonnet 5.5 or a more capable model |
| Adversarial review after the implementation | A top-tier model with high reasoning effort, as for requirements and design |

An equivalent or newer top-tier model from another vendor is fine too. If
you are unsure whether a model qualifies, or you have no access to one, ask
in the issue.

The reasons for the split:

- **Design mistakes are the most expensive.** A wrong tool boundary, a
  duplicated operation or a missed safety rule is copied into every later
  step and is costly to undo once merged. This is where the strongest
  reasoning pays off.
- **Implementation is checked by other means.** Once the design is agreed in
  the issue, the code is held to it by the tests written first, by CI and by
  the review. A capable mid-tier model is enough for that work.

### Tooling

Use an agentic coding tool that can read the repository, run commands and
run the tests, such as Claude Code or Codex CLI. A chat window that only sees
pasted snippets cannot check its own work against the code and the test
suite. Before the agent starts, point it at this file and at
[`AGENTS.md`](AGENTS.md). `AGENTS.md` (which `CLAUDE.md` imports) and
`.github/copilot-instructions.md` both point agents to this file.

### Adversarial review before the pull request

After the implementation, and before you mark the pull request ready for
review, run at least one round of adversarial review:

1. **Start a fresh session** with a top-tier model. It must not be the
   session that wrote the code, so it is not anchored on its own reasoning. A
   model from a different vendor is better still.
2. **Give it the diff, the issue if there is one, and this file, and ask it to find
   problems**, not to confirm the change works. Typical targets are bugs,
   missing or weak tests, tests that pass without the change, duplicated
   tools or operations, wrong effect declarations, and documentation that no
   longer matches the code.
3. **Fix what it finds**, or note in the pull request why a finding does not
   apply. If the fixes were substantial, run another round.

### Habits that keep AI-written changes reviewable

- Have the agent write the failing test first, and check yourself that the
  test fails for the right reason. Agents sometimes write tests that copy the
  implementation instead of calling it, or that pass without the change.
- Check what the agent tells you against the code and, where it matters,
  the device or VICE.
- Keep the change to the agreed scope. Agents tend to tidy unrelated code,
  which makes the review harder.

### What to state in the pull request

- the models and reasoning effort used for design, implementation and
  review, and the tool you used (for example Claude Code)
- the findings of the adversarial review and what you changed in response

## Working together

Most work on this project happens in spare time. A few things keep
discussions friendly and useful:

- **Be kind and assume good intent.** A short reply usually means a busy
  person, not an unhappy one.
- **Discuss the idea, not the person.** When you disagree, say why with
  something concrete, such as a test result, a measurement or a line of code,
  and suggest an alternative.
- **Keep it in the issue or pull request,** so others can follow and join in.
- **Build on decisions once they're made.** If you see new evidence, raise it
  in the issue. The maintainer makes the final call on direction.

## After you open the pull request

Pull requests are reviewed by hand. The maintainer squash-merges your commits
into `main` and may adjust the change while merging it. If an issue or pull
request has gone quiet for a couple of weeks, a friendly reminder is welcome.

## Reporting bugs and asking for features

Not every conversation needs an issue. Use
[Discussions](https://github.com/chrisgleissner/c64bridge/discussions) to ask
a question (Q&A), talk through an early idea (Ideas), or share a game, demo or
song you made with C64 Bridge (Show and tell). When an idea becomes a concrete
proposal, open a feature request and link the discussion.

**Security problems** don't belong in a public issue. Report them privately
through [GitHub's vulnerability reporting](https://github.com/chrisgleissner/c64bridge/security/advisories/new),
as described in [SECURITY.md](SECURITY.md).

[Open an issue](https://github.com/chrisgleissner/c64bridge/issues/new/choose)
with the bug report or feature request form. Blank issues are switched off, so
that every report carries what is needed to act on it.

- **Bug reports** need the backend (`c64u`, `u2` or `vice`), the device and
  firmware version or the VICE version, the C64 Bridge version, your MCP
  client and model, your configuration, the failing tool call with its
  arguments and result, the steps to reproduce it, and the session log from
  `~/.c64bridge/diagnostics/` (or `C64BRIDGE_DIAGNOSTICS_DIR` /
  `C64BRIDGE_STATE_DIR` if you set them), attached as a file. Replace passwords with `***` in the
  configuration and the log before you post them.
- **Feature requests** describe the need, not only the solution. They list the
  existing tools and operations you checked and why they don't fit, the tool
  and `op` you propose, the backends and the effect, anything beyond the
  operation itself (a new tool, dependency or environment variable), and, if
  you plan to implement it, how it will be tested.

For setup and connection problems, check the
[troubleshooting guide](doc/troubleshooting-mcp.md) first.

## License

This repository is licensed under the GNU General Public License v2, see
[LICENSE](LICENSE). Contributions are accepted under the same terms.
