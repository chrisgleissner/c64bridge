// Figures with a whole body, drawn for this project: people, monsters and animals of the same build, so that they stand
// together in one game and all can walk. build.mjs packs them as the set "o", beside the files of own/.
//
// The places are pixels of a multicolor sprite inside its black line: 10 columns and 19 rows. A figure has black and two
// colours, because a sprite has one shared colour beside black and one of its own.

const BLACK = "#222222", SKIN = "#ee9988", WHITE = "#ffffff", STEEL = "#b2b2b2", GOLD = "#ffdd44", RED = "#cc2222", BLUE = "#3344cc", GREEN = "#44aa44", BROWN = "#8e5029", DARK = "#553311", GREY = "#4a4a4a", PURPLE = "#8e3c97", ORANGE = "#dd7722";

const at = (x, y) => `${+(x * 4).toFixed(2)} ${+(y * 2).toFixed(2)}`;
const poly = (fill, ...p) => `<path fill="${fill}" d="M${Array.from({ length: p.length / 2 }, (_, i) => at(p[i * 2], p[i * 2 + 1])).join("L")}Z"/>`;
const box = (fill, x, y, w, h) => poly(fill, x, y, x + w, y, x + w, y + h, x, y + h);
/** A box with corners cut by one pixel. */
const round = (fill, x, y, w, h, cx = 1, cy = 1) => poly(fill, x + cx, y, x + w - cx, y, x + w, y + cy, x + w, y + h - cy, x + w - cx, y + h, x + cx, y + h, x, y + h - cy, x, y + cy);

// People ---------------------------------------------------------------------------------------------------------------

/** Seen half from the side, looking to the right. `legs: false` is a robe to the ground. */
function person({ skin = SKIN, top, arms = top, hands = skin, bottom = top, shoes, legs = true, belt = BLACK, back = "", head = "", front = "", eyes = BLACK }) {
  return [
    back,
    legs
      ? box(bottom, 2, 13, 6, 2) + box(bottom, 2, 14, 2, 5) + box(bottom, 6, 14, 2, 5) + (shoes ? box(shoes, 2, 17, 2, 2) + box(shoes, 6, 17, 2, 2) : "")
      : poly(bottom, 2, 12, 8, 12, 8, 15, 9, 16, 9, 19, 1, 19, 1, 16, 2, 15),
    box(top, 2, 9, 6, 5),
    box(arms, 1, 9, 8, 1), box(arms, 0, 10, 1, 3), box(arms, 9, 10, 1, 3),
    box(hands, 0, 13, 1, 2), box(hands, 9, 13, 1, 2),
    belt ? box(belt, 2, 13, 6, 1) : "",
    round(skin, 2, 1, 6, 8),
    eyes ? box(eyes, 4, 4, 1, 2) + box(eyes, 6, 4, 1, 2) : "",
    head, front,
  ].join("");
}
const hair = (color, long = 0) => box(color, 2, 0, 6, 2.6) + box(color, 2, 2, 1, 3 + long);
const sword = (color, grip) => box(color, 9, 2, 1, 8) + box(grip, 9, 11, 1, 2);

