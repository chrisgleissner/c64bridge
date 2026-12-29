<!--
c64bridge additions to the SIDSource specification. scripts/sync-sidsource-data.mjs inserts each block below the heading
named in its marker and writes the result to data/sound/sidsource.md. The heading must be one line of the sidsource
package specification. Links are relative to data/sound. This comment is not copied.
Assertion markers in a block are copied with it; the server removes them from served text.
-->

<!-- after: # SIDSource language specification -->
**Using this specification with the c64bridge MCP server.** `c64_sound` with `op: compile_play` compiles a score and plays it, and `op: pipeline` also records and analyzes the output. <!-- A:SWV-250 -->
Statements about the `sidsource` command apply to the command line.
The server offers `c64_sidsource` operations such as `validate`, `lint`, `format`, `compile`, `convert`, `compose`, `complete` and `reconstruct`. <!-- A:SWV-251 -->
Paragraphs introduced by **c64bridge** describe the server.

LLM → SIDSource (YAML) → MCP compiler → PRG or SID → C64 / Ultimate / VICE playback

<!-- after: ## Generating and completing scores -->
**c64bridge.** `c64_sound` with `op: generate` composes a piece with composer 2 and plays it once. The piece is the score that `c64_sidsource` `op: compose` writes for the default profile of the style, with form, harmony and melody chosen by the seed. The call returns a short summary and the resource URI for a bundled example in the chosen style. <!-- A:SWV-286 -->
Set `includeScore: true` to receive the generated SIDSource source and lead timeline. <!-- A:SWV-253 -->
Like `play_preset`, it loads the song as a PRG with its own player, which replaces the program in memory. <!-- A:SWV-254 -->
The styles are `chiptune` (130 BPM), `ambient` (80 BPM) and `funk` (105 BPM). Their default composer profiles are `chip-aaba-minor`, `soft-aaba-minor` and `funk-vc-dorian`. Use `seed` to reproduce the harmony and melody. <!-- A:SWV-287 -->

`root` sets the tonic and the lead register, and `system` sets the score timing to PAL or NTSC. By default, timing follows the machine. <!-- A:SWV-288 -->

`op: generate` and `op: compose` both use composer 2. `op: compose` writes the score without playing it and also accepts `profile` and `cycleBudget`. <!-- A:SWV-289 -->

The next paragraph describes the command line.

<!-- after: ## Output formats and limits -->
**c64bridge.** On Ultimate backends, `compile_play`, `pipeline`, `play_preset`, `generate` and `play` (for music that it compiles to a SIDSource PRG) start a SIDSource PRG without a reset in three cases: BASIC is idle at `READY.`; the SIDSource player owns the IRQ and the keyboard queue is idle; or an unmanaged SIDSource IRQ stub is installed, the NMI vector is `$FE47`, and the keyboard queue is idle. <!-- A:SWV-261 -->
After an explicit `pause` they always use the normal PRG runner. <!-- A:SWV-261 -->
The server detaches the previous player, clears the SID registers, DMA-writes the PRG body, and queues a BASIC `SYS` command. <!-- A:SWV-262 -->
Other machine states use the normal PRG runner. <!-- A:SWV-263 -->
A player with `volume_fast` or `oscillator` samples keeps the CPU and is not detached: the server resets the machine to stop or replace it. <!-- A:SWV-309 -->

The capture harness at `scripts/sidsource-hil.mjs` in the c64bridge repository uses the same launcher. <!-- A:SWV-153 -->
It starts recording before launching the score so the capture includes startup.

These operations accept `configure: true`.
On supported Ultimate firmware, the server snapshots the SID addressing, sockets, mixer, and UltiSID stores in memory. <!-- A:SWV-264 -->
It clears the old SID windows before changing the map and clears the new windows afterward. <!-- A:SWV-265 -->
It restores the changed settings when playback stops,
is replaced, the machine resets, or the active backend switches. <!-- A:SWV-266 -->
A dry run leaves the device alone. <!-- A:SWV-267 -->

With `configure: true`, the `ultisid8` layouts disable mirroring and split both UltiSIDs with `1/4 (A7,A8)`. The bases are `$D400` and `$D420`. <!-- A:SWV-268 -->
The layouts map and enable the required sockets at `$D440` and `$D460`. <!-- A:SWV-269 -->
For explicit maps, the server can configure subsets of those windows and maps using up to four unsplit decoders. Other maps require manual setup. <!-- A:SWV-270 -->
For `cpu: turbo`, the server snapshots the turbo settings store and selects the registers mode advertised by firmware. <!-- A:SWV-271 -->
Without `configure`, the playback result lists the needed device settings. <!-- A:SWV-272 -->
[Owner configurations](../ultimate/multisid.md#owner-configurations-and-settings),
[Ultimate turbo registers](../ultimate/hardware.md)

VICE playback through the server automatically sets and restores `SidStereo` and `Sid2AddressStart` through `Sid10AddressStart` using the Binary Monitor. <!-- A:SWV-273 -->
These are the resources for the VICE 3.11 options `-sidextra` and `-sid2address` through `-sid10address`. <!-- A:SWV-274 -->

The tables below describe the command line.

<!-- after: ## CIA2 digis -->
**c64bridge.** Never send raw PCM through tool arguments beyond a few hundred samples. <!-- A:SWV-275 -->
A `file:` source read by the server follows the [host path and size rules](../../doc/hardening-behavior.md) in place of the command line's `--allow-dir` rule. <!-- A:SWV-276 -->

To preview a sample, use `c64_sidsource` with `op: sample_render` and optional `definition`, `rate` and `outputDir`. <!-- A:SWV-277 -->
It defaults to a kick at 4,000 Hz and writes its quantized output as a mono WAV under `artifacts/samples`. <!-- A:SWV-278 -->
Pass its returned `outputPath` as `wavPath` to `c64_sound` with `op: analyze` to analyze the file without recording from a device. <!-- A:SWV-279 -->

<!-- after: ## Playable examples -->
**c64bridge.** Open the [composition index](c64://sound/examples) and use the names with `c64_sound` `play_preset`. <!-- A:SWV-280 -->
The result includes the resource URI and a short summary. Set `includeScore: true` to include the YAML in the result. <!-- A:SWV-281 -->
Each original YAML except `fuer_elise` (a legacy arrangement) has `Techniques` and `Learn` header comments, and most also have a `Form` outline. <!-- A:SWV-282 -->
`wall_of_sid` has nine SIDs: it plays on an Ultimate with `configure: true` and a fitted SID in socket 1, and on VICE 3.11 or later without `configure`. <!-- A:SWV-283 -->

The `sidsource examples` command below is the command line equivalent.
