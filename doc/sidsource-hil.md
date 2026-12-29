# SIDSOURCE hardware-in-the-loop fidelity check

The harness compares a SIDSOURCE PRG running on a real Ultimate with offline SID stems and the compiled note schedule.

Run: `npm run test:sidsource-hil -- --host <ip> --song <file.yaml|preset:chiptune> [--seconds N] [--out dir] [--latency-ms 4000] [--pan sid1=left,sid2=right] [--model 6581|8580]`. <!-- A:SWV-150 -->
`--replay capture.wav` re-analyses an earlier capture without contacting the device. <!-- A:SWV-151 -->
`--model` defaults to 8580 (`scripts/sidsource-hil.mjs`) and selects the SID model of the sidplayfp reference rendering. `--password` sends the network password as `X-Password` (default: the `C64U_PASSWORD` environment variable). <!-- A:SWV-150b --> The script renders with sidplayfp's random power-on delay and does not mute UltiSID 2, so the calibration below applies to it only with both changed.
`--host` has no default and is required even with `--replay` (with `--replay` it is only recorded in report.json). <!-- A:SWV-152 -->
The script starts the audio stream to this host, starts the PRG with the launcher that `compile_play` uses (`C64Client.playSidSource`), records, stops the stream, and writes `capture.wav` and `report.json`. <!-- A:SWV-153 -->
It exits 1 when the reference comparison below fails. The schedule-based report (next section) is a diagnostic and does not set the exit status. <!-- A:SWV-154 -->
`--configure` only prints the `SID Addressing` settings the song needs (owner layouts in `data/ultimate/multisid.md`) with socket, mixer pan and range-split advice; device configuration is not changed. <!-- A:SWV-155 -->
The Audio Mixer pan must be set by the operator and declared with `--pan`. <!-- A:SWV-156 -->

## Primary method: comparison with a sidplayfp reference (`sidsource/reference` and `sidsource/similarity` in the sidsource package)

The sidplayfp 2.16.0 renderings of the three fixture scores (`scripts/hil/knowledge/fixtures/sidsource/`) at the power-on delays 0, 2000, 4000 and 8000 all had the same schedule-based presence rate: chiptune 1.00, funk 1.00, ambient 0.71. Two renderings at one delay differed by at most 1e-3 of full scale. <!-- A:SWV-292 -->
The primary check compares the capture with a rendering at a fixed delay and uses only features that survive a change of SID model.

1. Reference. Resolve the full arrangement before projecting each SID to `$D400`. The single-SID stems retain the score’s version, filters, dynamics, and resolved echo, unison and centre parts. Render each PSID with sidplayfp and mix it using the score’s pan or the `--pan` overrides. sidplayfp stems omit CIA2 NMI digis. The harness and offline review report this limitation in the console and JSON. Use a VICE capture of the standalone PRG to include the samples. <!-- A:SWV-160 -->
2. Alignment. Onset envelopes of reference and capture (20 ms frames, log energy in 7 bands from 60 Hz to 9 kHz, positive change per band, each band scaled by its own mean, summed, smoothed, max-pooled over +-20 ms) are correlated (Pearson) over the whole song for offsets from -200 ms to `--latency-ms` (default 4000). A song repeats its bars, so the correlation has several maxima one bar or beat apart. Candidates whose correlation is below half of the best one are dropped; of the rest, the best 8 are ranked by the mean chroma similarity of 48 frames spread over the song, and the best of those is used. The first and last third are then aligned again within +-200 ms of the chosen offset; both offsets and the drift are reported. <!-- A:SWV-161 -->
3. Similarity on 300 ms frames every 50 ms after alignment. Chroma: Hann-windowed zero-padded FFT magnitudes summed per semitone band (A1 to B5), log-compressed, whitened by subtracting the +-12 semitone moving mean (so a loud bass or a dense harmonic series does not dominate), clipped at 0, folded into 12 pitch classes, centred and normalised per frame; the frame score is the cosine. Reported: median and fraction of frames above 0.7 (frames silent in the reference are skipped). Onset: Pearson correlation of the aligned envelopes. Stereo: for songs whose reference has a panned part (90th percentile of |L-R|/(L+R) above 0.3), the mean absolute difference of the per-frame balance. <!-- A:SWV-162 -->
4. Controls, printed in every run: the capture compared with the reference chroma moved up one semitone, and with the reference half a bar later (chroma and onset). A pass needs chroma median >= 0.6, onset correlation >= 0.5, both at least 0.2 above the controls, and balance error <= 0.3 where applicable. <!-- A:SWV-163 -->

