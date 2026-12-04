# SID Quick Reference (for RAG)

See `data/sound/sid-spec.md` for the full guide. This stub ensures the RAG index includes SID guidance. <!-- A:MEM-117 -->

- Base address: $D400 <!-- A:SID-010 -->
- Voice control: $D404/$D40B/$D412 (bits: NOISE PULSE SAW TRI TEST RING SYNC GATE) <!-- A:SID-014 -->
- Play note: set FREQ LO/HI, PW LO/HI, AD, SR; set CTRL with waveform|GATE; set the master volume in `$D418` (0 after the KERNAL reset, which is silent) <!-- A:SID-119 -->
- Stop note: clear GATE bit in CTRL <!-- A:SID-041 -->
- Volume/filter: $D418 (bits 0..3 volume, 4..6 LP/BP/HP) <!-- A:SID-022 -->
- Filter cutoff: $D415/$D416 (11 bits) <!-- A:SID-020 -->
- Useful effects: arpeggio (rewrite FREQ), vibrato (modulate FREQ), PWM (modulate PW), filter sweeps ($D415/$D416)
