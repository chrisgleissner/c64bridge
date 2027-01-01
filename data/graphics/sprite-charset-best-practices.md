# Sprite and Charset Workflows Best Practices

This guide provides proven workflows and best practices for creating, managing, and deploying sprites and custom character sets on the Commodore 64.

## Sprite Workflow Overview

Sprites are hardware-accelerated movable graphics objects. Each sprite is 24×21 pixels with support for multicolour or hires modes. <!-- A:VIC-110 -->

### Basic Sprite Workflow

1. **Design**: Create 24×21 pixel bitmap (monochrome or multicolour)
2. **Encode**: Convert to 63-byte sprite data format
3. **Upload**: Place sprite data in memory ($0340-$03FF, sprite blocks 13-15, when tape is unused; $0400-$07FF is screen RAM) <!-- A:VIC-111 -->
4. **Configure**: Set sprite pointer, position, colour, and enable flags
5. **Verify**: Read the sprite registers (`c64_memory` `read`) or capture a frame (`c64_graphics` `capture_frame`); `read_screen` shows only the text screen, not sprites

### Sprite Memory Layout

Each sprite requires 63 bytes (24×21 pixels / 8 bits per byte); the pointer addresses 64-byte blocks, so the data starts on a 64-byte boundary: <!-- A:VIC-112 -->

- 21 rows of 3 bytes each
- Bit 1 = pixel on, Bit 0 = pixel off (hires mode) <!-- A:VIC-113 -->
- In multicolour mode, 2 bits per pixel define 4 colours (`00` transparent, `01` `$D025`, `10` sprite colour `$D027 + n`, `11` `$D026`) <!-- A:VIC-114 -->

### Sprite Pointer Configuration

Sprites are enabled and positioned with VIC-II registers: <!-- A:VIC-115 -->

- `$D015` - Sprite enable (bits 0-7 for sprites 0-7)
- `$D010` - Sprite X MSB for horizontal positioning beyond 255
- `$D000-$D00F` - X/Y coordinates for sprites 0-7
- `$07F8-$07FF` - Sprite data pointers (screen memory + $03F8; these addresses assume the default screen at $0400). The pointer value times 64 is the data address inside the current VIC bank. <!-- A:VIC-116 -->

### Safe Sprite Data Locations

Use these memory ranges to avoid conflicts:

- `$0340-$03FF` - Sprite blocks 13-15; `$033C-$03FB` is the cassette buffer, safe when not using tape (192 bytes) <!-- A:VIC-117 -->
- `$C000-$CFFF` - 4KB free RAM, not under any ROM (no bank switching needed); the VIC sees it only in bank 3 <!-- A:VIC-118 -->
- `$2000-$3FFF` - Screen/bitmap alternatives (8KB when not displaying there); the VIC sees it in bank 0 <!-- A:VIC-119 -->

### Sprite Colour Selection

- Individual sprite colour: `$D027-$D02E` (one per sprite) <!-- A:VIC-120 -->
- Multicolour shared colours: `$D025` (sprite multicolour 0, bit pair `01`), `$D026` (sprite multicolour 1, bit pair `11`) <!-- A:VIC-121 -->
- Background colour: `$D021` <!-- A:VIC-122 -->

Choose high-contrast colours for visibility:

- White (1) on black (0) background
- Yellow (7) or cyan (3) for highlights
- Avoid grey on grey or similar-hue combinations

## Character Set (Charset) Workflow Overview

Custom charsets allow you to redefine the 256 character glyphs displayed on screen. <!-- A:VIC-123 -->

### Basic Charset Workflow

1. **Design**: Create 8×8 pixel bitmaps for each character
2. **Encode**: Convert to 8-byte character definitions
3. **Upload**: Place charset in a 2KB memory block ($2000, $2800, $3000, or $3800 in bank 0; $1000 and $1800 show the character ROM to the VIC)
4. **Configure**: Point VIC-II to custom charset via `$D018`
5. **Test**: POKE characters to screen and verify appearance

### Character Definition Format

Each character uses 8 bytes (8 rows × 8 pixels): <!-- A:VIC-124 -->