Calibration: measured on Ultimate 64 Elite, firmware 3.15a build 7dfaa155a, core 1.50, 2026-12-12 (PAL, UltiSID 1 alone), against sidplayfp 2.16.0 renderings (sidsource 0.12.1, model 8580, delays 0 to 4000) of the three fixture scores (composer 2, seed 65, C3, 8 bars), 53 captures in six runs (three calibration runs and the three cited runs; a funk capture whose song started 5 s late because the device was slow to accept a REST connection is left out). The ranges below are the lowest and highest values of these captures. The cited runs were checked against the ranges of the calibration runs alone. All captures met the chroma and onset criteria of the gate: chroma median 0.93 to 1.00, onset correlation 0.84 to 0.95; controls: +1 semitone chroma 0.04 to 0.23, half-bar chroma 0.00 to 0.38, half-bar onset 0.36 to 0.79. <!-- A:SWV-291 -->
The gate also needs the onset correlation to be at least 0.2 above the half-bar onset control. Per run, that margin was met by funk 3 of 3, ambient 0 of 3 and chiptune 0 to 2 of 3 captures, so the whole gate passed in 3 to 5 of 9 captures per run. The chiptune and ambient scores repeat their rhythm every bar, so a rendering shifted by half a bar still correlates with the capture. <!-- A:SWV-291 -->
A 5 s reference and a 5.5 s capture excerpt of one pair (2026-11-20, random sidplayfp delay; mono, 8 kHz; `test/fixtures/sidsource-hil/`) are a regression test (`test/sidsourceHilFixture.test.mjs`). <!-- A:SWV-291 -->

Limits: a whole capture shifted in time is indistinguishable from latency and passes (the offset is reported). One voice played half a bar late lowers the chroma median by about 0.17 and is not a pass/fail case. Per-SID filters and volumes are not in the reference. The output files are `reference.wav`, `capture.wav` (not written with `--replay`), `spectrograms.png` (reference, aligned capture, difference; needs ffmpeg) and `report.json`. <!-- A:SWV-165 -->

## Diagnostic: schedule-based presence

Method (`sidsource/fidelity` in the sidsource package)

1. Schedule. Each arranged note starts at `frame / fps`, where `fps` is the video frame rate times `speed`. It sounds until its gate-off frame: the earlier of the arranged end and the hard restart (`SIDSOURCE_HARD_RESTART_FRAMES` before the next note on that voice). Voice `v` is on SID `floor(v / 3)`. Instruments with a noise waveform are percussion: only their onset times are kept. <!-- A:SWV-170 -->
2. Offset. The capture starts before the song, so the playback start offset is found by cross-correlating the onset strength of the capture (log-spectral flux, 512-sample Hann frames, hop 128) with a train of triangular pulses (+-12 ms) at every scheduled onset, over lags 0 to `latencySearchMs`, with parabolic refinement. The stream is started first and the PRG after the first datagram, so the offset is the PRG start-up time. <!-- A:SWV-171 -->
3. Pitched notes. For each note the middle 60 % of the sounding time is taken (Hann window, 40 ms to 500 ms). At the fundamental and the next two harmonics the Goertzel power is the maximum over -20, 0 and +20 cents. It is compared with the median power on a 20-cent grid within +-2 semitones, excluding +-30 cents around the target. The medians are floored at the level of a 0.002 amplitude sine (about -54 dBFS), so leakage over silence is not read as a tone. A note is present when the ratio of summed target power to summed median power exceeds 6 dB and the fundamental alone exceeds 6 dB. The 6 dB threshold sits well below the 20 to 60 dB seen with clean tones and above the 0 to 3 dB of an absent note (both ranges observed during development, not retained); it is the `thresholdDb` option. <!-- A:SWV-172 -->
4. Percussion. An onset matches when the energy above 4 kHz within +-30 ms of the expected time is above 4 times (6 dB) the median level of the preceding 100 ms and above 1e-6 absolute. <!-- A:SWV-173 -->
5. Report: offset and confidence, pitched rate overall, per voice and per SID, percussion rate, left and right RMS, and for SIDs declared left or right the summed fundamental power of their notes in each channel with the separation in dB. <!-- A:SWV-174 -->

