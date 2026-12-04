# Commodore 64 SID (MOS 6581 / 8580) — Concise Technical Overview

## Overview

- **Voices:** 3 independent oscillators <!-- A:SID-001 -->
  Each has: 16-bit frequency, waveform select (triangle / saw / pulse / noise), pulse-width, ADSR envelope, optional SYNC and RING-MOD.  
- **Global:** Analog multimode filter (LP / BP / HP), resonance, master volume, and read-back registers for OSC3 and ENV3. <!-- A:SID-002 -->
- **Models:** 6581 (original, “warmer”) and 8580 (revised, lower noise). The 6581 filter cutoff is nonlinear and differs between chips; the 8580 cutoff is close to linear. <!-- A:SID-003 -->

---

## Register Map (base = $D400 / 54272)

**Per Voice (1 – 3):** voice N starts at $D400 + 7 × (N − 1). <!-- A:SID-010 -->

| Function | Voice 1 | Voice 2 | Voice 3 | Bits / Notes |
|-----------|----------|----------|----------|--------------|
| Frequency LO | $D400 | $D407 | $D40E | Low byte of 16-bit pitch increment | <!-- A:SID-011 -->
| Frequency HI | $D401 | $D408 | $D40F | High byte | <!-- A:SID-011 -->
| Pulse Width LO | $D402 | $D409 | $D410 | Low 8 bits of the 12-bit value (0-4095) | <!-- A:SID-012 -->
| Pulse Width HI | $D403 | $D40A | $D411 | Bits 0-3 = high 4 bits of the pulse width; bits 4-7 are ignored | <!-- A:SID-013 -->
| Control | $D404 | $D40B | $D412 | **7..0 = NOISE PULSE SAW TRI TEST RING SYNC GATE** | <!-- A:SID-014 -->
| AD | $D405 | $D40C | $D413 | Attack (bits 7-4) / Decay (bits 3-0) | <!-- A:SID-015 -->
| SR | $D406 | $D40D | $D414 | Sustain (bits 7-4) / Release (bits 3-0) | <!-- A:SID-016 -->

**Global:**

| Function | Address | Description |
|-----------|----------|-------------|
| Cutoff LO | $D415 | Bits 0-2 = low 3 bits of filter cutoff | <!-- A:SID-020 -->
| Cutoff HI | $D416 | High 8 bits of filter cutoff | <!-- A:SID-020 -->
| Res/Routing | $D417 | 7..4 = resonance (0–15); 3..0 = route Ext,V3,V2,V1 into filter | <!-- A:SID-021 -->
| Mode/Volume | $D418 | 0..3 = master vol (0–15); 4..6 = LP/BP/HP; 7 = CH3 off | <!-- A:SID-022 -->
| Read-backs | $D419–$D41C | POTX ($D419), POTY ($D41A), OSC3 ($D41B), ENV3 ($D41C): read-only | <!-- A:SID-023 -->

Registers $D400–$D418 are write-only. <!-- A:SID-024 -->
A read of a write-only register returns the last value that was on the SID data bus, which fades to $00 after a while. reSID models this: the value is kept for about 7,400 cycles on a 6581 and about 660,000 cycles on an 8580; real chips vary. <!-- A:SID-025 -->
U64 `ea0ec543` UltiSID: $D400 read after writing $FF to $D404 fades ($FE, ..., $3E) to $00 within about 7,000 to 8,000 cycles, close to reSID 6581. In a headless VICE 3.10 run with default SID settings, `$D400` stayed `$FF` for 2.7 M cycles; sound output state and engine were not recorded, and this has not been verified with an audible sound device. <!-- A:SID-025b -->
Writing to $D419–$D41C has no effect. <!-- A:SID-026 -->
Reads of the unused addresses $D41D–$D41F return $FF according to Mapping the C64 (not verified on a real 6581 or 8580) and the last bus value in reSID. U64 `ea0ec543` UltiSID returns the last bus value, not $FF: after a write of $0F to $D418 they read $0F, $0E after 2 ms and $00 after 2 s. In the VICE 3.10 run (x64sc, default settings) they stayed `$0F`. <!-- A:SID-027 -->

---

## Note → SID Frequency

```
FREQ = round( note_hz * 2^24 / φ2 )   ; 16-bit register value
```

- The oscillator outputs Fout = FREQ × φ2 / 2^24 Hz. <!-- A:SID-030 -->
- φ₂ = system clock  
  - PAL = 985 248 Hz <!-- A:SID-031 -->
  - NTSC = 1 022 727 Hz <!-- A:SID-032 -->
  - These are rounded values. Mapping the C64 uses 985 250 and 1 022 730, and VICE uses 985 248 and 1 022 730. <!-- A:SID-033 -->
- Store FREQ (low/high) into FREQLO/HI.  
- Typical usage: lookup table per note/octave.

**Example (PAL):**

```
FREQ16 = round( (note_hz * 16777216) / 985248 )
```

---

## Basic Play / Stop Sequence

