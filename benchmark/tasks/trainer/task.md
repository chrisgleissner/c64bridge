/work/cavern.prg is a game for the Commodore 64. There is no source. The player starts with three lives; a life is lost when a rock hits the man and when the air is used up. Joystick in port 2; the fire button starts the game.

Make a trainer version with unlimited lives:

- However often the man dies, and for whatever reason, the number of lives never goes down and the game never ends with GAME OVER.
- Everything else stays as it is. The man can still be hit and can still run out of air; he then dies as before and starts again at his start position. Score, air, controls, picture and sound do not change.

Deliver
- /work/trained.prg: the changed game, starts with RUN like the original
- /work/lives.txt: one line with the memory address, in the running game, of the variable that holds the number of lives, written as $XXXX

Test the trainer version before you finish.
