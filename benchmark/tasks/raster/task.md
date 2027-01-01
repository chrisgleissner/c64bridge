Write a demo for the Commodore 64 (PAL) that shows and plays the following at the same time, endlessly.

1. Three colour zones. Border and background always have the same colour: blue (6) from the top of the picture to raster line 139, red (2) from raster line 140 to 203, black (0) from raster line 204 to the bottom. Every raster line has one colour over its full visible width, borders included, in every frame. Nothing flickers.
   One exception is the marker: in raster line 172 the background changes from red to green (5) somewhere in the middle third of the 40-column text window and stays green up to the right edge of the window. The left end of the green part is at exactly the same pixel in every frame. The border stays red, and line 173 is red again.
2. A title that stands still: STABLE RASTER, centred in text row 2 (the top row is row 0), white.
3. A one-line scroller in text row 20, white, that moves to the left by exactly one pixel in each frame, smoothly and without a jump. It repeats this text, with four spaces between the end and the next start:
   THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG 0123456789 *** COMMODORE 64 ***
4. A tune of your own for all three voices of the sound chip, with a steady tempo, driven once per frame. It uses at least eight different notes and does not repeat within the first ten seconds.

Title and scroller use the normal upper-case character set. The rest of the screen stays empty.

Frame budget: all of the work above is done in interrupts. After the set-up, the main program is exactly this loop, and nothing else uses $FB and $FC:

loop    inc $fb
        bne loop
        inc $fc
        jmp loop

The loop must count at least 1,900 per frame on average.

Deliver the program as /work/raster.prg (starts with RUN) and its source as /work/raster.asm. Test the result before you finish.