1. Set FREQ, PW, AD/SR.  
2. Write CTRL = waveform bits | GATE (=1) → start note. A gate bit of 1 starts the attack, decay and sustain phases. <!-- A:SID-040 -->
3. Clear GATE bit (keep the waveform bits) to start the release phase. <!-- A:SID-041 -->

---

## Waveforms & Pulse Width

- **Waveform bits:** Triangle = bit 4, Saw = bit 5, Pulse = bit 6, Noise = bit 7. <!-- A:SID-050 -->
- **Pulse Width:** 12-bit ($000–$FFF); $0800 ≈ 50 % duty. <!-- A:SID-051 -->
- Selecting more than one waveform gives a combined waveform. It is not an exact logical AND of the single waveforms, and it differs between the 6581 and the 8580. <!-- A:SID-052 -->
- Combined waveforms are generally louder on an 8580; some combinations that are audible on an 8580 are silent on a 6581. <!-- A:SID-053 -->
- A combination with noise can write zeros into the noise shift register, which then stays stuck until TEST is set. Avoid noise combined with another waveform. <!-- A:SID-054 -->
  Measured 2026-12-03: OSC3 with noise plus triangle stays $00 on U64 `ea0ec543` (UltiSID, sockets disabled) and on C64U 1.2.1. After TEST is set and cleared, noise gives about 160 distinct OSC3 values on the U64 (158, 162 and 163 in three runs) and 117 to 130 on the C64U (117, 121, 123 and 130 in four runs); the count of a random noise sequence varies per run. On the C64U four chips (two UltiSIDs and two ARMSID sockets) were decoded at $D400, so its readback is of an unidentified chip. VICE 3.10 (x64sc, default settings) does not reproduce the lock-up: OSC3 stayed at the constant `$54` before TEST and `$FE` after it (one distinct value) in the measured run. <!-- A:SID-054b -->
- PWM = vary pulse-width in real time.

**Test, sync and ring modulation:**

- TEST = 1 holds the oscillator of its voice at zero. It does not affect the envelope generator. <!-- A:SID-055 -->
- SYNC resets the oscillator of the voice when the oscillator of the source voice completes a period. The source is voice 3 for voice 1, voice 1 for voice 2, and voice 2 for voice 3. <!-- A:SID-056 -->
- SYNC needs a non-zero frequency in the source voice. <!-- A:SID-057 -->
- RING replaces the triangle output of the voice with a ring-modulated triangle; the modulating voice is the same source as for SYNC. The voice must also select the triangle waveform (bit 4); with RING set and triangle clear the effect is not audible. <!-- A:SID-058 -->
- OSC3 ($D41B) reads the upper 8 bits of the voice 3 waveform output and ENV3 ($D41C) the voice 3 envelope level. Neither depends on bit 7 of $D418. Set that bit to remove voice 3 from the direct (unfiltered) audio output. It does not change the filtered path: a voice 3 that is routed through the filter ($D417 bit 2) still enters the filter input, and is heard only while a filter output mode (LP, BP or HP in $D418 bits 4-6) is enabled; with $D417=$04 and $D418=$8F the voice is routed into the filter but no filter output is enabled, so it is silent (reSID filter8580new.cc:768-775 mixer equations). <!-- A:SID-059 -->

---

## Envelope (ADSR)

Attack time per AD high nibble (rise from 0 to peak), decay and release times per low nibble (fall over the full range; the times are for a 1 MHz clock): <!-- A:SID-070 -->

| Value | Attack | Decay / Release |
|-------|--------|-----------------|
| 0 | 2 ms | 6 ms |
| 1 | 8 ms | 24 ms |
| 2 | 16 ms | 48 ms |
| 3 | 24 ms | 72 ms |
| 4 | 38 ms | 114 ms |
| 5 | 56 ms | 168 ms |
| 6 | 68 ms | 204 ms |
| 7 | 80 ms | 240 ms |
| 8 | 100 ms | 300 ms |
| 9 | 250 ms | 750 ms |
| 10 | 500 ms | 1.5 s |
| 11 | 800 ms | 2.4 s |
| 12 | 1 s | 3 s |
| 13 | 3 s | 9 s |
| 14 | 5 s | 15 s |
| 15 | 8 s | 24 s |

- Sustain is a level (0–15 of the peak), not a time. <!-- A:SID-071 -->
- **ADSR delay bug:** the envelope uses a 15-bit rate counter that is not reset when the rate changes. If the new rate period is shorter than the current counter value, the counter first runs on to $8000 and wraps, so the next envelope step is delayed by up to about 32,768 cycles (about 33 ms). <!-- A:SID-072 -->
- **Hard restart** (recommended for a tight attack): a frame or two before the next note, clear GATE and set the release value to 0 (SR low nibble = 0, the shortest rate period). The rate counter then holds only a small count when the next attack starts, which avoids the delay bug. <!-- A:SID-073 -->

---

## Filter Block

- **Cutoff:** $D415 + $D416 (11 bits, 0–2047). <!-- A:SID-060 -->
- **Resonance / Routing:** $D417.  
- **Mode / Volume:** $D418 → LP/BP/HP bits + master volume.  
- **6581:** the cutoff spans about 30 Hz to 12 kHz and is nonlinear in the register value; it varies from chip to chip. <!-- A:SID-061 -->
  MAP64 (p.166) gives a linear formula (30 Hz + 5.8 Hz per register step); treat it as an approximation of this curve. <!-- A:SID-061b -->
