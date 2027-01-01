# Contributing to C64 Bridge

Thanks for wanting to help! C64 Bridge is an MCP server that lets AI agents
write programs, compose music and control a Commodore 64: C64 Ultimate and
Ultimate 64 hardware, U2-family cartridges and the VICE emulator. Bug reports,
feature ideas, fixes, tests and documentation are all welcome.

This guide sets out what a pull request needs to be merged: a sound,
consistent design, tests written first, evidence from the real target, and a
description a reviewer can check. The short version:

1. **Small fixes:** open a pull request against `main`.
2. **Anything bigger:** open an issue first and wait for the maintainer to
   agree the approach.
3. **Test first:** every change to behaviour comes with tests, written before
   the code, and the pull request shows them failing without the change.
   Documentation-only changes need no tests.
4. **Keep to the decisions:** read the [decision records](doc/adr/README.md)
   and answer [Check a change](doc/adr/README.md#check-a-change). If your
   change conflicts with a record, name it in the issue and wait for the
   maintainer.

## Before you start

### Small fixes

Bug fixes, small improvements, new tests and documentation fixes need no
discussion first. Link the issue if there is one. If you're unsure whether a
change counts as small, ask in
[Discussions (Q&A)](https://github.com/chrisgleissner/c64bridge/discussions/categories/q-a).

### Bigger changes need an agreed issue

Open an issue, or comment on an existing one, **before** writing most of the
code if your change:

- adds a tool, an operation (`op`), a resource, a prompt, a skill, an
  environment variable or a configuration setting
- changes how an existing tool or operation behaves, beyond fixing a bug
- adds a runtime dependency to `package.json`
- writes to device storage or host files, or changes what the access modes
  (`C64BRIDGE_ACCESS`) or host path checks allow
- changes the architecture, or restructures shared code such as
  `src/c64Client.ts`, the tool registry or the task runner
- adds or changes more than about 300 lines, not counting tests

In the issue, describe the problem, the backends it affects (`c64u`, `u2`,
`vice`) and your planned approach, including the tool and `op` names. The
maintainer's reply agreeing the approach is the go-ahead, also for an issue
you opened yourself. You can keep exploring in your fork meanwhile; a draft
pull request linked from the issue is a good way to show a prototype.

Start the issue with the [spec template](doc/adr/_SPEC_TEMPLATE.md): need,
evidence, what was tried and test scenarios come before the design. A new
element of the public interface also needs an accepted
[decision record](doc/adr/README.md#write-a-record); a test fails without it.

### Keep work easy to merge

- **One problem per issue, at most one issue per pull request.** Something
  else you find along the way goes into a new, linked issue.
- **Keep the agreed scope.** Once review starts, change the pull request only
  to answer the review.
- **Each pull request stands on its own:** it applies to current `main`,
  builds, passes CI, and is useful without any other open pull request. Open
  the next step of a larger piece of work after the previous one is merged.
- **Keep only a few open at once.** Finishing one before starting the next
  gets all of them merged sooner.

The maintainer, @chrisgleissner, reviews every pull request and makes the
final call on the tool surface and the architecture. To ask the maintainer
something, use Discussions or mention them in your issue or pull request.

## MCP server practices

Most users of this server are AI agents. An agent sees every tool definition
in its context and picks the tool, operation and arguments from the
descriptions alone, so every extra tool costs context and adds a chance of a
wrong choice. The project follows current MCP tool design guidance, such as
Anthropic's
[Writing effective tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents)
and the [MCP specification](https://modelcontextprotocol.io/specification),
plus a few choices of its own, marked "project choice". The server once had
about 88 single-purpose tools and was consolidated into today's grouped
tools; new work keeps it that way.

### Tool surface

- **Group by domain, select with `op`** (project choice). Each tool covers one
  domain (`c64_program`, `c64_memory`, `c64_disk`, `c64_sound`, ...) and
  selects its operation with a required `op`. A new capability is normally a
  new `op` on the tool whose domain it belongs to. Propose a new tool only for
  a new domain, and explain in the issue why no existing tool fits.
- **One way to do one thing.** Check that nothing already does the job before
  adding an operation or parameter. Two operations an agent could confuse are
  a defect; extend an operation that almost fits instead.
- **Build for the agent's task, not the API.** One call does what an agent
  wants done, such as "upload and run this program", rather than one
  operation per REST endpoint that the agent has to chain.
- **Consistent names.** Tools are `c64_<domain>`, operations are `snake_case`
  verbs, and a parameter with the same meaning has the same name and format
  everywhere: `path`, `address` (`$HHHH` or decimal), `drive`, `timeoutMs`,
  `verify`, `overwrite`. Reuse the shared schema helpers.
- **Two texts.** The registry description states every limit: the backends,
  what the operation changes, size caps, and what it doesn't do. It appears in
  the README and in validation errors, which state the correct form.
  `src/tools/listingText.ts` holds the shorter text for `tools/list`, which a
  client sends again with every request. It keeps what a model needs to choose
  the operation and to avoid a wrong call or data loss.
- **Small `tools/list`** (project choice). Full per-operation schemas appear <!-- A:TOOL-135 -->
  only with `C64BRIDGE_VERBOSE_SCHEMA=1`, so the descriptions alone must be
  enough to choose the right operation. An operation whose name and arguments
  say what it does gets an empty text and shares the last line of the tool. A new
  operation may add at most 450 bytes to `tools/list` (its line and the
  properties no other operation uses), and the whole listing
  stays below 36,000 bytes. Names, descriptions and schemas together have at most
  18,000 characters, those of `c64_program`, `c64_memory`, `c64_debug` and
  `c64_graphics` at most 6,700, a description below 4,096 characters and a schema below 5,000
  bytes (`toolListingText.test.mjs`). Give an argument that most calls do not need
  to `unlisted`, and a rare operation to `rare` in `listingText.ts`: the line then
  ends with `...`, and `c64://help/<tool>#<op>` states them from the registry. Before you remove a
  statement, check that the help has it (`help` in `listingText.ts` adds one).
  `test/fixtures/entry-wishes.json` holds what users ask for, with the call that
  does it; the listing must name each argument of these calls. A tool's remainder (shared properties, tool
  description, annotations, `_meta`) may grow by at most 450 bytes over its
  baseline; a new tool's remainder is limited to 900 bytes. `mcpServerToolsSuite.mjs` enforces this against
  `test/fixtures/tools-list-operation-bytes.json`; shorten a description
  instead of editing that file. After `npm run build`,
  `node scripts/update-tools-list-baseline.mjs` records new operations and tools
  and refuses any over the limits.

### Results and errors

- **Return what the agent needs next:** a handler returns `jsonResult` or
  `textResult` with data; the server writes the data into the text as short
  lines and sends no `structuredContent` (some clients would then drop the text),
  except with `C64BRIDGE_STRUCTURED_CONTENT=1`. When the message already states a
  field, name the field in `covers`; `test/wireResultCompleteness.test.mjs`
  checks that no other fact is lost. Leave out bulk data unless asked for (for example raw pixels only
  with `includePixels: true`), cap large results, and mark cut-short results
  (`truncated: true`). A client sends every result again with each later request,
  so a text has at most 4,000 characters (`src/mcp/resultLimit.ts` writes a longer
  one to a file): state the answer first, and let the caller name the part it needs.
- **Actionable errors.** Invalid arguments return a tool error (`isError`,
  through `ToolValidationError`) naming the argument and the fix. An
  operation unavailable on the active backend names the backends that
  support it.
- **Truthful results.** Report losses, approximations, warnings and partial
  results. Never report success for partial work.

### Safety

- **Declare the effect and the backends.** Every operation declares its effect
  and its backends (`operationPlatforms`). The access modes enforce the
  effect, and the MCP annotations (`readOnlyHint`, `destructiveHint`, ...) are
  derived from it; clients must treat annotations as untrusted hints, so
  safety never relies on them. The effects, as defined in
  `src/tools/access.ts`:
  - `read`: changes no machine, emulator or host state that a caller sees, except starting or joining a data stream (the capture operations, see `AGENTS.md`) <!-- A:TOOL-872 -->
  - `write`: changes machine or emulator state that a reset undoes, or writes <!-- A:TOOL-873 -->
    a host file
  - `destructive`: survives a reset or interrupts availability, for example <!-- A:TOOL-874 -->
    power off, power cycle, reboot, flash save, load or reset, drive ROM load,
    disk image creation,
    debug register writes, or files written to device storage
- **Safe defaults over settings.** Don't add an environment variable where a
  parameter or a safe default works. Replace existing files only with
  `overwrite: true`. Host paths go through the existing checks
  (`C64BRIDGE_ALLOWED_DIRS`); don't add a second allowlist.

### Resources, skills, tasks and the firmware

- **Knowledge belongs in resources** (`c64://...`), read when needed, not in
  tool descriptions.
- **Workflows live in skills** (`.github/skills/*/SKILL.md`, also served
  through the MCP Skills extension); prompts only route to a skill. Update the
  matching skill when your operation changes a workflow.
- **Long operations run as tasks.** An operation that can take more than a <!-- A:TOOL-875 -->
  second or two goes into `src/tasks/allowlist.ts`. It reports progress when
  the request carries a progress token, and either stops when cancelled or is
  bounded by a count or timeout. Don't add a background parameter of its own.
- **Use what the firmware offers.** Check the REST API
  ([C64U](doc/c64u/c64-openapi.yaml), [U2](doc/u2/u2-openapi.yaml)) and the
  firmware defaults before building your own mechanism. For example, the
  video and audio streams default to multicast addresses, which several <!-- A:TOOL-050 -->
  listeners can receive at once.
- **Try it with an agent.** If your change adds or changes an operation,
  give an agent a realistic request through an MCP client before opening the
  pull request, and check that it picks and calls the operation correctly
  from the descriptions alone. Say in the
  pull request what you tried.

## Fitting in with the code

- **Match the code around you:** TypeScript (ESM), two-space indentation, and
  the patterns of the file you're editing. Don't reformat, rename or move code
  your change doesn't need.
- **Keep it simple.** Prefer a small, direct implementation to a general
  framework. Extract a shared helper when a second caller needs it, not
  before.
- **Avoid new dependencies.** Every user installs each runtime dependency. Use
  Node's standard library or an existing dependency where you can, and
  justify a new package in the issue.
- **Validate at the boundary.** The tool schema checks arguments; report bad
  input with `ToolValidationError` and the argument path.
- **Code under `src/` uses `homeDirectory()`** from `src/hostPaths.ts`, never <!-- A:TOOL-876 -->
  `os.homedir()`:
  Bun's `os.homedir()` ignores `$HOME`, which would let tests write to a real
  home directory.
- **Comments say why,** about the code as it is. Git keeps the history.

## Testing

Every change to behaviour comes with tests; documentation-only changes need
none. CI runs the full build and test matrix on each pull request, and it
must pass. You need Node.js 24+ and Bun 1.3+. A maintainer may need to
approve CI on your first pull request. Setup and commands are in the
[developer guide](doc/developer.md).

- **Work red/green.** Write the test first, run it once against the code
  without your change and see it fail, then make it pass. Say in the pull
  request what failed. For a new feature, the red run is the feature missing.
  A pull request that only adds tests for existing behaviour has no red run.
  Red/green is a check you run once: don't add switches or "old behaviour"
  paths to repeat it.
- **Test the production code.** Tests call the real implementation through its
  public interface or the mock device. Don't copy logic into a test, and don't
  add test-only hooks to production code where the public interface can show
  the behaviour.
- **Reuse the existing mocks** (below); extend them rather than writing new
  ones, and keep them faithful to the real firmware.
- **Keep tests hermetic.** Tests run with `HOME` and the state directories in <!-- A:TOOL-877 -->
  a scratch directory (`test/setup/hermetic-state.mjs`), never touch the real
  `~/.c64bridge`, and never depend on files outside the repository.
- **No timing flakes.** Performance checks measure CPU time <!-- A:TOOL-878 -->
  (`process.cpuUsage()`), not wall-clock time. Wait for conditions, not fixed
  delays.
- **Check the test itself** when it fails unexpectedly, before changing the
  code.
- **Test on the real device** when your change affects the `c64u` or `u2`
  backend; see [Hardware-in-the-loop testing](#hardware-in-the-loop-testing).
- **Run before you push:**
  - `npm run build` succeeds. It regenerates the README reference sections and <!-- A:TOOL-879 -->
    the files in `mcp/`; commit them, because CI fails if they are stale.
  - `./build test:matrix` passes. It includes a real VICE leg, so it needs <!-- A:TOOL-880 -->
    [VICE](README.md#vice-setup).
  - `npm run test:node` passes completely; any failure there is real. <!-- A:TOOL-881 -->
  - `./build coverage` shows line coverage. The Codecov status checks <!-- A:TOOL-882 -->
    require at least 90% for the whole project and for the lines your pull
    request changes; aim for close to 100% on new code.

### How the devices are mocked

The automated suite needs no hardware:

- **C64 Ultimate and Ultimate 64:** `scripts/mockC64Server.mjs` implements the <!-- A:TOOL-883 -->
  Ultimate REST API in the test process: C64 memory (starting at `READY.`),
  drives, configuration, real UDP stream packets to the requested target,
  network password checks, and fault injection (hang-ups, errors, truncated
  responses, stalls). `test/mockC64ServerFidelity.test.mjs` checks it against
  values read from a real Ultimate 64.
  To compare an extended mock with a device you own, run
  `C64_REAL_BASE=http://<device> npm run compare:rest`. Always set
  `C64_REAL_BASE`. The script needs network protection off and changes the
  device heavily: it writes memory, debug registers and configuration, resets
  and reboots the machine, runs programs, and starts streams and drive
  operations. Take a `c64_config snapshot` first and `restore` it afterwards.
- **U2-family cartridges (Ultimate-II, II+, II+L):** the same mock, with the <!-- A:TOOL-884 -->
  client in the `u2` profile (`C64_MODE=u2`), which leaves out what the
  cartridge firmware lacks: `machine:input`, debug registers, power-off and <!-- A:TOOL-007 -->
  streaming. The mock answers HTTP 501 for `machine:input` and power-off and 404 for debug registers and streams. Its `u2-3.15a`
  fixture is modelled from the 3.15a source, not recorded from a cartridge,
  and the fidelity test checks only values from a real Ultimate 64.
- **VICE:** `src/vice/mockServer.ts` simulates the Binary Monitor protocol. The <!-- A:TOOL-885 -->
  VICE legs also run against a real VICE
  (`./build test --platform vice --target device`).

A mock is only as good as our knowledge of the firmware, so it can't prove
that a feature works on the machine.

### Hardware-in-the-loop testing

**When it's required.** If your change adds or changes behaviour on the
`c64u` or `u2` backend, you must also test it on the physical device it
targets. This
includes bug fixes in operations that only run on Ultimate hardware and
changes to shared code that talks to the device, such as `src/c64Client.ts`.
Pure logic that never reaches the device, such as an assembler or a
converter, needs unit tests only. A change that only affects VICE uses the
real VICE leg instead. The mock tests are required in every case; the
hardware test comes in addition.

| The feature targets | Test it on |
| --- | --- |
| C64 Ultimate or Ultimate 64 (for example streaming, `machine:input`, power control, Ultimate configuration or storage) | an Ultimate 64 (any model) or a Commodore 64 Ultimate |
| U2-family cartridges | an Ultimate-II+L (or II, II+) plugged into a real C64. On a C64 Ultimate or Ultimate 64 host, set "C64 and Cartridge Settings" / "Cartridge Preference" to External at runtime (never save it to flash) and restore it afterwards; with Auto the runners were reported to fail with HTTP 500 when the host does not detect the cartridge (not verified here), so External is the test setup |
| Both | one device of each kind |

**If you don't have the device,** say so in the issue before you start. The
maintainer can run the hardware test or agree with you what evidence is
enough. Don't list a backend in `operationPlatforms` that nobody has tested.

**How to run it:**

1. **Record the device.** `curl http://<device>/v1/info` returns the product, <!-- A:TOOL-886 A:REST-023 -->
   firmware and FPGA versions. Add `-H 'X-Password: <password>'` if network
   protection is on.
2. **Configure C64 Bridge for it** in a file of its own outside the checkout, <!-- A:TOOL-887 -->
   such as `~/.c64bridge/hil.json`, so your usual configuration stays
   untouched and no password can be committed:
   `{ "c64u": { "host": "<device>" } }`. For a U2 cartridge use
   `{ "u2": { "host": "<device>" } }` and start the server with
   `C64_MODE=u2`. Add `"networkPassword"` if the device has one. Don't export
   `C64BRIDGE_CONFIG` in your shell; set it only on the server command in
   step 4.
3. **Run the real-device suite** on an Ultimate 64 or C64 Ultimate (there is <!-- A:TOOL-888 -->
   none for this command for U2 cartridges; for those use the hardware-in-the-loop suite, `npm run hil -- --backends u2`, see `scripts/hil/README.md`):
   `./build test --real --base-url http://<device>`. It resets and reboots the
   machine and runs a BASIC program, so don't run it while someone else uses
   the device. It doesn't read the password from the configuration file: set
   `C64U_PASSWORD=<password>` or turn network protection off.
4. **Run your feature end to end on your branch.** Run `npm run build`, then <!-- A:TOOL-889 -->
   start the server on the loopback HTTP transport with a token, so no other
   local process can drive the device through it:
   `C64BRIDGE_CONFIG=$HOME/.c64bridge/hil.json C64BRIDGE_HTTP_TOKEN=<token> npm start -- --http 3000`.
   Call your operation with `curl`, as in the README's
   [HTTP invocation](README.md#http-invocation) section (replace the
   operation and arguments with yours):

   ```bash
   curl -s http://127.0.0.1:3000/mcp \
     -H 'Content-Type: application/json' \
     -H 'Accept: application/json, text/event-stream' \
     -H 'Authorization: Bearer <token>' \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"c64_program","arguments":{"op":"run_prg","path":"build/game.prg","location":"host"}}}'
   ```

   An MCP client works too: configure it to run `node dist/index.js` from your
   checkout, with the absolute path of the file as `C64BRIDGE_CONFIG` in its
   `env` block. Check the outcome on the machine, not only in the tool result:
   read the screen with `c64_memory read_screen`, or capture a frame with
   `c64_graphics capture_frame` and `format: "png"` on an Ultimate 64 or C64
   Ultimate. A U2 cartridge has no video stream, so photograph the screen. <!-- A:STRM-018 -->
5. **Show red/green.** Repeat step 4 on `main` or with your change reverted
   (rebuild and restart the server after switching) and show that the result
   differs as expected. For a new operation, the red run is the error that
   the operation doesn't exist.
6. **Leave the device as you found it.** Remove test files and restore changed
   configuration (`c64_config snapshot` before, `restore` after). Don't flash
   firmware or switch power unless the feature is about exactly that.

**Evidence in the pull request.** Add a "Hardware test" section with:

- the device: product, firmware and FPGA versions from `/v1/info`, and for a
  cartridge the C64 model it was plugged into
- the commit you tested
- the commands or tool calls you ran, with their results on your branch and
  on `main`
- the summary of the real-device suite run (Ultimate 64 or C64 Ultimate)
- a screenshot, frame capture or photo showing the result on the machine
- anything you couldn't test, and why

Attach longer logs as files. Before posting a configuration, a log or a
`/v1/info` response, replace passwords with `***` and remove host names or
addresses you don't want to share.

## Documentation

A user-facing change updates, in the same pull request:

- [`AGENTS.md`](AGENTS.md) for anything an agent needs to know, such as a new
  operation, an effect or a backend limit
- the matching skill under `.github/skills/`
- [`README.md`](README.md) and `doc/` where users read about the feature

`npm run build` generates the README's tool reference and contents list; <!-- A:TOOL-890 -->
don't edit those sections by hand. `CHANGELOG.md` is written at release time.

### Technical facts in the knowledge base

Agents act on the facts in `data/`, the skills, `AGENTS.md` and the served
guides without checking them, so each technical assertion is traceable to
evidence. The rules are in
[`doc/knowledge/conventions.md`](doc/knowledge/conventions.md); in short:

- A new or changed assertion names the targets it applies to (stock C64,
  C64U, U64, U2 family, VICE, with the firmware where it matters), carries an
  ID marker `<!-- A:DOMAIN-nnn -->` at the end of its line, and has a row in
  `doc/knowledge/assertions/<domain>.tsv` with real evidence: pinned source,
  ROM bytes, a publication, a VICE experiment or a hardware measurement.
  Another document of this repository, a mock or a passing API call is not
  evidence.
- Where practical, a test in `test/knowledge/` checks the assertion against
  an independent oracle and fails for the wrong value. A row with method
  `test` needs a test that CI runs: a hardware case or a VICE experiment
  outside the CI VICE step does not count.
- Physical cases go in `scripts/hil/knowledge/cases/` and run by hand with
  `npm run hil:knowledge -- --target <t> --host <address>`. The runner stops
  before any write unless the device's `/v1/info` product is the target's, and
  it refuses to write ledger rows while the case or runner code differs from
  the commit (`--allow-dirty` records the code's blob ids with `dirty: true`).
  Each ID a case lists needs a named check
  (`ctx.check(key, ok, detail, ids)`) or a `ctx.notApplicable(ids, reason)`
  record. The ledger row stores a verdict per ID, and a `ledger:` citation
  counts only when that row has a `pass` verdict for the ID, no
  `configDiffers`, no error, and code provenance (`code`) that names the case
  and the runner and whose blobs are reachable from HEAD. Merge a pull request
  that adds ledger rows with a merge commit: a squash merge drops the commits
  that hold those blobs, and the citations then fail in every clone of `main`. A row without verdicts or without `code` is cited as
  `legacy:<date>@<ts>` (with `#<observed key>` when the row does not list the
  ID), which `knowledge:status` lists until the case is run again. A failed
  check without an ID leaves no `pass` verdict in its run. A `physical` row
  names a measurement: a `ledger:`, `legacy:` or `issue:<n>@<target>` code.
- VICE experiments (files that call `viceKnowledgeTest` or `gateVice`) run
  locally with `KNOWLEDGE_VICE=1`. They need x64sc 3.11, the ROM images
  (`node scripts/fetch-vice-roms.mjs`) and, for the gamedev tests, 64tass
  1.60. Add a new experiment file to the `KNOWLEDGE_VICE: "1"` step of the
  `knowledge-vice` job in `.github/workflows/build-and-test.yaml`, which runs
  in an image built from the `Dockerfile` of the same commit;
  `knowledge:check` reads that list. A test protects an ID only through its
  title or the first argument of `knowledgeTest`. A comment protects nothing,
  with one exception: in a table of rows that a `knowledgeTest` loop iterates,
  the `A:` token in the comment of a row counts when that row's code holds the
  quoted ID. A skipped, todo or commented-out test protects nothing: this
  includes `{ skip }` and `{ todo }` options or options passed as a variable,
  a `describe.skip` block, the title of any `describe` block, and a test whose
  body calls a bare `t.skip` or returns early with `if (!x) return;` without a
  gate helper. Use `skipOrFail`
  (`test/helpers/knowledgeVice.mjs`) instead of a bare `t.skip`, so that CI
  fails when a tool is missing.
- A change to hardware-facing code, a mock or a firmware assumption runs
  `npm run knowledge:trace -- <ID>` for the affected assertions and updates
  the documents and evidence it invalidates. Don't change a document or a mock
  only to make a test pass: first find out which of them is wrong.
- `npm test` runs `knowledge:check`. `npm run knowledge:status` lists
  unverified assertions, stale hardware evidence (`--device <host>` compares
  the device's product, firmware, build commit, core and FPGA version with
  the evidence recorded for that product only), rows with `legacy:` evidence
  of any method, newer runs that fail for an ID with a cited `pass` row,
  assertions without a test that CI runs, and targets that a row infers
  rather than observes. `knowledge:check` refuses a `test:` code whose file
  has no test tagged with the ID that CI runs; cite such a file as
  `see:<file>`, which is a pointer and not coverage.
- No public source builds the C64U firmware. A `source`, `test`, `physical`
  or `emulator` row covers `c64u` only with a C64U observation (a cited ledger row or
  `issue:<n>@c64u`; for a `test` row also a `c64u@<firmware>` target with a
  `legacy:<date>` code whose date is that of a C64U record: a ledger row of
  `c64u` or a result file in `data/ultimate/bench/results/` that records a
  C64 Ultimate) or with the note "c64u inferred from <basis>, not measured".
  `any` means every target (`c64`, `c64u`, `u64`, `u64e2`, `u2`, `vice`). In
  a `source` or `test` row it is treated as that list: `c64u` needs the C64U
  observation or the note above, whatever `rom:` or `ref:` codes the row has,
  and in a `source` row each other target needs a source that builds it, a
  `rom:` or `ref:` code or an observation; the note "any inferred from
  <basis>, not measured" covers all of them. A `rom:` or `ref:` code covers
  neither `c64u` nor `any` in a `physical` or `emulator` row either. An
  `emulator` row observes VICE; any other target, `any` included, needs its
  own evidence or such a note.
  Rows with method `reference`, `design` or `calc` are not checked for
  targets.
- The method names the kind of evidence: a `reference` row needs a `ref:`
  code, a `source` row a `src:` or `git:` code, a `rom` row a `rom:` code.
  A `git:<commit>..<ref>` code is checked for containment where a local clone
  of the source is present. `checked` is not older than the newest cited
  ledger row (of the checked target, for a `physical` row).
- A run that failed for an ID with the same case code and on the same build
  as a cited `pass` row is named in the note with its cause
  (`<ts> (not cited): <cause>`); `knowledge:check` fails otherwise, so a case
  is not rerun until it passes.
- Historical records (disposition `historical` in
  `doc/knowledge/inventory.tsv`) have served `no`: they are not indexed for
  RAG and not packaged; `knowledge:check` compares the inventory `served`
  column with the RAG index and the `files` list of `package.json`.
- Maintenance after a change:
  - Changed Markdown in `data/`: run `npm run rag:rebuild` and commit the
    `data/embeddings_*.json` files. `knowledge:check` fails while an indexed
    chunk differs from the current file.
  - Changed ROM extraction or ROM hashes: run `npm run knowledge:fixtures`
    (CI runs `node scripts/knowledge.mjs fixtures --verify`).
  - Changed REST behaviour of a device or a new firmware: record the fixture
    with `npm run hil:knowledge -- --target <t> --host <address> --case rest-conformance` and
    add or update the matching mock profile in `scripts/mockC64Server.mjs`.
    A fixture without a mock profile fails `test/restMockConformance.test.mjs`.

## Writing the pull request

- **Use draft status** until the work is ready for review.
- **Title it as a Conventional Commit** (`feat: ...`, `fix: ...`, `docs: ...`,
  `test: ...`). For a squash merge the title becomes the commit message on
  `main`.
- **Commit source and the files `npm run build` regenerates** (README
  sections, `mcp/`). Don't commit `dist/`, `coverage/` or `artifacts/`; add
  files by name, not with `git add -A`.
- **Don't force-push or rewrite commits during review.** Push new commits and merge `main`
  into your branch when needed. Pull requests are squash-merged, except one that adds `evidence/ledger.jsonl` rows, which is merged with a merge commit (see the knowledge contract above).
- **Answer [Check a change](doc/adr/README.md#check-a-change)** in the
  description. A change that touches a decision record also needs a neutral
  review with the verdict PASS.
- **The description states five things:**
  - the problem, with the issue link (`Fixes #123`)
  - what you changed, and why this approach
  - how you tested it: the commands, which tests failed before your change
    and pass after it, the VICE version, and for Ultimate hardware the
    [hardware test evidence](#hardware-in-the-loop-testing)
  - anything known to be missing or untested
  - if you used AI tools: the models, reasoning effort and tool, and the
    adversarial review findings with what you changed in response

The maintainer reviews by hand and may adjust the change while merging. If an
issue or pull request has gone quiet for a couple of weeks, a friendly
reminder is welcome.

## Using AI tools

AI-assisted development is strongly encouraged. C64 Bridge exists so that AI
agents can build software for the C64, and the project is developed the same
way: the maintainer sets the direction and reviews every change, and AI
coding agents do much of the implementation, held to the same tests, CI and
hardware checks as any other code. You remain the author: you must understand
the change and be able to explain it in review.

The rules below are current as of **November 2026**. The design and
implementation rows of the table apply to changes that need an issue, because
those have a design step. The adversarial review applies to every
AI-assisted change to code or tests, including small fixes. The
rules are taken on trust; whether a pull request is merged is still decided by
the tests, the evidence and the review.

| Step | Required model |
| --- | --- |
| Requirements and design: the issue, the proposed tools and operations, the test plan | top tier with high reasoning effort: Claude Opus 5.5, Claude Fable 5.2 or Sol 6.2 |
| Implementation: code and tests, following the agreed design | Claude Sonnet 5.5 or a more capable model |
| Adversarial review after the implementation | top tier with high reasoning effort, as for design |

An equivalent or newer top-tier model from another vendor is fine. If you're
unsure whether a model qualifies, or have no access to one, ask in the issue.

Why the split: design mistakes (a wrong tool boundary, a duplicated
operation, a missed safety rule) carry into every later step and are costly
to undo once merged, so they get the strongest reasoning. Once the design is
agreed, the implementation is held to it by the tests written first, CI and
review, so a capable mid-tier model is enough.

**Tooling.** Use an agentic coding tool that can read the repository and run
the tests, such as Claude Code or Codex CLI; a chat window that only sees
pasted snippets can't check its work against the code. Point it at this file
and [`AGENTS.md`](AGENTS.md) before it starts.

**Adversarial review.** Run at least one round before you mark the pull
request ready for review:

1. Start a fresh session with a top-tier model, not the one that wrote the
   code, so it isn't anchored on its own reasoning. A different vendor is
   better still.
2. Give it the diff, the issue if there is one, and this file, and ask it to find problems,
   not to confirm the change works: bugs, missing or weak tests, tests that
   pass without the change, duplicated tools or operations, wrong effect
   declarations, and documentation that no longer matches the code.
3. Fix the findings, or say in the pull request why one doesn't apply. After
   substantial fixes, run another round.

**Check the agent's work.** Make sure each new test fails for the right
reason; agents sometimes write tests that copy the implementation or pass
without the change. Check its claims against the code and, where it matters,
the device or VICE. Keep it to the agreed scope; agents tend to tidy
unrelated code.

## Working together

Most work here happens in spare time. Be kind and assume good intent; a short
reply usually means a busy person. When you disagree, give something concrete
(a test result, a measurement, a line of code) and an alternative. Keep
discussion in the issue or pull request so others can follow. Once a decision
is made, build on it; raise new evidence in the issue. The maintainer makes
the final call on direction.

## Issues, questions and security

- **Questions, early ideas, things you made:**
  [Discussions](https://github.com/chrisgleissner/c64bridge/discussions)
  (Q&A, Ideas, Show and tell). When an idea becomes a concrete proposal, open
  a feature request and link the discussion.
- **Bugs and feature requests:** use the
  [issue forms](https://github.com/chrisgleissner/c64bridge/issues/new/choose);
  blank issues are off so every report carries what's needed to act on it.
  A bug report attaches the session log from `~/.c64bridge/diagnostics/` (or
  `C64BRIDGE_DIAGNOSTICS_DIR` / `C64BRIDGE_STATE_DIR` if set), with passwords
  replaced by `***`. A feature request describes the need, the existing tools
  you checked, and the proposed tool, `op`, backends and effect. For setup and
  connection problems, check the
  [troubleshooting guide](doc/troubleshooting-mcp.md) first.
- **Security problems:** report privately through
  [GitHub's vulnerability reporting](https://github.com/chrisgleissner/c64bridge/security/advisories/new),
  as described in [SECURITY.md](SECURITY.md), never in a public issue.

## License

GNU General Public License v2, see [LICENSE](LICENSE). Contributions are
accepted under the same terms.