const people = {
  man: person({ top: BLUE, head: hair(BLACK) }),
  woman: person({ top: RED, legs: true, bottom: SKIN, belt: null, head: hair(BLACK, 5) + box(BLACK, 7, 2, 1, 1), front: poly(RED, 2, 12, 8, 12, 9.5, 16, 0.5, 16) }),
  king: person({ top: GOLD, legs: false, head: poly(GOLD, 2, 0, 3, 1.5, 4, 0, 6, 0, 7, 1.5, 8, 0, 8, 3, 2, 3), front: box(BLACK, 3, 7, 4, 1) + box(BLACK, 4.5, 14, 1, 5) }),
  princess: person({ top: "#ff8899", legs: false, head: poly(GOLD, 2, 0, 3, 1, 4, 0, 6, 0, 7, 1, 8, 0, 8, 3, 2, 3) + box(GOLD, 1, 2, 1.5, 8) + box(GOLD, 7.6, 2, 1.4, 8) }),
  wizard: person({ top: BLUE, legs: false, head: poly(BLUE, 4, 0, 6, 0, 8, 3.5, 9.5, 3.5, 9.5, 4.6, 0.5, 4.6, 0.5, 3.5, 2, 3.5) + box(BLACK, 4, 5, 1, 1.4) + box(BLACK, 6, 5, 1, 1.4), eyes: null, front: poly(WHITE, 2, 7, 8, 7, 8, 10, 6, 14, 4, 14, 2, 10) }),
  ninja: person({ top: GREY, skin: GREY, eyes: null, head: box(SKIN, 3, 3, 5, 2.2) + box(BLACK, 4, 3.4, 1, 1.6) + box(BLACK, 6, 3.4, 1, 1.6), front: poly(SKIN, 0, 1, 2, 2, 2, 3, 0, 3) }),
  pirate: person({ top: RED, bottom: RED, head: box(RED, 2, 0, 6, 3) + box(RED, 0.5, 2, 2, 2) + box(BLACK, 3, 3, 5, 1) + box(BLACK, 6, 4, 2, 2), eyes: BLACK, front: box(BLACK, 2, 10, 6, 1) + box(BLACK, 2, 12, 6, 1) }),
  burglar: person({ top: WHITE, bottom: WHITE, head: box(WHITE, 2, 0, 6, 2.6) + box(BLACK, 2, 4, 6, 2) + box(WHITE, 4, 4, 1, 2) + box(WHITE, 6, 4, 1, 2), eyes: null, front: box(BLACK, 0, 10, 10, 1) + box(BLACK, 0, 12, 10, 1) }),
  spy: person({ top: BROWN, legs: true, head: box(BROWN, 3, 0, 4, 2) + box(BROWN, 1, 2, 8, 1.4) + box(BLACK, 3, 4, 5, 2), eyes: null, front: box(BLACK, 4.6, 9, 1, 4) }),
  monk: person({ top: DARK, legs: false, belt: SKIN, head: box(DARK, 2, 2, 1, 4) + box(DARK, 7.5, 2, 0.5, 2), front: box(SKIN, 6, 14, 1, 3) }),
  viking: person({ top: ORANGE, bottom: ORANGE, head: box(STEEL, 2, 0.5, 6, 2.8) + poly(STEEL, 0, 0, 1, 0, 1, 2, 2, 2, 2, 3.4, 0, 3.4) + poly(STEEL, 10, 0, 9, 0, 9, 2, 8, 2, 8, 3.4, 10, 3.4), front: poly(ORANGE, 2, 6, 8, 6, 8, 9, 6, 11.6, 4, 11.6, 2, 9) }),
  warrior: person({ top: STEEL, bottom: STEEL, head: box(STEEL, 2, 1, 6, 2.6) + box(STEEL, 2, 3, 1, 5) + box(SKIN, 3, 0, 4, 1), front: box(BLACK, 3, 11, 4, 1) + sword(STEEL, SKIN), hands: SKIN }),
  knight: person({ top: STEEL, bottom: STEEL, skin: STEEL, eyes: null, head: box(BLACK, 3, 4, 5, 1.2) + box(BLACK, 5, 5, 1, 3) + box(RED, 3, 0, 3, 1.2), front: round(RED, 0, 9, 4, 7) + box(STEEL, 1.5, 10.5, 1, 4) }),
  cowboy: person({ top: BROWN, head: box(BROWN, 3, 0, 4, 2) + poly(BROWN, 0, 1.6, 1, 2, 9, 2, 10, 1.6, 10, 3, 9, 3.5, 1, 3.5, 0, 3), front: box(BLACK, 4, 9, 2, 1.2) }),
  witch: person({ top: PURPLE, legs: false, skin: GREEN, head: poly(PURPLE, 5, 0, 6.4, 0, 7.5, 3, 9.5, 3, 9.5, 4.2, 0.5, 4.2, 0.5, 3, 3, 3) + box(BLACK, 4, 5, 1, 1.4) + box(BLACK, 6, 5, 1, 1.4) + box(GREEN, 8, 6, 1, 1), eyes: null }),
  vampire: person({ top: BLACK, arms: RED, bottom: RED, belt: null, skin: WHITE, back: poly(RED, 1, 7, 9, 7, 10, 16, 0, 16), head: poly(BLACK, 2, 0, 8, 0, 8, 2, 6, 2, 5.5, 3.4, 5, 2, 2, 2), front: box(WHITE, 4, 9, 2, 3) + box(RED, 4, 7, 2, 0.9) }),
  zombie: person({ skin: GREEN, top: GREY, bottom: GREY, arms: GREY, head: box(BLACK, 2, 0, 5, 1.4), front: box(GREY, 8, 9, 2, 1.6) + box(GREEN, 9, 9, 1, 1.6) + box(GREEN, 3, 11, 2, 1) + box(BLACK, 4, 7, 3, 1) }),
  goblin: person({ skin: GREEN, top: BROWN, arms: GREEN, bottom: GREEN, head: poly(GREEN, 0, 2, 2, 4, 2, 6, 0.5, 4.5) + poly(GREEN, 10, 2, 8, 4, 8, 6, 9.5, 4.5) + box(WHITE, 4, 7, 1, 1) + box(WHITE, 6, 7, 1, 1) }),
  orc: person({ skin: GREEN, top: GREEN, bottom: BROWN, head: box(BLACK, 4, 0, 2, 1.5) + box(WHITE, 3, 6, 1, 2) + box(WHITE, 7, 6, 1, 2) + box(BLACK, 4, 7, 3, 1), front: poly(BROWN, 2, 9, 4, 9, 8, 13, 6, 13) }),
  demon: person({ skin: RED, top: RED, eyes: GOLD, head: poly(RED, 1, 0, 2, 0, 3, 2, 3, 3, 1, 3) + poly(RED, 9, 0, 8, 0, 7, 2, 7, 3, 9, 3) + box(BLACK, 4, 7, 3, 1), front: box(GOLD, 4, 10, 2, 2), hands: GOLD }),
  alien: person({ skin: "#99ee88", top: "#99ee88", eyes: null, belt: null, head: round("#99ee88", 1, 0, 8, 8, 1, 2) + poly(BLACK, 2, 3, 4, 4, 4, 6.5, 3, 6.5, 2, 5) + poly(BLACK, 8, 3, 6, 4, 6, 6.5, 7, 6.5, 8, 5) }),
  astronaut: person({ skin: WHITE, top: WHITE, eyes: null, head: round(WHITE, 1, 0, 8, 9) + round("#55ccdd", 3, 2, 5, 5) , front: box("#55ccdd", 4, 10, 2, 2) }),
  robot: [box(STEEL, 1, 9, 8, 6), box(STEEL, 2, 15, 2, 4), box(STEEL, 6, 15, 2, 4), box(STEEL, 1.5, 17.6, 3, 1.4), box(STEEL, 5.5, 17.6, 3.5, 1.4), box(STEEL, 0, 10, 1, 5), box(STEEL, 9, 10, 1, 5), box(STEEL, 2, 2, 6, 6), box(STEEL, 4, 8, 2, 1), box(RED, 4.5, 0, 1, 2), box(RED, 3, 4, 1, 2), box(RED, 6, 4, 1, 2), box(BLACK, 3, 7, 4, 1) , box(BLACK, 2, 10, 6, 1), box(RED, 3, 12, 1, 1.4), box(BLACK, 5, 12, 3, 1)].join(""),
  policeman: person({ top: BLUE, head: box(BLUE, 2, 0, 6, 2.2) + box(BLUE, 3, 2, 6, 1), front: box(SKIN, 6, 10, 1, 1) }),
  fireman: person({ top: RED, head: box(RED, 3, 0, 4, 1) + box(RED, 2, 1, 6, 2) + box(RED, 1, 2.5, 8, 1), front: box(BLACK, 2, 11, 6, 1) }),
  doctor: person({ top: WHITE, head: box(WHITE, 2, 0, 6, 2.4) + box(RED, 4.5, 0, 1, 2), front: box(RED, 4.5, 10, 1, 3) + box(RED, 3.5, 11, 3, 1), belt: null }),
  scientist: person({ top: WHITE, head: box(WHITE, 2, 0, 6, 2) + box(WHITE, 1, 1, 1, 4) + box(BLACK, 3, 4, 5, 2) + box(WHITE, 4, 4, 1, 2) + box(WHITE, 6, 4, 1, 2), eyes: null, belt: null, front: box(BLACK, 4.5, 10, 1, 4) }),
  boxer: person({ top: SKIN, bottom: RED, head: hair(BLACK), front: box(BLACK, 2.6, 8, 1, 4) + box(BLACK, 6.4, 8, 1, 4) + box(RED, 0, 8, 2.6, 4) + box(RED, 7.4, 6, 2.6, 4) + box(SKIN, 2, 16, 2, 3) + box(SKIN, 6, 16, 2, 3) + box(BLACK, 4, 7, 2, 1) }),
  barbarian: person({ top: SKIN, bottom: SKIN, head: box(BROWN, 2, 0, 6, 2.6) + box(BROWN, 1, 1, 1.5, 8), front: poly(BROWN, 2, 9, 4, 9, 8, 13, 6, 13) + poly(BROWN, 2, 14, 8, 14, 8, 16, 2, 16) }),
  samurai: person({ top: RED, head: box(RED, 2, 0, 6, 2.6) + box(RED, 1, 2, 1.5, 4) + box(GOLD, 3, 0, 1, 1) + box(GOLD, 6, 0, 1, 1), front: box(BLACK, 2, 10.8, 6, 0.9) + box(SKIN, 9, 3, 1, 10) }),
  hero: person({ top: RED, back: poly(RED, 1, 9, 9, 9, 10, 17, 0, 17), head: hair(BLACK) + box(RED, 2, 4, 6, 2) + box(WHITE, 4, 4, 1, 2) + box(WHITE, 6, 4, 1, 2), eyes: null, front: box(BLACK, 4, 10.5, 2, 1.5) }),
  dwarf: person({ top: ORANGE, legs: true, head: box(STEEL, 2, 0, 6, 3.4) + box(STEEL, 1, 3, 8, 1), eyes: null, front: poly(ORANGE, 1, 7, 9, 7, 9, 11, 6, 15, 4, 15, 1, 11) + box(BLACK, 4, 5, 1, 1.4) + box(BLACK, 6, 5, 1, 1.4) + box(SKIN, 5, 6, 1, 1), shoes: STEEL }),
  elf: person({ top: GREEN, head: poly(GREEN, 2, 0, 5, 0, 8, 2.8, 2, 2.8) + box(SKIN, 1, 3, 1, 2) + box(GREEN, 0, 0, 2, 1) }),
  skeleton: [round(WHITE, 2, 0, 6, 7), box(WHITE, 3, 7, 4, 1), box(BLACK, 3, 3, 1, 2), box(BLACK, 6, 3, 1, 2), box(BLACK, 4, 6, 1, 1.6), box(WHITE, 1, 9, 8, 1), box(WHITE, 4.5, 8, 1, 6), box(WHITE, 3, 11, 4, 1), box(WHITE, 3, 13, 4, 1.4), box(WHITE, 0.5, 9, 1, 6), box(WHITE, 8.5, 9, 1, 6), box(WHITE, 3, 14, 1, 5), box(WHITE, 6, 14, 1, 5), box(WHITE, 2, 18, 2, 1), box(WHITE, 6, 18, 2, 1)].join(""),
  scarecrow: [box(BROWN, 4.5, 14, 1, 5), box(BROWN, 1, 8.6, 8, 3.4), box(BROWN, 3, 9, 4, 6), box(GOLD, 0, 8, 1, 4), box(GOLD, 9, 8, 1, 4), box(GOLD, 3, 14, 1, 2), box(GOLD, 6, 14, 1, 2), round(GOLD, 2, 2, 6, 6.6), box(BLACK, 3.9, 4, 1.1, 1.4), box(BLACK, 6, 4, 1, 1.4), box(BLACK, 4, 6.4, 3, 0.9), box(BROWN, 3, 0, 4, 2), box(BROWN, 1, 2, 8, 1.2), box(BLACK, 4, 11, 2, 1.5)].join(""),
  santa: person({ top: RED, head: poly(RED, 1, 0, 6, 0, 8, 2, 2, 2) + box(WHITE, 2, 2, 6, 1.4) + box(WHITE, 0, 0, 1.4, 2), front: poly(WHITE, 2, 6, 8, 6, 8, 9, 6, 11.5, 4, 11.5, 2, 9), eyes: BLACK }),
  monkey: person({ skin: BROWN, top: BROWN, hands: SKIN, belt: null, eyes: null, head: box(BROWN, 1, 3, 1, 3) + box(BROWN, 8, 3, 1, 3) + box(SKIN, 3, 3, 4, 5) + box(BLACK, 3, 4, 1, 1.6) + box(BLACK, 6, 4, 1, 1.6) + box(BLACK, 4, 7, 2, 1), front: box(SKIN, 4, 10.6, 2, 3) }),
  boy: person({ top: GREEN, bottom: GREEN, head: hair(BLACK), front: box(SKIN, 2, 16, 2, 2) + box(SKIN, 6, 16, 2, 2) }),
  girl: person({ top: "#8e3c97", bottom: SKIN, belt: null, head: hair(BLACK, 3) + box(BLACK, 0.6, 2, 1.4, 4) + box(BLACK, 8, 2, 1.4, 4), front: poly("#8e3c97", 2, 12, 8, 12, 9.5, 16, 0.5, 16) }),
  clown: person({ top: RED, bottom: RED, eyes: BLACK, head: box(RED, 1, 1, 2, 4) + box(RED, 7, 1, 2, 4) + box(RED, 5, 5, 1, 1.4) + box(RED, 4, 7, 3, 1), skin: WHITE, front: box(WHITE, 4, 10, 1, 1) + box(WHITE, 4, 12, 1, 1), hands: WHITE }),
  guard: person({ top: RED, bottom: RED, head: box(BLACK, 2, 0, 6, 4), front: box(SKIN, 9, 2, 1, 14) + box(BLACK, 4.5, 9, 1, 4) }),
  pilot: person({ top: BROWN, head: box(BROWN, 2, 0, 6, 2.6) + box(BROWN, 2, 2, 1, 6) + box(BLACK, 3, 2.6, 5, 2.6) + box(SKIN, 4, 3, 1, 1.4) + box(SKIN, 6, 3, 1, 1.4), eyes: null }),
  prince: person({ top: BLUE, legs: true, head: poly(GOLD, 2, 0, 3, 1, 4, 0, 6, 0, 7, 1, 8, 0, 8, 2.4, 2, 2.4) , front: box(SKIN, 4, 10, 2, 1) }),
  farmer: person({ top: RED, bottom: BLUE, skin: SKIN, head: box(GOLD, 3, 0, 4, 2) + box(GOLD, 1, 2, 8, 1), belt: null, front: box(BLUE, 3, 9, 1, 3) + box(BLUE, 6, 9, 1, 3) + box(BLUE, 3, 11, 4, 3) }),
  miner: person({ top: GOLD, head: box(GOLD, 2, 0, 6, 3) + box(GOLD, 1, 2.4, 8, 1), front: box(BLACK, 4.5, 9, 1, 4) }),
  fairy: person({ top: GREEN, bottom: SKIN, belt: null, back: poly(WHITE, 0, 5, 2, 7, 2, 14, 0, 16) + poly(WHITE, 10, 5, 8, 7, 8, 14, 10, 16), arms: GREEN, head: hair(BLACK, 2), front: poly(GREEN, 2, 12, 8, 12, 9, 15, 1, 15) }),
  angel: person({ top: WHITE, legs: false, belt: null, back: poly(WHITE, 0, 5, 2, 8, 2, 13, 0, 15) + poly(WHITE, 10, 5, 8, 8, 8, 13, 10, 15), arms: WHITE, head: hair(BLACK), front: box(SKIN, 4, 11, 2, 2) }),
  detective: person({ top: BROWN, bottom: BROWN, head: box(BROWN, 2, 0, 6, 2) + box(BROWN, 1, 2, 8, 1), front: box(WHITE, 8, 10, 2, 3) + box(BLACK, 4.5, 9, 1, 4) }),
  diver: person({ skin: BROWN, top: BROWN, eyes: null, head: round(BROWN, 1, 0, 8, 9) + box(BLACK, 3, 2, 5, 4.6) + box("#55ccdd", 4, 3, 3, 2.6), front: box("#55ccdd", 4, 10, 2, 2) }),
  ogre: person({ skin: GREEN, top: GREEN, bottom: BROWN, arms: GREEN, head: box(GREEN, 0.6, 3, 1.4, 2) + box(GREEN, 8, 3, 1.4, 2) + box(BLACK, 3, 7, 4, 1) + box(WHITE, 3, 6, 1, 1.4), front: box(BROWN, 9, 4, 1, 7) + box(BROWN, 8.4, 2, 1.6, 4) }),
  cyclops: person({ skin: GREEN, top: GREEN, bottom: BROWN, eyes: null, head: round(WHITE, 3, 2.6, 4, 3.4) + box(BLACK, 5, 3.4, 1, 1.8) + box(BLACK, 4, 7, 3, 1), front: poly(BROWN, 2, 9, 4, 9, 8, 13, 6, 13) }),
  minotaur: person({ skin: BROWN, top: BROWN, head: poly(WHITE, 0, 0, 1, 0, 2, 2, 2, 3.6, 0, 3) + poly(WHITE, 10, 0, 9, 0, 8, 2, 8, 3.6, 10, 3) + box(SKIN, 3, 6, 5, 3) + box(BLACK, 4, 7, 1, 1) + box(BLACK, 6, 7, 1, 1), hands: BROWN, bottom: BROWN }),
  frog: [box(GREEN, 1, 0, 3, 4), box(GREEN, 6, 0, 3, 4), box("#ffee88", 2, 1, 2, 2), box("#ffee88", 6, 1, 2, 2), box(BLACK, 3, 1, 1, 2), box(BLACK, 6, 1, 1, 2), poly(GREEN, 0, 5, 1, 3, 9, 3, 10, 5, 10, 8, 9, 10, 1, 10, 0, 8), box(BLACK, 2, 7, 6, 1), poly(GREEN, 2, 10, 8, 10, 10, 13, 10, 19, 7, 19, 7, 17, 3, 17, 3, 19, 0, 19, 0, 13), poly("#ffee88", 3, 11, 7, 11, 7, 16, 3, 16)].join(""),
  archer: person({ top: GREEN, head: box(GREEN, 2, 0, 6, 2.6) + box(GREEN, 2, 2, 1, 7), front: poly(BROWN, 8, 4, 10, 7, 10, 13, 8, 16, 8, 14.6, 9, 12, 9, 8, 8, 5.4) }),
};