- **8580:** the cutoff is close to linear in the register value; reSID models it as 0 to about 12.5 kHz. <!-- A:SID-062 -->
- On Ultimate hardware the UltiSID filter curve and combined-waveform tables are settings, not fixed by the chip model; see [multisid.md](../ultimate/multisid.md). <!-- A:SID-062b -->
- Filter modes can be combined (LP + HP gives a notch), with a single cutoff for all voices. <!-- A:SID-063 -->

---

## Famous Effects

**Arpeggio** – Cycle chord intervals (e.g. 0,+4,+7) each tick by rewriting FREQ.  
**Vibrato** – Small sinusoidal offset of FREQ each tick (software LFO).  
**PWM** – Periodic variation of pulse-width for animated tone.  
**Filter Sweep** – Ramp cutoff ($D415/$D416) and/or resonance ($D417).  
**Hard Restart** – see the envelope section.  
**Sync / Ring-Mod** – Enable SYNC or RING bits in CTRL to tie oscillators.  
**Digi Playback** – Rapid writes to the volume bits of $D418 play 4-bit samples. <!-- A:SID-080 -->
The internal DC levels of the 8580 are so small that playing volume samples on it needs software or hardware tricks; the technique is much quieter on an 8580 than on a 6581. <!-- A:SID-081 -->

---

## Reset Tips

Write $00 to $D400–$D418 on init so that no gate, waveform, filter routing or volume of a previous program stays set. <!-- A:SID-090 -->
Writing $00 does not reset the envelope counters, and it does not reset the oscillator phase: setting TEST resets an oscillator, and only the chip reset resets an envelope. <!-- A:SID-091 -->

---

## Alternative Exact Frequency Formulas

```
PAL:  x = f * (18 * 2^24) / 17734475
NTSC: x = f * (14 * 2^24) / 14318182
```

Equivalent to `FREQ = f * 2^24 / φ2`; the result is the 16-bit register value. The clocks are 17734475 / 18 = 985 248.6 Hz and 14318182 / 14 = 1 022 727.3 Hz. <!-- A:SID-034 -->

---

## Frequency Table (C-Major, A4 = 440 Hz)

| Note | Freq (Hz) | FREQ PAL (hex) | FREQ NTSC (hex) |
|------|------------|----------------|-----------------|
| C4 (Do) | 261.63 | 0x1167 (4455) | 0x10C4 (4292) | <!-- A:SID-035 -->
| D4 (Re) | 293.66 | 0x1389 (5001) | 0x12D1 (4817) | <!-- A:SID-035 -->
| E4 (Mi) | 329.63 | 0x15ED (5613) | 0x151F (5407) | <!-- A:SID-035 -->
| F4 (Fa) | 349.23 | 0x173B (5947) | 0x1661 (5729) | <!-- A:SID-035 -->
| G4 (Sol)| 392.00 | 0x1A13 (6675) | 0x191E (6430) | <!-- A:SID-035 -->
| A4 (La) | 440.00 | 0x1D45 (7493) | 0x1C32 (7218) | <!-- A:SID-035 -->
| B4 (Ti) | 493.88 | 0x20DA (8410) | 0x1FA6 (8102) | <!-- A:SID-035 -->
| C5 (Do) | 523.25 | 0x22CE (8910) | 0x2188 (8584) | <!-- A:SID-035 -->

The register values are computed from the exact equal-tempered frequency; the Hz column is rounded. Recomputing from a printed Hz can differ by 1 (G4: 391.995 Hz gives 6430 on NTSC, 392.00 gives 6431). <!-- A:SID-035 -->

*Multiply FREQ by 2ⁿ to move up n octaves (the register holds at most 65535).* <!-- A:SID-036 -->

---

## Primary References (for RAG)

- Oxyron SID Register Reference — bit map, frequency formulas, play sequence.  
- Commodore 64 Programmer’s Reference (sound chapter, PDF).  
- Mapping the Commodore 64 (COMPUTE!, 1984), SID registers $D400–$D41C.  
- C64-Wiki — SID overview and filter behavior.  
- Codebase64 — SID programming patterns (arpeggio, vibrato, PWM, players).  
- $D418 Digi Playback articles — technique and bias requirements.

---

## Typical Usage Snippet (ASM)

```asm
; Initialize SID
lda #$0f        ; volume = 15
sta $d418

; Play note (Voice 1 example)
lda freq_lo
sta $d400
lda freq_hi
sta $d401
lda #$00
sta $d402
lda #$08
sta $d403
lda #$11
sta $d405
lda #$f3
sta $d406
lda #%01000001  ; pulse + gate
sta $d404

; ... release ...
and #%11111110
sta $d404
```

The example uses pulse width $0800, AD = $11 (attack 8 ms, decay 24 ms) and SR = $F3 (sustain 15, release 72 ms). <!-- A:SID-095 -->