## Counting rules and limitations

- Notes of different voices with the same pitch (within 50 cents) and overlapping in time are counted once (the first in schedule order). The merged notes are listed in `notes` with `merged: true`. <!-- A:SWV-175 -->
- Notes whose analysis window is shorter than 30 / f seconds cannot be separated from a semitone away with a Hann window. They are reported as `unresolved` and are not counted. The analysis window is 60 % of the note, at least 0.04 s and at most 0.5 s, so a note below about 60 Hz is never judged, and a note at A2 (110 Hz) needs about 0.45 s. The report shows how many notes were not judged, so a high rate with many unresolved notes is not full coverage. <!-- A:SWV-176 -->
- Arpeggios count as present when any of their pitches is. Vibrato, slides and portamento move the pitch by up to the effect depth; an effect deeper than 30 cents can fail the fundamental test.
- A harmonic of another voice can fall on the fundamental or a harmonic of a note. The fundamental must pass alone, but a note an octave or a twelfth above a sounding note is only distinguishable when the lower note lacks that harmonic.
- Filters, SID model differences and mixer levels change levels, not pitch; only presence is tested, not level or timbre.
- The stream is UDP. Missing packets are replaced with silence of the same length, so the timeline stays aligned, but heavy loss lowers the rates. <!-- A:SWV-177 -->
- `test/sidsourceHilFixture.test.mjs` covers the reference comparison only; the schedule-based method has no test.

## Quality gate (`sidsource/scripts/sidsource-review.mjs`, `sidsource/src/audio/sidsourceQuality.ts` in the [sidsource repository](https://github.com/chrisgleissner/sidsource))

In a built `sidsource` checkout, `node sidsource/scripts/sidsource-review.mjs --wav <reference.wav|capture.wav> [--song <file|preset:style>] [--offset-ms N] [--out report.json]` runs offline checks and prints PASS, WARN, FAIL or SKIP per check and a verdict (exit 1 on FAIL). With `--song`, the schedule gives scheduled onsets, bars and sections; the song start in the WAV is found by aligning with a sidplayfp rendering unless `--offset-ms` is given. Checks marked "score" are SKIP without `--song`. Thresholds are `DEFAULT_QUALITY_THRESHOLDS`. <!-- A:SWV-180 -->

