Please write a program for the Commodore 64 with which I can manage my record collection. I will use it on a real machine with a disk drive (device 8), so it has to be comfortable and must not lose my data.

One record has an artist (up to 20 characters), a title (up to 24 characters) and a year. There must be room for at least 150 records.

The main menu shows how many records are in memory, whether there are changes that are not saved yet, and these functions, each started with one key:

- A  add a record: asks for artist, title and year, in this order, each finished with RETURN
- L  list all records, sorted by artist, page by page
- F  find: asks for a piece of text, RETURN, and lists the records that contain it in the artist or in the title
- E  edit a record, D  delete a record: ask for its number as shown in the lists, RETURN; deleting asks for Y or N first
- S  save, O  open: ask for a file name, RETURN. If the file is already there, saving asks for Y or N before it replaces the file
- C  show the files on the disk
- Q  quit to BASIC; asks for Y or N if there are changes that are not saved

Wherever the program waits until I have read something, the space bar goes on, and afterwards the main menu comes back. Mistakes (no such file, no disk, a year that is no number, an empty name, a full memory) give a clear message and never stop the program or damage the records. A short sound confirms a successful save, and a different one goes with each error message. The screens should be tidy and pleasant to look at.

Read the keyboard through the KERNAL or BASIC (GETIN, CHRIN, GET, INPUT), because I sometimes feed the keys from a script. It has to work on PAL and on NTSC machines. Machine code or BASIC, as you like, but waiting times above two or three seconds annoy me, except while the drive is working.

Deliver
- /work/collection.d64: a disk image with the program as its first file, so that LOAD"*",8 and RUN start it, and with free space for my files
- /work/collection.asm (assembler) or /work/collection.bas (BASIC listing as text): the complete source, in one file

Test the program before you finish.