```text
Byte 0: Row 0 bitmap (MSB = leftmost pixel)
Byte 1: Row 1 bitmap
...
Byte 7: Row 7 bitmap
```

Example: 'A' character (the glyph of screen code 1 in the character ROM, set 1) <!-- A:VIC-125 -->

```text
00011000  ($18) - Row 0
00111100  ($3C) - Row 1
01100110  ($66) - Row 2
01111110  ($7E) - Row 3
01100110  ($66) - Row 4
01100110  ($66) - Row 5
01100110  ($66) - Row 6
00000000  ($00) - Row 7
```

### Charset Memory Alignment

Custom charsets must be aligned to 2KB boundaries: <!-- A:VIC-126 -->

- `$2000` (8192) - VIC bank 0, offset $2000
- `$2800` (10240) - VIC bank 0, offset $2800
- `$3000` (12288) - VIC bank 0, offset $3000
- `$3800` (14336) - VIC bank 0, offset $3800

In bank 0 the offset equals the address.

### Switching Charsets

Configure VIC-II register `$D018`:

- Bits 1-3 control charset pointer <!-- A:VIC-127 -->
- Formula: (charset offset in the VIC bank / 2048) * 2 <!-- A:VIC-128 -->
- Example: For charset at $2000, `POKE 53272,(PEEK(53272)AND240)OR8` (BASIC V2 has no `<<` operator) <!-- A:VIC-129 -->

### Partial Charset Updates

You don't need to redefine all 256 characters:

- Only redefine characters you actually use
- Leave standard characters (A-Z, 0-9) unchanged for debugging
- Focus on the characters you need for custom effects, for example the block graphics

## Advanced Techniques

### Sprite Multiplexing

**Technical implementation**: A sprite whose Y register is Y is displayed in raster lines Y+1 to Y+21. Once the VIC-II has drawn it, the same physical sprite can be repositioned and drawn again lower on the screen, which maps one hardware sprite to several logical sprites. <!-- A:VIC-130 -->

**Mechanism**:

- VIC-II reads the sprite data during raster lines Y to Y+20 (21 lines), one display line ahead <!-- A:VIC-131 -->
- The sprite is drawn up to line Y+21; the X position and colour used in that line are the ones set at that time, so change them after line Y+21 <!-- A:VIC-132 -->
- The next instance needs its Y register (and, if it differs, the pointer, X position and colour) set before the Y comparison of the line before its first line (cycles 55-56 on the 6569) <!-- A:VIC-133 -->
- A raster IRQ in line Y+22 or later can run the repositioning code; code that runs in line Y+21 changes the X position and colour of that last drawn line <!-- A:VIC-134 -->
- The number of multiplexed sprites depends on the free raster time; a typical figure is not verified <!-- A:VIC-135 -->

**Requirements**:

- Precise raster interrupt timing (see c64://graphics/vic/spec)
- Register writes that fit into the cycles left after bad lines and sprite DMA (63 cycles per line on the 6569)
- Pre-calculated Y-coordinate tables for performance

### Multicolour vs Hires Sprites

**Hires (default)**:

- 24×21 pixels, one colour per sprite <!-- A:VIC-136 -->
- Better detail and sharpness
- Ideal for detailed characters or objects

**Multicolour**:

- 12×21 effective resolution (2 bits per pixel) <!-- A:VIC-137 -->
- 4 colours by bit pair: `00` transparent, `01` `$D025` (multicolour 0), `10` the sprite's own colour `$D027 + n`, `11` `$D026` (multicolour 1) <!-- A:VIC-138 -->
- Better for colourful, less detailed objects
- Enable via the sprite's bit in `$D01C` <!-- A:VIC-139 -->

### Character Animation

Animate by rapidly switching between character definitions:

- Pre-load multiple frames into charset memory
- Switch displayed character code or charset pointer
- Use raster interrupts for smooth timing

### Mixed Charset/Bitmap Modes

Combine text and graphics:

- Use charset for UI elements and text
- Use sprites for player characters and bullets
- Use bitmap mode for detailed backgrounds

## Performance Considerations

### Sprite Priorities

- Sprites 0-7 have priority order (0 = front, 7 = back) <!-- A:VIC-140 -->
- Sprite-to-background priority controlled by `$D01B` <!-- A:VIC-141 -->
- Sprite-to-sprite collisions detected via `$D01E` <!-- A:VIC-142 -->
- Sprite-to-background collisions via `$D01F` <!-- A:VIC-143 -->

### Memory Bandwidth and VIC-II Cycles

**VIC-II "bad lines"** (every 8th raster line of the display window, lines $30-$F7):

- The VIC-II reads the 40 video matrix and colour entries (c-accesses) in phase 2; the character or bitmap bytes (g-accesses) are read in phase 1 and cost the CPU nothing <!-- A:VIC-144 -->
- The CPU is stopped for 40-43 cycles (40 c-accesses plus up to three cycles in which BA is low and only writes proceed) <!-- A:VIC-145 -->
- A bad line occurs when the lower 3 bits of the raster counter equal YSCROLL (the lower 3 bits of $D011), within lines $30-$F7, with DEN set in line $30 <!-- A:VIC-146 -->

**Sprite DMA cycles**:

- Each sprite with DMA on costs 2 cycles per raster line for data fetch <!-- A:VIC-147 -->
- The sprite X coordinate has no effect on DMA; the fetch cycles are fixed per sprite <!-- A:VIC-148 -->
- 8 sprites active: CPU loses 16 DMA cycles per line, plus up to 3 cycles while BA is low before the first fetch (writes only) <!-- A:VIC-149 -->

**Border timing and precision**:

- Upper/lower border: set RSEL ($D011 bit 3=1) earlier in the frame, clear RSEL while the raster is in lines 248-250, then set RSEL again after line 251 <!-- A:VIC-150 -->
- Side borders: $D016 bit 3 (CSEL) controls them; the right border comparison happens in cycle 56 for CSEL=0 and cycle 57 for CSEL=1 (6569); CSEL must be 1 in cycle 56 and 0 in cycle 57 to keep the border open <!-- A:VIC-151 -->
- **NOP instruction** ($EA): Used for cycle-exact timing delays in border opening routines

**CPU availability**:

- Normal line: 63 cycles per line on the 6569 (64 on the 6567R56A, 65 on the 6567R8) <!-- A:VIC-152 -->
- Bad line + 8 sprites (6569): at most 7 cycles (63 - 40 - 16), 6 of them during the BA lead, usable for writes only <!-- A:VIC-153 -->
- Critical code: Use raster lines outside $30-$F7 range or disable screen ($D011 bit 4=0) <!-- A:VIC-154 -->

### Charset Performance

Custom charsets have minimal performance impact:

- One-time memory copy during setup
- No runtime overhead compared to ROM charset
- Screen updates (POKE to screen memory) are the bottleneck

## Common Pitfalls and Solutions

### Sprite Not Appearing

1. Check sprite enable bit in `$D015`
2. Verify sprite pointer at `$07F8-$07FF`
3. Confirm sprite data is in correct memory location
4. Check X/Y coordinates are inside the visible window: with 40 columns and 25 rows the top-left pixel of the sprite is in the window for X register values 24-343 (X MSB in $D010) and Y register values 50-249, because the first sprite line appears in raster line Y+1 <!-- A:VIC-155 -->
5. Verify sprite colour is different from background

### Charset Not Displaying

1. Confirm charset is at 2KB boundary
2. Check VIC-II bank selection (default is bank 0)
3. Verify `$D018` charset pointer bits
4. Ensure characters are POKEd to screen memory
5. Check that BASIC/KERNAL ROMs aren't blocking access

### Sprite Flicker

1. Reduce number of active sprites
2. Use sprite multiplexing carefully
3. Synchronize updates with raster beam
4. Consider double-buffering techniques

### Colour Clashing

1. Use PETSCII style guide for colour selection
2. Test on both PAL and NTSC if possible
3. Maintain sufficient contrast (see c64://graphics/petscii/style-guide)
4. Avoid adjacent similar-hue colours

## Tool Integration

### Using render_sprite

```javascript
await callTool("c64_graphics", {
  op: "render_sprite",
  sprite: "base64-encoded-63-bytes",
  x: 160,           // X register value (the display window starts at 24)
  y: 100,           // Y register value (the first line appears in raster line 101)
  color: 1,         // White
  multicolour: false
})
```

The tool (this is C64 Bridge behaviour; the tool belongs to the TOOL domain):

- Accepts exactly 63 sprite bytes (base64, hex or array) and pads them to a 64-byte block <!-- A:TOOL-891 -->
- Reads `$DD00`, `$D010-$D01C` and `$D018` to find the active screen and VIC bank, writes the block into RAM (default: bank base + $2000 + 64 × index, falling back to $3000 and then $0800 when that overlaps screen, charset or bitmap, and failing with "No free sprite block" when all three overlap; the `dataAddress` argument overrides it) and writes the pointer at screen + $03F8 + index <!-- A:TOOL-892 -->
- Sets X, Y, the X MSB in `$D010`, the enable bit in `$D015`, the multicolour bit in `$D01C` and the colour in `$D027 + index` <!-- A:TOOL-893 -->
- Returns structured metadata (addresses, register values) for follow-up operations <!-- A:TOOL-894 -->

### Memory Safety


When working with sprites and charsets:

1. Use memory ranges documented in c64://memory/map
2. Avoid BASIC program area ($0801-$9FFF) unless controlling it. The $2000-$3FFF blocks recommended in this guide lie inside that area: the program text starts at $0801 and the variables follow it, so a program with its variables that grows to $2000 (about 6 KB) overwrites sprite and charset data there. Keep the program small, or lower the top of BASIC memory (MEMSIZ, $37/$38) below the data and run CLR <!-- A:VIC-160 -->
3. Preserve zero page ($0000-$00FF) and stack ($0100-$01FF)
4. Use `c64_memory` with `op: "read"` and `op: "write"` for safe access

## Example Workflows

### Simple Sprite Display

1. Prepare 24×21 sprite bitmap
2. Call `c64_graphics` with `op: "render_sprite"` and sprite data
3. Tool writes sprite data and patches VIC-II state automatically
4. Use `c64_graphics` with `op: "capture_frame"` to verify appearance
5. Optionally call `c64_memory` with `op: "write"` to adjust position/colour

### Custom Charset Installation

1. Design character set (full or partial)
2. Encode to 8-byte-per-char format
3. Use `c64_memory` with `op: "write"` to copy the charset to $2000
4. POKE 53272 ($D018) to point VIC-II at the new charset (BASIC V2 reads no hex in POKE)
5. Use `c64_program` with `op: "upload_run_basic"` to test character display
6. Verify the characters with `c64_memory` and `op: "read_screen"` (it shows which characters are on screen, not their shapes) and the shapes with `c64_graphics` and `op: "capture_frame"`

### Animated Sprite Sequence

1. Describe the animation in one call of `c64_graphics` with `op: "convert_sprites"`: poses as `pixels` with an `anim` line, a movement as an `svg` with `<animate>` elements, or a picture of an image generator. `c64://skills/graphics-demo#drawings` says which to take and how to write it
2. Look at the preview in the answer and repeat the call until it is right
3. With `outputDir` and `name` the call writes the sprite data and an include file with a step routine; `.include` it and call the routine once per video frame
4. Check the running animation with `c64_graphics` and `op: "capture_sequence"`, then `op: "analyze_motion"`

## Best Practices Summary

1. **Plan Memory Layout**: Map out sprite and charset locations before coding
2. **Test Incrementally**: Display one sprite/char before adding more
3. **Use Tools**: Leverage `c64_graphics` with `op: "render_sprite"` and `c64_memory` operations
4. **Document State**: Note which sprites/chars are active
5. **Handle Errors**: Check return values and screen output
6. **Optimize Last**: Get it working, then optimize if needed
7. **Verify Hardware**: Test on real C64 or accurate emulator
8. **Read Resources**: Consult c64://graphics/vic/spec for register details

## Related Resources

- `c64://graphics/vic/spec` - Complete VIC-II register reference
- `c64://graphics/character-set` - Character code mappings
- `c64://graphics/petscii/style-guide` - Colour and style guidelines
- `c64://memory/map` - Memory layout and safe ranges
- `c64://guide/bootstrap` - Safety and workflow rules