| Check | Measure | WARN | FAIL |
|---|---|---|---|
| clipping | samples at or above 0.99 full scale, longest run | run >= 3 | run >= 8 or more than 1e-4 of samples | <!-- A:SWV-181 -->
| glitches (score) | 3 kHz high-pass and 1 ms peaks. A candidate must exceed 8× the 85th percentile of nearby 10 ms spectral peaks and an absolute floor of 0.02. Masks cover arranged attacks, releases, table changes and drum or digi playback. | 1 event | 6 events | <!-- A:SWV-182 -->
| dropouts (score) | RMS below -66 dBFS for more than 30 ms while a note is scheduled | 1 | 3 | <!-- A:SWV-183 -->
| tonal balance | octave band levels 40 Hz to 10 kHz (reported), bass 40-250 Hz against 1-4 kHz, median spectral centroid | bass more than 12 dB below, or centroid above 2.5 kHz | 20 dB, or 3.5 kHz | <!-- A:SWV-184 -->
| fullness | fraction of 100 ms frames with 3 octave bands within 15 dB of the loudest; with score, fraction of bars with bass above -60 dBFS | below 0.5 / 0.8 | below 0.25 / 0.5 | <!-- A:SWV-185 -->
| dynamics | integrated RMS, crest factor, loudness range (10th to 95th percentile of 400 ms RMS, gated at -60 dB); with score, RMS per section (4-bar blocks when there is one named section) | RMS outside -30..-8 dBFS, or section range below 3 dB (loudness range below 3 dB without score) | - | <!-- A:SWV-186 -->
| repetition (score) | per bar chroma sequence similarity with earlier bars | more than 75 % of bars above 0.95 | more than 90 % | <!-- A:SWV-187 -->
| stereo | mono sum energy against the average channel energy; side/mid width per section | loss above 3 dB | above 6 dB | <!-- A:SWV-188 -->
| pitch stability (score) | notes of 0.3 s or more, 100 Hz or more, without vibrato, slide, portamento, arpeggio or wavetable: Goertzel peak in 150 ms windows (2 cent resolution, windows with a peak within 100 cents only, first and last window of a note dropped), worst deviation from the global tuning offset, 95th percentile over notes | above 15 cents | above 30 cents | <!-- A:SWV-189 -->
| pre-roll | peak level of the samples before the song start (up to 50 ms before the offset); SKIP when less than 50 ms of audio precede it | above -60 dBFS | above -50 dBFS | <!-- A:SWV-284 -->

Renderings: delay 0. UltiSID filter curve: 8580 Lo. Both UltiSIDs were mapped at `$D400` and sound: for one sawtooth voice their sum was about 0 to +6 dB above UltiSID 1 alone. Starting both oscillators together with the TEST bit gave +5.97 to +5.98 dB, repeating to 0.05 dB; equal signals in phase give +6.02 dB; the gap of 0.04 to 0.05 dB is unexplained. Captures therefore mute UltiSID 2, where the level repeated to 0.05 dB. Ranges are the lowest and highest value of the six runs of SWV-291; a later run is accepted when every value is at most one range beyond them. Verdicts ignore pitch stability. <!-- A:SWV-293 -->

| song | source | verdict | bass vs mid (dB) | centroid (Hz) | RMS (dBFS) | crest (dB) | loudness range (dB) |
|---|---|---|---|---|---|---|---|
| chiptune | render | WARN | 3.3 | 841 | -26.6 | 13.2 | 2.0 |
| chiptune | capture | WARN | 2.9 to 3.2 | 836 to 855 | -21.3 to -21.2 | 12.9 to 13.2 | 1.4 to 1.9 |
| funk | render | FAIL | 8.4 | 529 | -31.2 | 18.0 | 5.5 |
| funk | capture | FAIL | 8.2 to 8.5 | 511 to 559 | -26.4 to -26.2 | 18.2 to 19.1 | 5.4 to 5.7 |
| ambient | render | WARN | -3.6 | 906 | -26.5 | 13.7 | 1.7 |
| ambient | capture | WARN | -4.3 to -3.5 | 902 to 929 | -21.2 to -21.0 | 12.4 to 12.8 | 1.9 to 2.3 |

No capture or rendering had clipping, dropouts or a bass-free bar. Chiptune and ambient had no glitch event in any capture or rendering; funk had 16 to 18 glitch events in every capture and in the renderings at all four delays, so its glitches check is FAIL (6 events) and its verdict is FAIL; the events are also in the sidplayfp renderings, so the score and the quality gate cause them, not the Ultimate. <!-- A:SWV-294 -->
Dynamics is WARN in every chiptune and ambient signal because no two sections differ by 3 dB, and in the funk renderings because their RMS is below -30 dBFS; it is PASS in the funk captures. The verdicts of chiptune and ambient are WARN because of the dynamics check alone. <!-- A:SWV-294 -->
Chiptune and funk have no unmodulated note of 0.3 s or more, so pitch stability is SKIP; the ambient signals were PASS or WARN. <!-- A:SWV-294 -->