// Animals --------------------------------------------------------------------------------------------------------------

/** Seen from the side, looking to the right: a large head before a body on four legs, or on two thick ones for a heavy animal. */
function beast({ fur, legs = fur, heavy = false, ears = "round", ear = fur, muzzle = fur, nose = BLACK, belly, tail = "", mane = "", marks = "", eye = BLACK }) {
  const shapes = {
    round: box(ear, 4, 0, 2, 3) + box(ear, 7.6, 0, 1.4, 3),
    pointed: poly(ear, 4, 4, 4, 0, 5, 0, 6, 3) + poly(ear, 7, 3, 8, 0, 9, 0, 9, 4),
    floppy: "", none: "",
  }[ears];
  return [
    tail,
    poly(fur, 1, 9, 2, heavy ? 6 : 8, 7, heavy ? 6 : 8, 8, 9, 8, 15, 1, 15),
    ...(heavy ? [1, 6] : [1, 3, 5, 7]).map((x) => box(legs, x, 14, heavy ? 2 : 1, 5)),
    belly ? box(belly, 3, 13, 3, 2) : "",
    mane, shapes,
    poly(fur, 4, 3, 5, 2, 8, 2, 9, 3, 9, 9, 8, 10, 5, 10, 4, 9),
    box(BLACK, 4, 10, 4, 1), box(muzzle, 8, 6, 2, 3), box(nose, 9, 5, 1, 2), box(eye, 7, 4, 1, 1.6),
    ears === "floppy" ? box(ear, 4, 2, 1.6, 6) : "",
    marks,
  ].join("");
}
const TAN = "#ddaa77", CREAM = "#fff0cc";
const beasts = {
  bear: beast({ fur: BROWN, muzzle: TAN, heavy: true, tail: box(BROWN, 0, 8, 1, 2) }),
  polarBear: beast({ fur: WHITE, muzzle: "#b2b2b2", heavy: true, tail: box(WHITE, 0, 8, 1, 2) }),
  lion: beast({ fur: GOLD, ears: "none", mane: poly(ORANGE, 3, 2, 5, 0, 8, 0, 10, 2, 10, 10, 8, 12, 5, 12, 3, 10), tail: box(GOLD, 0, 5, 1, 5) + box(ORANGE, 0, 3, 1, 2) }),
  wolf: beast({ fur: "#7b7b7b", ears: "pointed", muzzle: "#cccccc", belly: "#cccccc", tail: poly("#7b7b7b", 0, 5, 1, 5, 2, 10, 0, 10) }),
  fox: beast({ fur: ORANGE, ears: "pointed", muzzle: WHITE, belly: WHITE, tail: poly(ORANGE, 0, 5, 2, 5, 2, 11, 0, 11) + box(WHITE, 0, 3, 2, 2.6) }),
  panda: beast({ fur: WHITE, ear: GREY, legs: GREY, muzzle: WHITE, heavy: true, tail: box(WHITE, 0, 8, 1, 2), marks: box(GREY, 6, 4, 2, 3) + box(BLACK, 7, 4, 1, 2) }),
  cow: beast({ fur: WHITE, ears: "pointed", ear: WHITE, muzzle: SKIN, belly: SKIN, marks: box(BLACK, 2, 9, 2, 3) + box(BLACK, 5, 11, 2, 2) + box(BLACK, 4, 3, 2, 3), tail: box(WHITE, 0, 8, 1, 6) }),
  tiger: beast({ fur: ORANGE, muzzle: WHITE, belly: WHITE, tail: box(ORANGE, 0, 4, 1, 5), marks: box(BLACK, 2, 7, 1, 4) + box(BLACK, 4, 10, 1, 3) + box(BLACK, 6, 1, 1, 3) }),
  dog: beast({ fur: TAN, ears: "floppy", ear: DARK, tail: box(TAN, 0, 5, 1, 4) }),
  cat: beast({ fur: ORANGE, ears: "pointed", muzzle: WHITE, belly: WHITE, tail: box(ORANGE, 0, 1, 1, 9) }),
  elephant: beast({ fur: "#a0a0a0", heavy: true, ears: "none", muzzle: "#a0a0a0", nose: "#a0a0a0", tail: box("#a0a0a0", 0, 8, 1, 4), marks: box("#a0a0a0", 9, 6, 1, 11) + box(BLACK, 8, 9, 1, 1) + box(WHITE, 8, 10, 1, 2) + poly(BLACK, 3, 3, 6, 3, 6, 9, 5, 10, 3, 8) + poly("#a0a0a0", 3.1, 4, 5, 4, 5, 8, 4.4, 9, 3.1, 7.6) }),
  horse: beast({ fur: BROWN, ears: "pointed", mane: box(DARK, 3, 1, 2, 9), muzzle: BROWN, tail: box(DARK, 0, 7, 1, 8), marks: box(DARK, 4, 1, 1, 7) }),
  sheep: beast({ fur: WHITE, legs: GREY, ears: "floppy", ear: GREY, muzzle: GREY, tail: box(WHITE, 0, 9, 1, 3), marks: box(GREY, 6, 4, 3, 5) + box(WHITE, 7, 4, 1, 1.6) }),
  unicorn: beast({ fur: WHITE, ears: "pointed", mane: box("#ff88aa", 3, 1, 2, 9), muzzle: WHITE, tail: box("#ff88aa", 0, 7, 1, 8), marks: poly("#ff88aa", 7, 3, 9, 0, 9.6, 0, 8.6, 3) + box("#ff88aa", 4, 1, 1, 7) }),
  koala: beast({ fur: "#9a9a9a", heavy: true, ear: "#9a9a9a", muzzle: "#9a9a9a", tail: box("#9a9a9a", 0, 9, 1, 3), marks: box(BLACK, 8.6, 4, 1.4, 4) + box(WHITE, 4, 1, 1, 1.4) }),
  hamster: beast({ fur: BROWN, heavy: true, muzzle: WHITE, belly: WHITE, tail: box(BROWN, 0, 11, 1, 2), nose: SKIN }),
  raccoon: beast({ fur: "#7b7b7b", ears: "pointed", muzzle: WHITE, tail: box("#7b7b7b", 0, 3, 2, 7) + box(BLACK, 0, 5, 2, 1) + box(BLACK, 0, 8, 2, 1), marks: box(BLACK, 5, 4, 3, 2) + box(WHITE, 7, 4, 1, 2) }),
};

