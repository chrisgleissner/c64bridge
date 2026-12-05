# SID Programming Best Practices - Major Scale from BASIC

## Overview

This document captures the successful approach for creating pleasant, musical SID sounds on the Commodore 64, discovered through a development session on an Ultimate device (model, firmware and exact date not recorded; results not re-measured).

## Sample Programs

### Play a major scale starting near A4 with BASIC (high byte only)

```basic
10 POKE 54296,15:REM VOLUME
20 POKE 54277,17:POKE 54278,240:REM FAST ATTACK, SHORT RELEASE
30 REM MAJOR SCALE (STARTING NEAR A4) WITH TRIANGLE WAVE
40 POKE 54273,30:POKE 54274,0:POKE 54276,17:FOR I=1 TO 3000:NEXT I:POKE 54276,16:FOR I=1 TO 500:NEXT I
50 POKE 54273,34:POKE 54274,0:POKE 54276,17:FOR I=1 TO 3000:NEXT I:POKE 54276,16:FOR I=1 TO 500:NEXT I
60 POKE 54273,38:POKE 54274,0:POKE 54276,17:FOR I=1 TO 3000:NEXT I:POKE 54276,16:FOR I=1 TO 500:NEXT I
70 POKE 54273,40:POKE 54274,0:POKE 54276,17:FOR I=1 TO 3000:NEXT I:POKE 54276,16:FOR I=1 TO 500:NEXT I
80 POKE 54273,45:POKE 54274,0:POKE 54276,17:FOR I=1 TO 3000:NEXT I:POKE 54276,16:FOR I=1 TO 500:NEXT I
90 POKE 54273,51:POKE 54274,0:POKE 54276,17:FOR I=1 TO 3000:NEXT I:POKE 54276,16:FOR I=1 TO 500:NEXT I
100 POKE 54273,57:POKE 54274,0:POKE 54276,17:FOR I=1 TO 3000:NEXT I:POKE 54276,16:FOR I=1 TO 500:NEXT I
110 POKE 54273,60:POKE 54274,0:POKE 54276,17:FOR I=1 TO 3000:NEXT I:POKE 54276,16
120 POKE 54276,0:PRINT "SMOOTH SCALE DONE"
```

## Key Success Factors

### 1. Frequency Register Bytes

- **Register layout**: 54272 ($D400) is the frequency LOW byte and 54273 ($D401) the frequency HIGH byte. 54274 ($D402) is the pulse width LOW byte and has no effect on a triangle wave. <!-- A:SID-100 -->
- **What the program does**: it writes 30-60 to the frequency HIGH byte and leaves the low byte alone. With the low byte at 0 that is register value 7680-15360, which is about 451-902 Hz on PAL (468-936 Hz NTSC). These are not low frequencies. <!-- A:SID-101 -->
- **Which notes**: the eight values form a major scale whose first note is about 451 Hz on PAL, which is 42 cents above A4 (440 Hz) and not a C major scale. With only the high byte the steps are coarse: the intervals are within about 0.2 semitone of 2, 2, 1, 2, 2, 2, 1. <!-- A:SID-102 -->
- **Pitch from a table**: the standard frequency table gives correct pitches (C4 = $1167 on PAL); see `sid-spec.md`. The scale above is not tuned to it. <!-- A:SID-103 -->

### 2. Triangle Wave Instead of Pulse

- **Register 54276**: Use value `17` (triangle wave + GATE) instead of `65` (pulse wave + GATE) or `33` (sawtooth wave + GATE) <!-- A:SID-104 -->
- **Benefit**: Triangle waves are much smoother and more musical than pulse waves
- **Off State**: Use `16` (triangle wave, no GATE) to start the release phase. <!-- A:SID-105 -->

### 3. Proper ADSR Envelope

- **Attack/Decay (54277)**: `17` = $11 = attack 1 (8 ms), decay 1 (24 ms) <!-- A:SID-106 -->
- **Sustain/Release (54278)**: `240` = $F0 = sustain 15 (the peak level), release 0 (the shortest release, 6 ms) <!-- A:SID-107 -->
- **Effect**: Creates natural-sounding note onset and sustain

### 4. Timing is Everything

