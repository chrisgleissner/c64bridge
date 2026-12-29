# SIDSOURCE sample render artifacts

CI renders the 14 public SIDSOURCE example scores with: <!-- A:SWV-200 -->

```sh
node scripts/render-sidsource-examples.mjs --out-dir <directory>
```

The output contains one byte-exact `<slug>.yaml` and one full-length `<slug>.mp3` per public example, plus `manifest.json` with source/audio SHA-256 hashes, the renderer used, and the arranged duration. <!-- A:SWV-201 -->
The output ends at the arranged duration, including the score's release tail. <!-- A:SWV-202 -->
`game_songs` holds three songs; its MP3 contains the first one, `title`. <!-- A:SWV-203 -->
CI uploads the directory as the `sidsource-examples` artifact. <!-- A:SWV-204 -->
The tag-release workflow renders from that tag's own source snapshot, validates every asset against the manifest, and attaches the 28 MP3/YAML files to the GitHub release. <!-- A:SWV-205 -->
The renders are not included in the npm package. <!-- A:SWV-206 -->

The 13 examples without CIA2 samples are rendered as one sidplayfp PSID per SID, then mixed with the score's pan law. <!-- A:SWV-207 -->
Per-SID PSIDs preserve the full resolved voices and support the 8- and 9-SID scores without relying on sidplayfp's multi-SID PSID limit. <!-- A:SWV-208 -->
The renderer honors each declared SID model. <!-- A:SWV-209 -->
These are software renderings of the resolved score and mixer settings; sidplayfp does not model the C64's surrounding timing and electrical audio path.

`digi_groove` is recorded from its compiled standalone PRG in VICE so its CIA2 NMI volume-register samples play along with both SID chips. <!-- A:SWV-210 -->
Both chips in that score are centered 8580s, so the VICE stereo output is folded to mono and duplicated to both channels. <!-- A:SWV-211 -->
VICE's ALSA `null` output discards host playback while allowing the recorder to drain; the rendered signal still comes from VICE's SID emulation and PRG execution. <!-- A:SWV-212 -->
Its MP3 receives a fixed 10 dB gain (chosen by comparing levels with a U64 capture that is not kept in the repository) with no limiter or compressor; the script does not check the peak level, and the manifest records this gain. <!-- A:SWV-213 -->
This does not claim hardware capture fidelity.
A VICE run that drops audio, misses the requested cycle limit, or produces no samples fails the job. <!-- A:SWV-214 -->

The renderer image supplies VICE with the generic BASIC, KERNAL and character ROMs from the MEGA65 Open ROMs project, pinned to commit `ad178dbe4d48cd6a317737a8e0e7e662f7e33d32` and checked against fixed SHA-256 hashes during image build. <!-- A:SWV-215 -->
These LGPL-3.0-or-later ROMs avoid bundling proprietary C64 firmware. Their license and attribution are in [`doc/third-party/MEGA65-Open-ROMs-LICENSE.txt`](third-party/MEGA65-Open-ROMs-LICENSE.txt); VICE receives their paths explicitly through `C64BRIDGE_VICE_ROM_DIR`. <!-- A:SWV-216 -->
