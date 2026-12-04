<!--
c64bridge additions to the SIDWave specification. scripts/sync-sidwave-data.mjs inserts each block below the heading
named in its marker and writes the result to data/sound/sidwave.md. The heading must be one line of the sidwave
package specification. Links are relative to data/sound. This comment is not copied.
Assertion markers in a block are copied with it; the server removes them from served text.
-->

<!-- after: # SIDWave Format Specification -->
**Using this specification with the c64bridge MCP server.** `c64_sound` with `op: compile_play` compiles a score and plays it, and `op: pipeline` also records and analyzes the output. <!-- A:SWV-250 -->
Statements about the `sidwave` command apply to the command line.
The server offers `c64_sound` operations such as `validate`, `lint`, `format`, `compile`, `convert`, `compose`, `complete` and `reconstruct`. <!-- A:SWV-251 -->
Paragraphs introduced by **c64bridge** describe the server.

LLM → SIDWave (YAML) → MCP compiler → PRG or PSID → C64 / Ultimate / VICE playback

<!-- after: ## Generated pieces -->
**c64bridge.** `c64_sound` with `op: generate` plays a seeded eight-bar piece once (longer or shorter when `steps`, `pattern` or `tempoMs` set the lead length, and the style speed can be raised for short `tempoMs`) and returns a short summary and the resource URI for a bundled example in the chosen style. <!-- A:SWV-252 -->
Set `includeScore: true` to receive the generated SIDWave source and lead timeline. <!-- A:SWV-253 -->
Like `play_preset`, it loads the song as a PRG with its own player, which replaces the program in memory. <!-- A:SWV-254 -->
The styles are `chiptune` (130 BPM, speed 2), `ambient` (80 BPM) and `funk` (105 BPM). Use `seed` to reproduce the harmony and melody. <!-- A:SWV-255 -->

`root` sets the tonic and lead register. An explicit `pattern` repeats semitone offsets relative to that root. <!-- A:SWV-256 -->
`steps` sets the number of lead notes and `tempoMs` sets their spacing with `preset: classic`. <!-- A:SWV-257 -->
The `expression` preset uses varied phrasing and retains its 250, 180, 180 and 400 ms timing cycle when you customize the lead length, pattern or spacing. <!-- A:SWV-258 -->
The accompaniment then runs to the end of the final bar.
`waveform` overrides the lead sound, and `system` sets the score timing to PAL or NTSC. By default, timing follows the machine. <!-- A:SWV-259 -->

`op: generate` uses composer 1. `op: compose` writes a composer 2 score without playing it. <!-- A:SWV-260 -->

The next paragraph describes the command line.

<!-- after: ### Playback setup -->
**c64bridge.** On Ultimate backends, `compile_play`, `pipeline`, `play_preset`, `generate` and `play` (for music that it compiles to a SIDWave PRG) start a SIDWave PRG without a reset when BASIC is idle at `READY.` the SIDWave player owns the IRQ and the keyboard queue is idle, or an unmanaged SIDWAVE IRQ stub of an earlier player is installed with the default NMI vector `$FE47` and the keyboard queue is idle. <!-- A:SWV-261 -->
After an explicit `pause` they always use the normal PRG runner. <!-- A:SWV-261 -->
The server detaches the previous player, clears the SID registers, DMA-writes the PRG body, and queues a BASIC `SYS` command. <!-- A:SWV-262 -->
Other machine states use the normal PRG runner. <!-- A:SWV-263 -->

The capture harness at `scripts/sidwave-hil.mjs` in the c64bridge repository uses the same launcher. <!-- A:SWV-153 -->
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

VICE playback through the server automatically sets and restores `SidStereo` and `Sid2AddressStart` through `Sid8AddressStart` using the Binary Monitor. <!-- A:SWV-273 -->
These are the resources for the VICE 3.10 options `-sidextra` and `-sid2address` through `-sid8address`. <!-- A:SWV-274 -->

The rest of this section describes the command line and the device settings that apply to both.

<!-- after: ### CIA2 volume digis -->
**c64bridge.** Never send raw PCM through tool arguments beyond a few hundred samples. <!-- A:SWV-275 -->
A `file:` source read by the server follows the [host path and size rules](../../doc/hardening-behavior.md) in place of the command line's `--allow-dir` rule. <!-- A:SWV-276 -->

To preview a sample, use `c64_sound` with `op: sample_render` and optional `definition`, `rate` and `outputDir`. <!-- A:SWV-277 -->
It defaults to a kick at 4,000 Hz and writes its quantized output as a mono WAV under `artifacts/samples`. <!-- A:SWV-278 -->
Pass its returned `outputPath` as `wavPath` to `c64_sound` with `op: analyze` to analyze the file without recording from a device. <!-- A:SWV-279 -->

<!-- after: ## Playable examples -->
**c64bridge.** Open the [composition index](c64://sound/examples) and use the names with `c64_sound` `play_preset`. <!-- A:SWV-280 -->
The result includes the resource URI and a short summary. Set `includeScore: true` to include the YAML in the result. <!-- A:SWV-281 -->
Each original YAML except `fuer_elise` (a legacy arrangement) has `Techniques` and `Learn` header comments, and most also have a `Form` outline. <!-- A:SWV-282 -->
`wall_of_sid` has nine SIDs: it plays on an Ultimate with `configure: true` and a fitted SID in socket 1, and not on VICE (8 SIDs at most). <!-- A:SWV-283 -->

The `sidwave examples` command below is the command line equivalent.