- **Note Duration**: a `FOR I=1 TO 3000:NEXT I` loop (3000 BASIC loop iterations, not CPU cycles).
  - Measured on Ultimate 64 Elite, firmware reported as 3.15a, 2026-11-20, at 1 MHz (video standard not recorded, PAL assumed; an NTSC machine runs about 3 percent faster with the screen on: the clock ratio 1022727/985248 is 3.8 percent, badlines cost 5.5 percent of a PAL frame and 6.3 percent of an NTSC frame, which leaves 2.9 percent; screen state of the measurement not recorded): one iteration takes 1.36 to 1.37 ms, and the loop time grows about linearly with the count; a line through the 3000 and 500 iteration points of the next item predicts about 21 jiffies for 250 iterations, 1 to 2 jiffies less than measured (loop startup). <!-- A:SID-109 -->
  - Measured on the same device: 245 to 247 jiffies for 3000 iterations, 41 to 42 for 500, 22 to 23 for 250 (T1/T2 = 6.0, T1/T3 = 11.2). <!-- A:SID-110 -->
  - Measured on the same device: `NEXT` without the variable name takes 22 % less time than `NEXT I` (191 to 192 jiffies for 3000 iterations, 1.07 ms per iteration). <!-- A:SID-111 -->
- **Pause Duration**: a 500-iteration loop between notes for clear separation
- **GATE Control**: Keep GATE on during entire note, then turn off cleanly

### 5. Musical Expression and Phrasing

- **Varied Note Lengths**: Don't make all notes the same duration - create rhythm and emphasis
- **Phrase Breathing**: Use longer pauses between musical phrases (150-200 loop iterations)
- **Dynamic Emphasis**: Emphasize important notes (phrase beginnings/endings) with longer durations
- **Narrative Flow**: Each phrase should have its own character and emotional arc
- **Quick Passages**: Use shorter notes (140-180 loop iterations) for rapid, flowing sections
- **Sustained Endings**: Use longer notes (400-600 loop iterations) for phrase climaxes and endings

## Technical Analysis

### Frequency Values Used <!-- A:SID-112 -->

```text
Degree | High Byte (54273) | Hz PAL (low byte 0) | Hz NTSC (low byte 0)
-------|-------------------|---------------------|---------------------
1      | 30                | 451                 | 468
2      | 34                | 511                 | 531
3      | 38                | 571                 | 593
4      | 40                | 601                 | 624
5      | 45                | 677                 | 702
6      | 51                | 767                 | 796
7      | 57                | 857                 | 890
8      | 60                | 902                 | 936
```

### Register Settings

```text
54296 (Volume): 15 (maximum)
54277 (AD): 17 = $11 (attack=1, decay=1)
54278 (SR): 240 = $F0 (sustain=15, release=0)
54273 (Freq Hi): Variable per note
54274 (Pulse Width Lo): 0 (always; no effect on a triangle wave)
54276 (Control): 17 (triangle+gate) / 16 (triangle only)
```

## Common Pitfalls to Avoid

### 1. Using Documentation Frequencies Directly

- The standard frequency table gives the correct pitch (C4 = 261.63 Hz = $1167 on PAL, $10C4 on NTSC) <!-- A:SID-113 -->
- Write both bytes: low byte to 54272 ($D400), high byte to 54273 ($D401) <!-- A:SID-114 -->

### 2. Pulse Wave Without Proper Setup

- Pulse waves need a pulse width: at pulse width 0 and at 4095 the output is almost constant, so the voice is nearly silent. <!-- A:SID-115 -->
- Triangle waves are much more forgiving and musical

### 3. Inadequate ADSR Settings

- Without proper envelope, notes sound like short clicks
- Fast attack + high sustain = musical notes

### 4. Poor GATE Timing

- GATE must stay on during the entire note duration
- Turning GATE off too early creates click-like sounds

## Pitched Ring Modulation (bells)