// Things ---------------------------------------------------------------------------------------------------------------

const things = {
  fryingPan: [poly("#7b7b7b", 0, 10, 1, 8, 6, 8, 7, 10, 7, 15, 6, 17, 1, 17, 0, 15), poly(BLACK, 1, 11, 2, 10, 5, 10, 6, 11, 6, 14, 5, 15, 2, 15, 1, 14), box("#7b7b7b", 2, 11, 1, 2), box(BROWN, 7, 11, 3, 3)].join(""),
  pepperMill: [box("#aa6633", 4, 1, 2, 2), poly("#aa6633", 3, 3, 7, 3, 8, 4, 8, 6, 7, 7, 3, 7, 2, 6, 2, 4), box(STEEL, 3, 7, 4, 1.2), poly("#aa6633", 3, 9, 7, 9, 7, 12, 8, 15, 8, 19, 2, 19, 2, 15, 3, 12), box(STEEL, 4, 0, 2, 1), box(BLACK, 2, 15, 6, 1)].join(""),
  claw: [box(BROWN, 3, 0, 4, 5), poly(BROWN, 3, 3, 7, 3, 10, 7, 10, 11, 8, 11, 7, 8, 3, 8, 2, 11, 0, 11, 0, 7), box(BROWN, 4, 7, 2, 5), poly(WHITE, 0, 11, 2, 11, 2, 15, 1, 17, 0, 17), poly(WHITE, 4, 12, 6, 12, 6, 16, 5, 19, 4, 19), poly(WHITE, 8, 11, 10, 11, 10, 17, 9, 17, 8, 15)].join(""),
  house: [poly(WHITE, 1, 8, 9, 8, 9, 19, 1, 19), poly(RED, 4, 0, 6, 0, 10, 7, 10, 9, 0, 9, 0, 7), box(RED, 7, 0, 2, 5), box(BLACK, 1, 9, 8, 1), box(BLACK, 2, 12, 2, 7), box(BLACK, 6, 12, 2, 3)].join(""),
  // The posts and bars of these three are wide, or they fall between the pixels of a 16 x 16 tile.
  "street-lamp": [box(GREY, 4, 7, 2, 12), box(GREY, 2.4, 18, 5.2, 2), poly(GREY, 4, 0, 6, 0, 8.4, 2.6, 1.6, 2.6), poly(GOLD, 2, 2.6, 8, 2.6, 7, 8.4, 3, 8.4)].join(""),
  crow: [box(GOLD, 3.4, 15, 1.1, 5), box(GOLD, 5.6, 15, 1.1, 5), poly(GREY, 5, 2, 7, 1, 8.5, 2.4, 8.5, 6, 8, 11, 6.5, 15, 3, 16, 0, 17, 0, 13, 2.5, 9, 5, 6), poly(GOLD, 8.4, 2.8, 10, 4.6, 8.4, 5.8), box(WHITE, 6.6, 2.6, 1.1, 1.6)].join(""),
  portcullis: [poly("#b2b2b2", 0, 20, 0, 3, 2, 0, 8, 0, 10, 3, 10, 20), poly(BLACK, 1.7, 20, 1.7, 5, 3, 2.6, 7, 2.6, 8.3, 5, 8.3, 20), box(BROWN, 3.3, 3, 1.3, 16), box(BROWN, 5.5, 3, 1.3, 16), box(BROWN, 1.7, 6.5, 6.6, 1.6), box(BROWN, 1.7, 12.5, 6.6, 1.6)].join(""),
  egg: [poly(WHITE, 4, 0, 6, 0, 8, 4, 9, 9, 9, 14, 7, 19, 3, 19, 1, 14, 1, 9, 2, 4), poly("#d4d4d4", 8, 7, 9, 9, 9, 14, 7, 19, 4, 19, 6, 17, 8, 13)].join(""),
  axe: [box(BROWN, 4, 0, 2, 19), poly(STEEL, 6, 1, 8, 1, 10, 0, 10, 10, 8, 8, 6, 8), poly(STEEL, 2, 2, 4, 2, 4, 7, 2, 7)].join(""),
  bow: [poly(BROWN, 3, 0, 5, 0, 8, 4, 9, 9.5, 8, 15, 5, 19, 3, 19, 3, 17, 5, 17, 6.6, 13, 7, 9.5, 6.6, 6, 5, 2, 3, 2), box(WHITE, 2, 1, 1, 17), box(WHITE, 0, 9, 10, 1), poly(WHITE, 8, 7, 10, 9, 10, 10, 8, 12)].join(""),
  potion: [box(WHITE, 4, 0, 2, 7), box(WHITE, 3, 2, 4, 1), poly(RED, 4, 6, 6, 6, 9, 9, 10, 13, 9, 17, 7, 19, 3, 19, 1, 17, 0, 13, 1, 9), box(WHITE, 2, 11, 1, 3)].join(""),
  torch: [poly(GOLD, 5, 0, 6, 0, 6, 2, 7, 4, 8, 7, 7, 11, 3, 11, 2, 8, 3, 5, 4, 5, 5, 3), poly(ORANGE, 5, 6, 6, 8, 6, 11, 4, 11, 4, 8), box(BROWN, 3, 11, 4, 1.6), box(BROWN, 4, 12, 2, 7)].join(""),
  bee: [poly(WHITE, 1, 0, 4, 0, 6, 3, 6, 7, 3, 7, 1, 4), poly(WHITE, 6, 1, 8, 1, 8, 5, 6, 7), poly(GOLD, 0, 11, 1, 8, 3, 7, 8, 7, 10, 9, 10, 14, 8, 17, 3, 17, 1, 15), box(BLACK, 2, 7, 1, 10), box(BLACK, 5, 7, 1, 10), box(BLACK, 8, 10, 1, 2)].join(""),
  turtle: [poly(GREEN, 7, 6, 9, 6, 10, 8, 10, 12, 8, 13, 7, 16, 1, 16, 1, 13, 7, 12), box(GREEN, 1, 15, 2, 4), box(GREEN, 5, 15, 2, 4), poly(BROWN, 0, 14, 0, 10, 2, 6, 5, 6, 7, 10, 7, 14), box(BLACK, 2, 9, 1, 3), box(BLACK, 4, 9, 1, 3), box(BLACK, 8, 8, 1, 1.6)].join(""),
  rabbit: [box(WHITE, 2, 0, 2, 8), box(WHITE, 6, 0, 2, 8), box("#ff99aa", 3, 2, 1, 5), box("#ff99aa", 6, 2, 1, 5), poly(WHITE, 1, 8, 2, 7, 8, 7, 9, 8, 9, 12, 8, 13, 2, 13, 1, 12), box(BLACK, 3, 8.6, 1, 2), box(BLACK, 6, 8.6, 1, 2), box("#ff99aa", 4, 11, 2, 1), poly(WHITE, 2, 13, 8, 13, 9, 15, 9, 19, 1, 19, 1, 15), box(BLACK, 3, 13, 4, 0.8), box(BLACK, 4.5, 17, 1, 2)].join(""),
  banana: [poly(GOLD, 7, 0, 9, 0, 9, 3, 10, 7, 9, 13, 6, 17, 2, 19, 0, 18, 0, 16, 3, 14, 6, 10, 7, 5), box(BROWN, 7, 0, 2, 2), box(BROWN, 0, 16, 1, 2)].join(""),
  bomb: [poly(GREY, 3, 6, 7, 6, 9, 9, 9, 15, 7, 19, 3, 19, 1, 15, 1, 9), box(GREY, 4, 4, 2, 3), box(WHITE, 3, 9, 1, 3), box(WHITE, 5, 2, 1, 2), box(WHITE, 6, 1, 2, 1), box(WHITE, 8, 0, 2, 3)].join(""),
  moth: [poly("#b2b2b2", 4, 7, 2, 2, 0, 3, 0, 9, 2, 11, 4, 10), poly("#b2b2b2", 6, 7, 8, 2, 10, 3, 10, 9, 8, 11, 6, 10), poly("#b2b2b2", 4, 11, 1, 12, 1, 16, 3, 18, 4, 15), poly("#b2b2b2", 6, 11, 9, 12, 9, 16, 7, 18, 6, 15), box(BROWN, 1, 5, 1, 3), box(BROWN, 8, 5, 1, 3), box(BROWN, 2, 13, 1, 2), box(BROWN, 7, 13, 1, 2), box(BROWN, 4, 4, 2, 13), box(BROWN, 3, 0, 1, 3), box(BROWN, 6, 0, 1, 3)].join(""),
  windmill: [poly(WHITE, 3, 7, 7, 7, 8, 19, 2, 19), poly(BROWN, 3, 7, 5, 4, 7, 7), box(BLACK, 4, 15, 2, 4), poly(BROWN, 0, 0, 1.4, 0, 10, 14, 8.6, 14), poly(BROWN, 10, 0, 8.6, 0, 0, 14, 1.4, 14)].join(""),
  crane: [box(GOLD, 2, 3, 2, 16), box(GOLD, 0, 4, 10, 2), box(GOLD, 2, 0, 1.6, 4), box(GREY, 0, 6, 1.6, 3), box(BLACK, 2, 8, 2, 1), box(BLACK, 2, 11, 2, 1), box(BLACK, 2, 14, 2, 1), box(GOLD, 0, 17, 6, 2), box(GREY, 8, 6, 1, 6), box(GREY, 7, 12, 3, 3)].join(""),
};
const kebab = (name) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
/** Every figure as the inside of an <svg>. */
export const figures = Object.fromEntries([
  ...Object.entries(people).map(([name, body]) => [`${kebab(name)}-figure`, { body }]),
  ...Object.entries(beasts).map(([name, body]) => [`${kebab(name)}-figure`, { body }]),
  ...Object.entries(things).map(([name, body]) => [kebab(name), { body }]),
]);
