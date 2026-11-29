# Fix pass 1 after R2.md (director) and CRITIC.md (critic)

Findings keep their IDs: B/C from R2.md, K<n> is defect n of CRITIC.md. R2.md wins where the two differ.

| Package | Fixer | Findings |
| --- | --- | --- |
| FS | sol | B1, C1, C2 (with K10: light MIDI, GoatTracker, SID and WAV first, rest dimmed; losses panel moves to the round trip), C3, C4, K2, K3 (the 1:39-1:45 prompt: running picture behind it, not a frozen dimmed one), K6, K7 (C64 pane dim level 0.6, other panels unchanged), K11 |
| FN | sonnet | B2 (with K8: short live C64 pictures for a few tools where a recording already shows them; durations unchanged), B3, K15 (Short music beat shows SIDWave text turning into the waveforms) |
| FL | luna | B4/K14, K12, K13 (shorter footnote "Scripted demo in VICE. Rebuilding scores from SID files is experimental.") |

Not applied:

- K1 (show real hardware): this production records VICE only. It stays open for the owner, who can add hardware footage.
- K4 and the title part of K9: the owner requires a title screen first, held long enough to read.
- K9 (merge the overview and hardware beats): the chapter overview is an owner requirement and the director accepted it.
- K5 (centre the Short): the left shift keeps the area under the YouTube Shorts buttons free (safe-area check 10).

Rules for every package: change only what your findings need; keep durations and the 19010 / 2990 frame totals;
`npm test --prefix video` passes; record departures in DEVIATIONS.md; no git commits.