A pitched ring-modulated note needs a modulating (source) oscillator that is harmonic with the played note, usually one octave above. An octave source keeps the carrier's harmonics aligned. An off-key source can create a strong difference tone that overpowers the intended pitch: with a source a major seventh (11 semitones) above, a B4 carrier and an A#5 source produce an A4 sideband. <!-- A:SWV-017 -->
The source is the preceding voice on the same chip (voice 3 for voice 1), so plan what that voice plays and judge pitch and harmony on the rendered sound and its spectrum. If no voice is free to hold a harmonic source, use a pitched instrument without ring modulation, such as a triangle bell with an octave attack. Keep inharmonic ring settings for deliberately metallic sounds. In SIDWave scores, set the source pitch with `source_note: "+12"` (c64://sound/sidwave/spec, "Sync and ring source").

## Testing Methodology

This solution was developed through:

1. **Real Hardware Testing**: Development session on an Ultimate device (model, firmware and exact date not recorded)
2. **Iterative Refinement**: Multiple attempts with frequency adjustments
3. **Audio Feedback**: Human verification of pleasant vs. harsh sounds
4. **Systematic Debugging**: Isolated individual notes before building full scale

## MCP Server Integration

### Upload Command

Upload and run the BASIC program with the MCP tool `c64_program`: `{ "op": "upload_run_basic", "program": "... BASIC program ..." }`. <!-- A:SID-116 -->
The server speaks MCP over stdio by default; its optional HTTP transport (`--http`) serves MCP at `/mcp` only. <!-- A:SID-117 -->

### Audio Analysis

The working scale can be checked with `c64_sound`: `{ "op": "analyze", "request": "verify the scale sounds correct" }`. <!-- A:SID-118 -->

## Musical Expression Example: "Alle meine Entchen"

The following example demonstrates how to create a musically expressive children's song using varied timing and proper phrasing. This serves as a template for writing engaging melodies.

### Key Musical Programming Principles

1. **Opening Emphasis**: First note gets longer duration (250 loop iterations) to establish the song
2. **Flowing Middle**: Quick notes (180 loop iterations) for melodic flow
3. **Phrase Endings**: Extended notes (400-600 loop iterations) at the end of each phrase
4. **Breathing Space**: Longer pauses (150-200 loop iterations) between phrases
5. **Character Variation**: Each verse has its own timing character:
   - "Swimming" = light, quick notes (160 loop iterations)
   - "Diving" = very short, rapid notes (140 loop iterations)
   - "Triumphant ending" = building emphasis

### Example Implementation

```basic
REM ALLE MEINE ENTCHEN - MUSICAL PHRASING
POKE 54296,15:POKE 54277,17:POKE 54278,240

REM OPENING PHRASE - emphasis on first note
POKE 54273,30:POKE 54274,0:POKE 54276,17:FOR I=1 TO 250:NEXT I:POKE 54276,16:FOR I=1 TO 40:NEXT I
POKE 54273,34:POKE 54274,0:POKE 54276,17:FOR I=1 TO 180:NEXT I:POKE 54276,16:FOR I=1 TO 40:NEXT I
REM ... continued with varied timing for musical expression
```

**Complete example**: See `data/basic/examples/audio/alle-meine-entchen-expressive.bas`

### Timing Patterns for Different Musical Effects

Values are FOR-loop iteration counts. One iteration of `FOR I=1 TO n:NEXT I` takes 1.36 to 1.37 ms at 1 MHz (measured on one Ultimate 64 Elite, firmware reported as 3.15a, 2026-11-20, PAL assumed; about 3 percent faster on NTSC with the screen on). Treat it as a planning figure. <!-- A:SID-109 -->

- **Emphasis/Importance**: 250-400+ iterations
- **Normal melody notes**: 180-200 iterations  
- **Quick/flowing passages**: 140-160 iterations
- **Short pauses**: 25-40 iterations
- **Phrase breathing**: 120-200 iterations
- **Dramatic pauses**: 150-250 iterations

## Conclusion

The key insight is that **musical programming requires human feedback** in addition to correct register values. The frequency table in `sid-spec.md` gives correct pitches; the scale above uses only the high frequency byte. This approach prioritizes:

1. **Listenability** over technical accuracy
2. **Smooth waveforms** (triangle) over complex ones (pulse)
3. **Proper envelopes** for musical note shaping
4. **Musical expression** through varied timing and phrasing
5. **Real hardware testing** to validate results

**For Children's Songs and Simple Melodies**: Use the expressive timing patterns demonstrated in "Alle meine Entchen" to create engaging, musical compositions that tell a story rather than just playing notes mechanically.

This methodology can be applied to create more complex musical compositions while maintaining the warm, pleasant character achieved in this scale progression.

---

*Document created: date not recorded*  
*Based on a development session on an Ultimate device with the MCP server; model, firmware and date not recorded, not re-measured.*
