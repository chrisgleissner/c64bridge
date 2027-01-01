// Figures with a whole body, drawn for this project: people, monsters and animals of the same build, so that they stand
// together in one game and all can walk. build.mjs packs them as the set "o", beside the files of own/.
//
// The places are pixels of a multicolor sprite inside its black line: 10 columns and 19 rows. A figure has black and two
// colours, because a sprite has one shared colour beside black and one of its own.

const BLACK = "#222222", SKIN = "#ee9988", WHITE = "#ffffff", STEEL = "#b2b2b2", GOLD = "#ffdd44", RED = "#cc2222", BLUE = "#3344cc", GREEN = "#44aa44", BROWN = "#8e5029", MID = "#7b7b7b", CYAN = "#55ccdd", TAN = "#ddaa77", CREAM = "#fff0cc", DARK = "#553311", GREY = "#4a4a4a", PURPLE = "#8e3c97", ORANGE = "#dd7722";

const at = (x, y) => `${+(x * 4).toFixed(2)} ${+(y * 2).toFixed(2)}`;
const poly = (fill, ...p) => `<path fill="${fill}" d="M${Array.from({ length: p.length / 2 }, (_, i) => at(p[i * 2], p[i * 2 + 1])).join("L")}Z"/>`;
const box = (fill, x, y, w, h) => poly(fill, x, y, x + w, y, x + w, y + h, x, y + h);
/** A box with corners cut by one pixel. */
const round = (fill, x, y, w, h, cx = 1, cy = 1) => poly(fill, x + cx, y, x + w - cx, y, x + w, y + cy, x + w, y + h - cy, x + w - cx, y + h, x + cx, y + h, x, y + h - cy, x, y + cy);
/** The left half of an outline from top to bottom, and its mirror image. */
const sym = (fill, ...half) => poly(fill, ...half, ...Array.from({ length: half.length / 2 }, (_, i) => [10 - half[half.length - 2 - i * 2], half[half.length - 1 - i * 2]]).flat());
/** A box and its mirror image. */
const two = (fill, x, y, w, h) => box(fill, x, y, w, h) + box(fill, 10 - x - w, y, w, h);
/** A bar from one place to another, `w` columns wide. */
const bar = (fill, x0, y0, x1, y1, w = 1) => poly(fill, x0, y0, x0 + w, y0, x1 + w, y1, x1, y1);
/** A circle; `r` in columns, which are as wide as two rows are high. */
const disc = (fill, x, y, r) => `<circle fill="${fill}" cx="${+(x * 4).toFixed(2)}" cy="${+(y * 2).toFixed(2)}" r="${+(r * 4).toFixed(2)}"/>`;
/** A ring with an open middle. */
const hoop = (fill, x, y, r, q) => { const [X, Y, R, Q] = [x, y / 2, r, q].map((v) => v * 4); return `<path fill="${fill}" d="M${X - R} ${Y}A${R} ${R} 0 0 1 ${X + R} ${Y}A${R} ${R} 0 0 1 ${X - R} ${Y}ZM${X - Q} ${Y}A${Q} ${Q} 0 0 0 ${X + Q} ${Y}A${Q} ${Q} 0 0 0 ${X - Q} ${Y}Z"/>`; };
/**
 * Shapes that the movement `on` (open, strike, spin) moves while the rest of the picture stands still. `how`: rise (up by
 * `by` rows, not beyond the joint), drop (down by `by` rows), turn (by degrees around the joint), swing (a door leaf that
 * loses `by` percent of its width towards the hinge), blades (a rotor seen from the side).
 */
const moving = (on, how, x, y, by, shapes) => `<g data-part="${on} ${how} ${x * 4} ${y * 2} ${how === "rise" || how === "drop" ? by * 2 : by}">${shapes}</g>`;
/** A black tyre with a hub; the mark beside the axle shows that it turns. */
const wheel = (hub, x, y = 16, r = 1.6) => moving("spin", "turn", x, y, 360, disc(BLACK, x, y, r) + box(hub, x - 1, y - 2, 2, 3) + box(BLACK, x - 1, y - 2, 1, 1));

// People ---------------------------------------------------------------------------------------------------------------

/** Seen half from the side, looking to the right. `legs: false` is a robe to the ground. */
function person({ skin = SKIN, top, arms = top, hands = skin, bottom = top, shoes, legs = true, belt = BLACK, back = "", head = "", front = "", eyes = BLACK, weapon }) {
  return [
    back,
    legs
      ? box(bottom, 2, 13, 6, 2) + box(bottom, 2, 14, 2, 5) + box(bottom, 6, 14, 2, 5) + (shoes ? box(shoes, 2, 17, 2, 2) + box(shoes, 6, 17, 2, 2) : "")
      : poly(bottom, 2, 12, 8, 12, 8, 15, 9, 16, 9, 19, 1, 19, 1, 16, 2, 15),
    box(top, 2, 9, 6, 5),
    box(arms, 1, 9, 8, 1), box(arms, 0, 10, 1, 3), box(hands, 0, 13, 1, 2),
    weapon ? "" : box(arms, 9, 10, 1, 3) + box(hands, 9, 13, 1, 2),
    belt ? box(belt, 2, 13, 6, 1) : "",
    round(skin, 2, 1, 6, 8),
    eyes ? box(eyes, 4, 4, 1, 2) + box(eyes, 6, 4, 1, 2) : "",
    head, front,
    weapon ? moving("strike", "drop", 9, 0, 6, box(arms, 9, 10, 1, 3) + box(hands, 9, 13, 1, 2) + weapon) : "",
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
  warrior: person({ top: STEEL, bottom: STEEL, head: box(STEEL, 2, 1, 6, 2.6) + box(STEEL, 2, 3, 1, 5) + box(SKIN, 3, 0, 4, 1), front: box(BLACK, 3, 11, 4, 1), weapon: sword(STEEL, SKIN), hands: SKIN }),
  knight: person({ top: STEEL, bottom: STEEL, skin: STEEL, eyes: null, head: box(BLACK, 3, 4, 5, 1.2) + box(BLACK, 5, 5, 1, 3) + box(RED, 3, 0, 3, 1.2), front: round(RED, 0, 9, 4, 7) + box(STEEL, 1.5, 10.5, 1, 4), weapon: sword(STEEL, RED) }),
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
  samurai: person({ top: RED, head: box(RED, 2, 0, 6, 2.6) + box(RED, 1, 2, 1.5, 4) + box(GOLD, 3, 0, 1, 1) + box(GOLD, 6, 0, 1, 1), front: box(BLACK, 2, 10.8, 6, 0.9), weapon: box(SKIN, 9, 3, 1, 10) }),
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
  diver: [box(GOLD, 0, 6, 2, 9), person({ skin: GREY, top: GREY, hands: GREY, eyes: null, belt: GOLD, head: box(GOLD, 3, 2, 5, 5) + box(BLACK, 4, 3, 3, 2.4) + box(WHITE, 4, 3, 1, 1) + box(GOLD, 9, 0, 1, 7) + box(GOLD, 7, 6, 3, 1), front: poly(GOLD, 2, 16, 4, 16, 4, 19, 0, 19) + poly(GOLD, 6, 16, 8, 16, 10, 19, 6, 19) })].join(""),
  ogre: person({ skin: GREEN, top: GREEN, bottom: BROWN, arms: GREEN, head: box(GREEN, 0.6, 3, 1.4, 2) + box(GREEN, 8, 3, 1.4, 2) + box(BLACK, 3, 7, 4, 1) + box(WHITE, 3, 6, 1, 1.4), weapon: box(BROWN, 9, 4, 1, 7) + box(BROWN, 8.4, 2, 1.6, 4) }),
  cyclops: person({ skin: GREEN, top: GREEN, bottom: GREEN, eyes: null, head: round(WHITE, 3, 2.6, 4, 3.4) + box(BLACK, 5, 3.4, 1, 1.8) + box(BLACK, 4, 7, 3, 1), front: poly(WHITE, 2, 12, 8, 12, 8, 15, 2, 15) }),
  minotaur: person({ skin: BROWN, top: BROWN, head: poly(WHITE, 0, 0, 1, 0, 2, 2, 2, 3.6, 0, 3) + poly(WHITE, 10, 0, 9, 0, 8, 2, 8, 3.6, 10, 3) + box(SKIN, 3, 6, 5, 3) + box(BLACK, 4, 7, 1, 1) + box(BLACK, 6, 7, 1, 1), hands: BROWN, bottom: BROWN }),
  soldier: person({ top: GREEN, head: round(GREEN, 2, 0, 6, 4) + box(GREEN, 1, 3, 8, 1), front: poly(BLACK, 0, 14, 0, 12, 9, 7, 10, 7, 10, 9) }),
  mummy: person({ skin: WHITE, top: WHITE, belt: null, eyes: null, head: box(BLACK, 3, 3, 5, 2) + box(RED, 4, 3, 1, 2) + box(RED, 6, 3, 1, 2) + box(BLACK, 2, 6.2, 4, 0.9), front: poly(BLACK, 2, 10, 8, 11, 8, 12, 2, 11) + poly(BLACK, 2, 13, 8, 12.8, 8, 13.8, 2, 14) + two(BLACK, 2, 16, 2, 1) }),
  troll: person({ skin: STEEL, top: STEEL, bottom: GREEN, arms: STEEL, head: poly(GREEN, 1, 3, 2, 0, 3, 1, 4, 0, 5, 1, 6, 0, 7, 1, 8, 0, 9, 3) + box(STEEL, 5, 5, 2, 2.4) + two(STEEL, 1, 4, 1, 2), eyes: BLACK }),
  werewolf: person({ skin: MID, top: MID, bottom: BLUE, hands: MID, head: two(MID, 2, 0, 2, 3) + box(MID, 7, 5, 3, 3) + box(BLACK, 9, 5, 1, 1) + box(BLACK, 6, 7, 3, 1), front: two(MID, 2, 17, 2, 2) }),
  golem: [box(STEEL, 3, 0, 4, 6), two(GOLD, 3, 2, 1.4, 1.6), box(BLACK, 3, 6, 4, 1), round(STEEL, 1, 7, 8, 6), two(STEEL, 0, 7, 2, 9), two(BLACK, 2, 8, 0.9, 6), box(GOLD, 4, 9, 2, 2), two(STEEL, 2, 14, 2.4, 5), two(BLACK, 0, 11, 2, 0.9), two(BLACK, 2, 16, 2.4, 0.9)].join(""),
  gargoyle: [poly(MID, 0, 2, 3, 8, 3, 13, 1, 11, 0, 14), poly(MID, 10, 2, 7, 8, 7, 13, 9, 11, 10, 14), two(STEEL, 2, 0, 1, 3), round(STEEL, 2, 2, 6, 6), two(RED, 3, 4, 1, 1.6), box(BLACK, 4, 6.4, 2, 0.9), box(BLACK, 3, 8, 4, 0.8), round(STEEL, 2, 9, 6, 7), box(BLACK, 4.5, 12, 1, 7), two(STEEL, 1, 14, 3, 5)].join(""),
  medusa: person({ top: GREEN, legs: false, belt: BLACK, head: box(GREEN, 2, 0, 6, 2.4) + two(GREEN, 0, 1, 1, 4) + two(GREEN, 1, 4, 1, 5) + two(GREEN, 2, 2, 1, 1.6) + two(GREEN, 3, 0, 1, 1) + two(BLACK, 1, 2, 1, 1.5) + box(BLACK, 4, 7, 3, 0.9) }),
  monster: [two(GOLD, 1, 0, 1, 4), sym(PURPLE, 3, 2, 1, 4, 1, 8, 0, 10, 0, 15, 1, 15, 1, 19, 4, 19, 4, 17), two(WHITE, 2, 4, 2, 3), two(BLACK, 3, 5, 1, 2), round(BLACK, 2, 9, 6, 5), two(WHITE, 3, 9, 1, 1.6), box(WHITE, 4.5, 12.4, 1, 1.6)].join(""),
  giant: [box(BROWN, 3, 0, 4, 2), box(SKIN, 3, 1.6, 4, 4), two(BLACK, 4, 2.6, 0.8, 1), box(BROWN, 3, 4.4, 4, 2), round(SKIN, 0, 6, 10, 4), two(SKIN, 0, 8, 2, 8), box(BROWN, 2, 7, 6, 8), two(BLACK, 1.9, 8.4, 0.7, 6), box(BLACK, 2.6, 12, 4.8, 1), two(SKIN, 2, 15, 2.4, 4), box(BLACK, 4.5, 14, 1, 5)].join(""),
  skier: [disc(SKIN, 6, 3, 1.5), box(BLUE, 4.6, 0, 3, 2.4), poly(BLUE, 3, 6, 6, 5.6, 7, 8, 9, 9.6, 9, 11, 6, 10.6, 5, 12, 7, 13.6, 6, 17, 4, 17, 4.6, 14.4, 2, 12.6), bar(BLACK, 8.4, 9, 9, 17, 0.7), poly(BLUE, 0, 16.6, 8, 17, 10, 15.4, 10, 17, 8.6, 19, 0, 18.6)].join(""),
  climber: [poly(MID, 6, 0, 10, 0, 10, 19, 5, 19, 6, 14, 5, 9), box(BLACK, 8, 4, 2, 0.9), box(BLACK, 7, 12, 3, 0.9), disc(SKIN, 3.4, 4, 1.4), box(RED, 2, 1, 3, 2), poly(RED, 2, 7, 5, 7, 7, 3, 8, 4, 6, 9, 5, 13, 7, 14, 7, 16, 4, 15, 3, 19, 1, 19, 2, 13), box(SKIN, 7, 2, 1, 2)].join(""),
  frog: [box(GREEN, 1, 0, 3, 4), box(GREEN, 6, 0, 3, 4), box("#ffee88", 2, 1, 2, 2), box("#ffee88", 6, 1, 2, 2), box(BLACK, 3, 1, 1, 2), box(BLACK, 6, 1, 1, 2), poly(GREEN, 0, 5, 1, 3, 9, 3, 10, 5, 10, 8, 9, 10, 1, 10, 0, 8), box(BLACK, 2, 7, 6, 1), poly(GREEN, 2, 10, 8, 10, 10, 13, 10, 19, 7, 19, 7, 17, 3, 17, 3, 19, 0, 19, 0, 13), poly("#ffee88", 3, 11, 7, 11, 7, 16, 3, 16)].join(""),
  archer: person({ top: GREEN, head: box(GREEN, 2, 0, 6, 2.6) + box(GREEN, 2, 2, 1, 7), front: poly(BROWN, 8, 4, 10, 7, 10, 13, 8, 16, 8, 14.6, 9, 12, 9, 8, 8, 5.4) }),
};

/**
 * A person of normal build, looking to the right: a small head, room above it for a hat and in the two right columns for
 * what the person carries. `robe` reaches the ground; `weapon` moves with the arm when the person strikes.
 */
function human({ skin = SKIN, top, arms = top, hands = skin, bottom = top, shoes, robe = false, belt = BLACK, hair = BLACK, back = "", hat = "", face = "", front = "", weapon = "", reach = false }) {
  const leg = (x, by) => moving("walk", "leg", x + 1, 13, by, box(bottom, x, 12, 2, 7) + (shoes ? box(shoes, x, 17, 2, 2) : ""));
  const arm = reach ? box(arms, 7, 8, 2, 1.2) + box(hands, 9, 8, 1, 1.2) + box(arms, 6, 10.4, 2, 1.2) + box(hands, 8, 10.4, 1, 1.2)
    : box(arms, 7, 9, 1, 3) + box(hands, 8, 10, 1, 2);
  return [
    back, robe ? poly(top, 2, 12, 7, 12, 8, 19, 1, 19) : leg(2, 20) + leg(5, -20),
    box(top, 2, 8, 5, 5), reach ? "" : box(arms, 1, 8, 1, 4) + box(hands, 1, 12, 1, 2), belt ? box(belt, 2, 12, 5, 1) : "",
    box(skin, 3, 2, 4, 6), box(skin, 7, 4, 1, 2), hair ? box(hair, 3, 0, 4, 2) + box(hair, 3, 2, 1, 3) : "", box(BLACK, 5, 4, 1, 1.4),
    face, hat, front, weapon ? moving("strike", "drop", 8, 0, 5, arm + weapon) : arm,
  ].join("");
}
const blade = (color, grip) => box(color, 8, 1, 1, 9) + box(grip, 7, 9, 3, 1);
const pole = (color, top = "") => box(color, 9, 2, 1, 17) + top;
const cap = (color, brim = color) => box(color, 3, 0, 4, 2) + box(brim, 3, 2, 5, 1);
const wide = (color) => box(color, 3, 0, 4, 2) + box(color, 1, 2, 8, 1.2);
const crown = two(BLACK, 3, 2, 2, 0.1) + poly(GOLD, 2, 0, 3, 0, 3, 1, 4, 1, 4, 0, 6, 0, 6, 1, 7, 1, 7, 0, 8, 0, 8, 3, 2, 3);
const humans = {
  man: human({ top: BLUE }),
  woman: human({ top: RED, bottom: SKIN, belt: null, face: box(BLACK, 2, 1, 1, 8), front: poly(RED, 2, 11, 7, 11, 8, 16, 1, 16) }),
  boy: human({ top: GREEN, bottom: SKIN, front: box(GREEN, 2, 12, 5, 3) }),
  girl: human({ top: PURPLE, bottom: SKIN, belt: null, face: box(BLACK, 1, 1, 2, 3) + box(BLACK, 1, 4, 1, 3), front: poly(PURPLE, 2, 11, 7, 11, 8, 16, 1, 16) }),
  king: human({ top: GOLD, robe: true, hair: null, hat: crown + box(BLACK, 3, 3, 4, 0.7), face: box(BLACK, 4, 7, 3, 1.3), weapon: pole(GOLD, box(GOLD, 8, 2, 2, 3)), front: box(BLACK, 4, 13, 1, 6) }),
  queen: human({ top: GOLD, robe: true, hair: null, hat: crown, face: box(BLACK, 2, 3, 1, 7) + box(BLACK, 3, 3, 1, 2), front: poly(GOLD, 2, 12, 7, 12, 9, 19, 0, 19) + box(SKIN, 4, 13, 1, 6) }),
  princess: human({ top: "#ff8899", robe: true, hair: null, hat: poly(GOLD, 3, 2, 4, 0, 5, 1, 6, 0, 7, 2, 7, 3, 3, 3) + box(GOLD, 2, 2, 2, 9), front: poly("#ff8899", 2, 12, 7, 12, 9, 19, 0, 19) + box(GOLD, 2, 12, 5, 1) }),
  prince: human({ top: BLUE, hat: poly(SKIN, 3, 0, 4, 1, 5, 0, 6, 1, 7, 0, 7, 2, 3, 2), hair: null, back: poly(BLUE, 0, 8, 2, 8, 2, 17, 0, 17), weapon: blade(SKIN, BLUE) }),
  wizard: human({ top: BLUE, robe: true, hair: null, skin: WHITE, hat: box(BLUE, 4, 0, 1, 2) + box(BLUE, 4, 1, 2, 2) + box(BLUE, 3, 2, 4, 2) + box(BLUE, 1, 4, 8, 1), face: box(BLACK, 3, 5, 5, 1) + box(WHITE, 4, 5, 1, 1) + poly(WHITE, 3, 7, 7, 7, 7, 10, 5, 13, 4, 11), weapon: pole(WHITE), front: "" }),
  witch: human({ top: PURPLE, robe: true, hair: null, skin: GREEN, hat: box(PURPLE, 3, 0, 2, 1.2) + box(PURPLE, 4, 1, 2, 1) + box(PURPLE, 3, 2, 4, 2) + box(PURPLE, 1, 4, 8, 1), face: box(GREEN, 7, 6, 1, 1) + box(BLACK, 5, 6, 1, 1), weapon: box(GREEN, 9, 5, 1, 14) + box(GREEN, 8, 14, 2, 5) }),
  ninja: human({ top: GREY, hands: GREY, skin: GREY, hair: null, hat: box(GREY, 3, 0, 4, 3), face: box(SKIN, 4, 3, 4, 2) + box(BLACK, 5, 3, 1, 1.5) + box(RED, 1, 2, 2, 1), weapon: blade(SKIN, GREY) }),
  pirate: human({ top: RED, bottom: RED, hair: null, hat: poly(RED, 0, 3, 2, 1, 4, 0, 6, 0, 8, 1, 10, 3, 8, 3.4, 2, 3.4) + box(SKIN, 4, 1, 2, 1.4), face: box(BLACK, 5, 4, 2, 2) + box(BLACK, 3, 3.4, 4, 0.7), weapon: box(SKIN, 9, 3, 1, 8) + box(SKIN, 8, 11, 2, 1), front: box(SKIN, 2, 9, 5, 1) + box(SKIN, 2, 11, 5, 1), belt: null, shoes: BLACK }),
  burglar: human({ top: WHITE, hands: SKIN, face: box(BLACK, 3, 3, 5, 2) + box(SKIN, 5, 3, 1, 1.4), hat: box(WHITE, 3, 0, 4, 2), hair: null, front: box(BLACK, 1, 9, 7, 1) + box(BLACK, 1, 11, 7, 1), back: round(WHITE, 0, 6, 3, 8) }),
  spy: human({ top: BROWN, hat: wide(BROWN), face: box(BLACK, 4, 4, 4, 1.4), front: box(BROWN, 2, 12, 5, 4) + box(BLACK, 4, 8, 1, 7) }),
  detective: human({ top: BROWN, hat: wide(BROWN), front: box(BROWN, 2, 12, 5, 4) + box(BLACK, 4, 13, 1, 3), weapon: round(SKIN, 8, 5, 2, 4, 0.5, 1) + box(SKIN, 8, 9, 1, 3) }),
  monk: human({ top: BROWN, robe: true, belt: SKIN, hat: box(BROWN, 3, 2, 1, 3) + box(SKIN, 3, 0, 4, 2), hair: null }),
  viking: human({ top: ORANGE, hair: null, hands: ORANGE, hat: box(STEEL, 3, 1, 4, 2) + poly(STEEL, 1, 0, 2, 0, 2, 2, 3, 2, 3, 3, 1, 3) + poly(STEEL, 9, 0, 8, 0, 8, 2, 7, 2, 7, 3, 9, 3), face: poly(ORANGE, 3, 5, 8, 5, 8, 8, 6, 11, 4, 9), weapon: box(ORANGE, 8, 4, 1, 11) + poly(STEEL, 8, 4, 10, 3, 10, 8, 8, 7) }),
  warrior: human({ top: STEEL, hair: null, hat: box(STEEL, 3, 1, 4, 2) + box(STEEL, 3, 2, 1, 5) + box(SKIN, 3, 0, 3, 1), back: round(STEEL, 0, 8, 2, 7, 0.5, 1), weapon: blade(STEEL, SKIN) }),
  knight: human({ top: STEEL, skin: STEEL, hair: null, hat: box(STEEL, 3, 1, 4, 2) + box(RED, 2, 0, 4, 1) + box(RED, 2, 1, 1, 4), face: box(BLACK, 4, 4, 4, 1.2) + box(STEEL, 7, 5, 1, 2), front: poly(RED, 0, 8, 4, 8, 4, 13, 2, 16, 0, 13) + box(STEEL, 1, 9, 1, 5), weapon: blade(STEEL, RED) }),
  cowboy: human({ top: BROWN, bottom: BROWN, hair: null, hat: box(BROWN, 3, 0, 4, 2) + poly(BROWN, 0, 1, 1, 2, 9, 2, 10, 1, 10, 2.4, 9, 3.2, 1, 3.2, 0, 2.4), front: box(SKIN, 3, 8, 3, 1), weapon: box(BROWN, 8, 9, 2, 1.2) }),
  vampire: human({ top: GREY, skin: WHITE, hands: WHITE, back: poly(RED, 1, 5, 3, 8, 7, 8, 9, 5, 9, 8, 10, 18, 0, 18, 1, 8), bottom: RED, arms: RED, belt: null, face: box(WHITE, 6, 6, 1, 1) + box(RED, 5, 6, 1, 1), front: box(WHITE, 4, 8, 2, 4) }),
  zombie: human({ skin: GREEN, top: BLUE, arms: GREEN, reach: true, belt: null, hair: null, hat: box(BLACK, 3, 0, 2, 1.4) + box(GREEN, 3, 1, 4, 2), face: box(WHITE, 5, 3, 1, 1) + box(BLACK, 5, 6, 2, 1), front: box(GREEN, 3, 10, 1, 2), shoes: GREEN }),
  mummy: human({ skin: WHITE, top: WHITE, reach: true, hair: null, belt: null, hat: box(WHITE, 3, 0, 4, 2), face: box(BLACK, 4, 3, 3, 1.6) + box(RED, 5, 3, 1, 1.4) + box(BLACK, 3, 6, 3, 1), front: box(BLACK, 3, 9, 4, 1) + box(BLACK, 2, 11, 3, 1) + box(BLACK, 2, 14, 2, 1) + box(BLACK, 5, 15, 2, 1) + box(WHITE, 1, 10, 1, 5) }),
  astronaut: human({ skin: WHITE, top: WHITE, hair: null, back: box(WHITE, 0, 7, 2, 7), hat: round(WHITE, 2, 0, 7, 8) + box(CYAN, 5, 2, 4, 4), front: box(CYAN, 4, 9, 2, 1.4) }),
  policeman: human({ top: BLUE, hat: cap(BLUE) + box(SKIN, 5, 0, 1, 1), weapon: box(BLUE, 8, 6, 1, 4) }),
  fireman: human({ top: RED, hat: box(RED, 3, 0, 4, 2) + box(RED, 2, 2, 6, 1), front: box(SKIN, 2, 11, 5, 0.9), weapon: box(SKIN, 8, 3, 1, 14) + box(RED, 8, 3, 2, 3) }),
  doctor: human({ top: WHITE, robe: false, hat: box(WHITE, 3, 0, 4, 2) + box(RED, 5, 0, 1, 1.4), front: box(RED, 4, 9, 1, 3) + box(RED, 3, 10, 3, 1), belt: null }),
  scientist: human({ top: WHITE, hair: WHITE, belt: null, face: box(BLACK, 4, 4, 3, 1.5) + box(WHITE, 5, 4, 1, 1.2), front: box(WHITE, 2, 12, 5, 4) + box(BLACK, 4, 9, 1, 7), weapon: poly(GREEN, 8, 7, 9, 7, 10, 11, 7.6, 11) + box(WHITE, 8, 5, 1, 2) }),
  boxer: human({ top: SKIN, bottom: SKIN, belt: null, front: box(RED, 2, 12, 5, 3) + round(RED, 0, 9, 2, 4, 0.4, 1), weapon: round(RED, 8, 7, 2, 4, 0.4, 1) }),
  barbarian: human({ top: SKIN, bottom: SKIN, hair: BROWN, face: box(BROWN, 2, 1, 1, 8), front: poly(BROWN, 2, 8, 3, 8, 7, 12, 7, 15, 2, 15), belt: null, weapon: box(BROWN, 8, 3, 1, 12) + poly(SKIN, 7, 3, 10, 2, 10, 7, 7, 6) }),
  samurai: human({ top: RED, robe: true, hair: null, hat: box(RED, 3, 1, 4, 2) + box(RED, 2, 2, 1, 4) + two(SKIN, 3, 0, 1, 1), weapon: blade(SKIN, RED), front: box(BLACK, 4, 13, 1, 6) }),
  hero: human({ top: BLUE, back: poly(RED, 1, 8, 3, 8, 2, 17, 0, 17), bottom: BLUE, hands: BLUE, skin: SKIN, face: box(RED, 3, 3, 5, 2) + box(BLACK, 5, 3, 1, 1.4), front: box(RED, 3, 9, 3, 2), shoes: RED }),
  elf: human({ top: GREEN, hair: null, hat: poly(GREEN, 0, 0, 3, 0, 7, 2, 7, 3, 3, 3), face: box(SKIN, 2, 3, 1, 2), bottom: GREEN, front: box(SKIN, 2, 15, 2, 2) + box(SKIN, 5, 15, 2, 2) }),
  santa: human({ top: RED, skin: SKIN, hands: WHITE, hair: null, hat: poly(RED, 1, 1, 3, 0, 6, 0, 7, 2, 3, 2) + box(WHITE, 0, 1, 1, 2) + box(WHITE, 3, 2, 5, 1), face: poly(WHITE, 3, 5, 8, 6, 8, 9, 6, 11, 4, 9), front: box(WHITE, 2, 15, 5, 0.9), back: round(WHITE, 0, 7, 3, 7) }),
  clown: human({ skin: WHITE, top: RED, hands: WHITE, hair: null, hat: box(RED, 2, 1, 2, 5) + box(RED, 6, 0, 1, 2) + box(WHITE, 4, 0, 2, 2), face: box(RED, 7, 4, 1, 2) + box(RED, 5, 7, 2, 0.9), front: two(WHITE, 4, 9, 1, 1) + box(WHITE, 4, 14, 1, 1), shoes: WHITE }),
  guard: human({ top: RED, bottom: RED, hat: box(BLACK, 3, 0, 4, 3), front: box(BLACK, 4, 8, 1, 4), weapon: box(SKIN, 9, 3, 1, 16) + poly(SKIN, 9, 0, 10, 0, 10, 3, 9, 3) }),
  pilot: human({ top: BROWN, hair: null, hat: box(BROWN, 3, 0, 4, 2) + box(BROWN, 3, 2, 1, 5), face: box(BLACK, 4, 2, 4, 2.4) + box(SKIN, 5, 2.6, 2, 1.2), front: box(SKIN, 2, 8, 4, 1) + box(SKIN, 1, 8, 1, 3) }),
  farmer: human({ top: BLUE, arms: GOLD, hands: GOLD, skin: GOLD, hair: null, hat: wide(GOLD), belt: null, weapon: box(GOLD, 9, 2, 1, 17) + box(GOLD, 8, 2, 1, 3) }),
  miner: human({ top: BROWN, hair: null, hands: SKIN, hat: box(GOLD, 3, 0, 4, 2) + box(GOLD, 2, 2, 6, 1) + box(WHITE, 6, 0, 1, 1), weapon: box(GOLD, 8, 4, 1, 11) + poly(GOLD, 6, 6, 7, 4, 9, 3, 10, 4, 10, 6, 9, 5) }),
  fairy: human({ top: GREEN, bottom: SKIN, belt: null, back: poly(WHITE, 0, 4, 3, 8, 3, 12, 0, 15), front: poly(GREEN, 2, 11, 7, 11, 8, 15, 1, 15), weapon: box(WHITE, 8, 6, 1, 5) + box(WHITE, 8, 4, 2, 2) }),
  angel: human({ top: WHITE, robe: true, belt: null, hair: null, hat: box(WHITE, 3, 0, 4, 1) + box(BLACK, 3, 1, 4, 1), back: poly(WHITE, 0, 4, 3, 8, 3, 13, 0, 16) }),
  archer: human({ top: GREEN, hair: null, hat: poly(GREEN, 2, 0, 7, 1, 7, 3, 2, 3) + box(GREEN, 2, 2, 2, 6), arms: GREEN, weapon: poly(SKIN, 7, 2, 8, 2, 10, 6, 10, 14, 8, 18, 7, 18, 9, 13, 9, 7) + box(BLACK, 7, 4, 0.5, 12) }),
  soldier: human({ top: GREEN, hair: null, hat: round(GREEN, 2, 0, 6, 3), weapon: poly(BLACK, 3, 10, 9, 8, 10, 8, 10, 9, 5, 12, 3, 13), shoes: BLACK }),
  mermaid: [poly(GREEN, 3, 10, 6, 10, 6, 14, 5, 16, 3, 17, 2, 16, 0, 15, 0, 19, 2, 18, 5, 19, 8, 16, 8, 11), box(SKIN, 4, 1, 4, 6), box(SKIN, 3, 7, 4, 4), box(SKIN, 7, 8, 2, 1.4), box(SKIN, 9, 6, 1, 3), box(GREEN, 4, 8, 3, 1), poly(GREEN, 3, 0, 7, 0, 7, 2, 5, 2, 4, 5, 4, 10, 2, 11, 2, 3), box(BLACK, 6, 3, 1, 1.4)].join(""),
};
Object.assign(people, humans);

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

/**
 * A four-legged animal from the side with the proportions of a grown one: a small head, a long body, legs as long as the
 * trunk is deep. The far legs have the second colour. On a walk or a run each leg swings from its own joint; `hip` is the
 * row of the joints, `hind` and `fore` are the columns of the near legs, `legs` is their width.
 */
function animal({ fur, shade, trunk, head, tail = "", marks = "", hip, ground, hind = 1, fore = 7, legs = 1, far = 1, hoof, thigh = true }) {
  const leg = (x, color, swing) => moving("walk", "leg", x + legs / 2, hip, swing, box(color, x, hip - 1, legs, ground - hip + 1) + (hoof ? box(hoof, x, ground - 1.6, legs, 1.6) : ""));
  return [
    leg(hind + far, shade, -24), leg(fore - far, shade, 24), tail, poly(fur, ...trunk),
    leg(hind, fur, 24), leg(fore, fur, -24), thigh ? poly(fur, hind, hip - 4, hind + legs + 1, hip - 4, hind + legs + 1, hip - 1, hind + legs, hip + 1, hind, hip + 1) : "", head, marks,
  ].join("");
}
const eyeAt = (x, y) => box(BLACK, Math.floor(x), Math.round(y) + 1, 1, 1.2);
const animals = {
  wolf: animal({ fur: MID, shade: GREY, hip: 10, ground: 16, fore: 6, trunk: [1, 5, 3, 4, 6, 3, 7.6, 4, 7, 9, 6, 11, 4, 9, 2, 10, 1, 10], tail: poly(GREY, 1, 5, 2, 6, 1, 9, 1, 12, 0, 13, 0, 7), head: poly(MID, 5, 5, 6, 2, 6, 0, 7, 1, 7.6, 0, 8, 2, 10, 4, 10, 5.4, 8, 6, 7, 8) + box(BLACK, 9.2, 3.6, 0.8, 1), marks: poly(GREY, 1, 5, 3, 4, 5.6, 3, 5.6, 4.4, 2, 6) + eyeAt(7, 2.4) }),
  dog: animal({ fur: TAN, shade: DARK, hip: 10, ground: 16, fore: 6, trunk: [1, 5, 6, 4, 7, 5, 7, 10, 5, 10, 3, 9, 1, 10], tail: poly(TAN, 1, 6, 0, 3, 0, 0, 1, 2, 2, 5), head: poly(TAN, 5, 6, 6, 1, 8, 1, 8.4, 3, 10, 3.4, 10, 6, 7.4, 6.4, 7, 8), marks: poly(DARK, 6, 1, 7, 1, 7, 5, 6, 6, 5.4, 4) + eyeAt(7.4, 2.4) + box(BLACK, 9.2, 3.2, 0.8, 1.2) + box(DARK, 5.6, 7, 1.6, 0.9) }),
  fox: animal({ fur: ORANGE, shade: WHITE, hip: 10, ground: 15, hind: 3, fore: 7, far: 0.9, trunk: [3, 6, 7, 5, 8, 6, 8, 9, 7, 10, 5, 9, 3, 10], tail: poly(ORANGE, 3, 6, 4, 8, 3, 11, 1, 13, 0, 12, 0, 9, 1, 7) + poly(WHITE, 0, 9.4, 1, 10, 1.4, 12.6, 0.8, 13.4, 0, 12), head: poly(ORANGE, 6, 6, 6.4, 2, 6.4, 0, 7.4, 1, 8, 0, 8.4, 2, 10, 5, 10, 6, 8, 6, 7, 8), marks: poly(WHITE, 7.4, 5, 10, 5, 10, 6, 7.8, 7.4, 7, 9) + eyeAt(7.6, 3) + two(BLACK, 3, 13.4, 1, 1.6) }),
  cat: animal({ fur: ORANGE, shade: BROWN, hip: 10, ground: 16, fore: 6, trunk: [1, 6, 4, 5, 7, 6, 7, 10, 4, 10, 1, 11], tail: poly(ORANGE, 1, 7, 0, 4, 0, 0, 1, 0, 1, 4, 2, 6), head: poly(ORANGE, 6, 2, 6, 0, 7, 1, 8.6, 1, 9.6, 0, 9.6, 2, 10, 3, 10, 6, 9, 7, 7, 7, 6, 6), marks: two(BLACK, 3, 5, 0.6, 3) + box(BLACK, 4.7, 5, 0.6, 3) + eyeAt(7, 2) + box(WHITE, 8, 5, 2, 1.2) }),
  lion: animal({ fur: GOLD, shade: ORANGE, hip: 11, ground: 17, fore: 6, trunk: [1, 5, 6, 5, 7.4, 6, 7, 11, 3, 10, 1, 11], tail: poly(GOLD, 1, 5, 2, 6, 1, 7, 1, 11, 0, 11, 0, 6) + box(ORANGE, 0, 11, 1, 2.4), head: poly(ORANGE, 5, 3, 6, 0, 8, 0, 9, 1.4, 9, 8, 7, 10, 6, 10, 5, 7) + poly(GOLD, 7, 2, 9, 2, 10, 4, 10, 7, 9, 8, 7, 7), marks: eyeAt(8, 3) + box(BLACK, 9.2, 4.4, 0.8, 1) + box(BLACK, 8.6, 6.3, 1.4, 0.6) }),
  tiger: animal({ fur: ORANGE, shade: WHITE, hip: 10, ground: 16, fore: 6, trunk: [1, 4, 5, 5, 7, 4, 8, 6, 7, 10, 4, 10.4, 1, 10], tail: poly(ORANGE, 1, 5, 2, 6, 1, 8, 1, 10, 0, 12, 0, 6) + box(BLACK, 0, 9, 1, 0.9), head: poly(ORANGE, 6, 2.6, 6.4, 1, 7.4, 0.6, 8.6, 1.4, 10, 3.6, 10, 6, 8, 7.4, 6.6, 7), marks: poly(WHITE, 8, 4.8, 10, 4.6, 10, 6, 8, 7.4) + [2, 4].map((x) => bar(BLACK, x, 4, x, 8)).join("") + box(BLACK, 1, 9, 1, 1) + box(BLACK, 6, 4, 1, 2.4) + eyeAt(8, 3) + poly(WHITE, 3, 9.4, 5, 9.4, 5, 10.4, 3, 10.4) }),
  bear: animal({ fur: BROWN, shade: DARK, hip: 11, ground: 17, hind: 0, fore: 5.4, legs: 2, far: 1.2, trunk: [0, 6, 1, 3, 4, 3, 6, 1, 8, 3, 8, 8, 7, 12, 3, 12, 0, 12], head: poly(BROWN, 6, 3, 6.6, 2, 6.6, 0.6, 7.6, 0.6, 8, 2, 9, 4, 10, 5, 10, 7.4, 8, 8, 6, 9), marks: box(DARK, 8, 5, 2, 2) + box(BLACK, 9, 4, 1, 1.2) + eyeAt(7, 3) + box(BLACK, 8, 7, 2, 0.9) + box(DARK, 6, 1, 1, 1) }),
  panda: animal({ fur: WHITE, shade: GREY, hip: 11, ground: 17, hind: 0, fore: 5.4, legs: 2, far: 1.2, trunk: [0, 7, 1, 4, 4, 3, 7, 4, 8, 8, 7, 12, 3, 12, 0, 12], head: poly(WHITE, 6, 3, 7, 1, 9, 1, 10, 4, 10, 7, 8, 8.4, 6, 8), marks: poly(GREY, 4, 3, 6, 4, 7, 9, 7.4, 17, 5.4, 17, 5, 9) + box(GREY, 0, 11, 2, 6) + box(GREY, 6, 0, 1.4, 2.4) + box(GREY, 8.6, 0, 1.2, 1.8) + box(GREY, 7.6, 3, 1.4, 2) + box(BLACK, 9.3, 4.6, 0.7, 1) }),
  horse: animal({ fur: BROWN, shade: DARK, hip: 11, ground: 19, fore: 6, trunk: [1, 7, 3, 6, 5, 7, 7, 6, 7, 11, 5, 11.4, 3, 11, 1, 12], tail: poly(DARK, 1, 7, 2, 8, 1, 11, 1, 14, 0, 15, 0, 8), head: poly(BROWN, 5, 8, 6, 2, 7, 0, 8, 1.4, 10, 5, 10, 7, 9, 7.4, 8, 5.4, 7.4, 9), marks: poly(DARK, 4.6, 7, 5.4, 2, 7, 0, 6.8, 2, 6, 7) + eyeAt(7.6, 2.4), hoof: BLACK }),
  cow: animal({ fur: WHITE, shade: GREY, hip: 11, ground: 17, fore: 6, trunk: [1, 4, 7, 4, 7.6, 7, 7, 11, 5, 12, 1, 11], tail: box(WHITE, 0, 5, 0.9, 6) + box(GREY, 0, 11, 0.9, 2), head: poly(WHITE, 6.4, 5, 7, 2, 9, 2, 10, 5, 10, 8, 8.4, 8, 7, 7), marks: poly(GREY, 1, 4, 3, 4, 3, 8, 1.6, 9, 1, 7) + poly(GREY, 4, 6, 6, 5, 6, 9, 4.4, 9) + box(SKIN, 2.4, 11, 2, 1.6) + box(SKIN, 9, 5.6, 1, 2.4) + poly(STEEL, 7, 2, 7, 0, 7.8, 0, 8, 2) + box(GREY, 6, 2.6, 1, 1.4) + eyeAt(8, 3.4) }),
  sheep: animal({ fur: WHITE, shade: GREY, hip: 11, ground: 16, fore: 6, thigh: false, trunk: [0, 7, 1, 4, 2, 3, 3, 3.6, 4, 2.6, 5, 3.4, 6, 2.6, 7.6, 4, 8, 7, 7, 11, 5, 12, 4, 11.4, 3, 12, 1, 11], head: poly(GREY, 7, 3, 8, 2, 9, 2.4, 10, 5, 10, 7, 9, 7.6, 7.6, 6.4) + poly(GREY, 6, 3, 7.4, 3, 7.4, 4.4, 6, 5) + poly(WHITE, 6.6, 2.4, 7, 1, 8.4, 1, 8.6, 2.6), marks: box(WHITE, 8, 3.4, 0.9, 1) + box(GREY, 1, 12, 1, 4) + box(GREY, 6, 12, 1, 4) + box(BLACK, 2, 6, 1, 0.8) + box(BLACK, 4, 8, 1, 0.8) }),
  elephant: animal({ fur: "#a0a0a0", shade: GREY, hip: 12, ground: 18, hind: 0, fore: 5, legs: 2, far: 1.1, trunk: [0, 6, 1, 3, 4, 2, 7, 3, 7, 13, 3, 12, 0, 13], tail: "", head: poly("#a0a0a0", 5, 3, 6, 1, 8, 1, 10, 4, 10, 17, 9, 18, 8, 18, 8, 17, 9, 16, 9, 9, 6, 9), marks: poly(BLACK, 3, 3, 6, 3, 7, 5, 6, 10, 4, 9) + poly("#a0a0a0", 4, 4, 5.6, 4, 6, 6, 5.4, 8.6, 4, 8) + eyeAt(8, 3) + box(BLACK, 8, 9, 1, 8) + box(WHITE, 8, 9, 1, 3) }),
  pig: animal({ fur: "#ee99aa", shade: RED, hip: 11, ground: 15, fore: 6, trunk: [0, 6, 1, 3, 4, 2, 7, 3, 8, 6, 7, 11, 5, 12, 1, 11], head: poly("#ee99aa", 6, 4, 7, 2, 8.6, 3, 10, 5, 10, 8, 8, 8.4, 6.4, 9), marks: poly(RED, 6.4, 3, 7, 1, 8, 3, 7.4, 5) + box(RED, 9.2, 5, 0.8, 2.6) + eyeAt(8, 4) + box("#ee99aa", 0, 3, 0.8, 2) }),
  goat: animal({ fur: WHITE, shade: MID, hip: 10, ground: 17, fore: 6, trunk: [1, 6, 6, 6, 7, 5, 7.4, 8, 7, 11, 4, 10.4, 1, 11], tail: poly(WHITE, 1, 7, 0, 4, 1, 4, 2, 6), head: poly(WHITE, 6, 7, 6.4, 3, 8, 3, 10, 5, 10, 6.6, 8.4, 7, 7.4, 9), marks: poly(MID, 7, 3, 6.6, 1.4, 5, 1.4, 4.4, 3, 4, 2, 5, 0, 7, 0, 8, 3) + poly(MID, 8, 7, 9, 7, 8.6, 10, 8, 9) + eyeAt(7.7, 4) }),
  deer: animal({ fur: ORANGE, shade: WHITE, hip: 12, ground: 19, fore: 6, trunk: [1, 8, 5, 8, 7, 7, 7, 12, 4, 11.4, 1, 12], tail: box(WHITE, 0, 7, 1, 2.4), head: poly(ORANGE, 5, 9, 6, 5, 7, 4, 8, 4, 10, 6, 10, 7.4, 8, 7.6, 7, 11), marks: box(WHITE, 5, 0, 1, 4) + box(WHITE, 4, 0, 1, 2.2) + box(WHITE, 7, 0, 1, 4) + box(WHITE, 8, 1, 1, 1.2) + box(WHITE, 9, 0, 1, 2.2) + box(WHITE, 5, 3, 3, 1.4) + eyeAt(7, 5) + box(WHITE, 2, 9, 1, 1) + box(WHITE, 4, 9, 1, 1) }),
};
animals.polarBear = animals.bear.replaceAll(BROWN, WHITE).replaceAll(DARK, STEEL).replaceAll(TAN, STEEL);
animals.unicorn = animals.horse.replaceAll(BROWN, WHITE).replaceAll(DARK, "#ff88aa") + poly("#ff88aa", 7.2, 1.4, 9.4, 0, 10, 0, 8, 2.4);
animals.donkey = animals.horse.replaceAll(BROWN, MID).replaceAll(DARK, GREY) + two(MID, 5.6, 0, 0, 0) + poly(MID, 6, 2, 5.4, 0, 6.2, 0, 7.4, 2);
animals.zebra = animals.horse.replaceAll(BROWN, WHITE).replaceAll(DARK, GREY) + [1.6, 3, 4.4].map((x) => box(BLACK, x, 6.6, 0.6, 4)).join("") + box(BLACK, 5.6, 5, 1.4, 0.7) + box(BLACK, 5.6, 7.4, 1.4, 0.7);
animals.leopard = animals.tiger.replaceAll(ORANGE, GOLD).replaceAll(WHITE, ORANGE).replace(/<path fill="#222222"[^>]*d="M(?:8|16) 8L[^>]*>/g, "") + [[2, 5], [3, 7], [4, 5], [5, 7], [1, 7], [6, 5]].map(([x, y]) => box(BLACK, x, y, 0.8, 1)).join("");

// Things ---------------------------------------------------------------------------------------------------------------

const things = {
  fryingPan: [poly("#7b7b7b", 0, 10, 1, 8, 6, 8, 7, 10, 7, 15, 6, 17, 1, 17, 0, 15), poly(BLACK, 1, 11, 2, 10, 5, 10, 6, 11, 6, 14, 5, 15, 2, 15, 1, 14), box("#7b7b7b", 2, 11, 1, 2), box(BROWN, 7, 11, 3, 3)].join(""),
  pepperMill: [box("#aa6633", 4, 1, 2, 2), poly("#aa6633", 3, 3, 7, 3, 8, 4, 8, 6, 7, 7, 3, 7, 2, 6, 2, 4), box(STEEL, 3, 7, 4, 1.2), poly("#aa6633", 3, 9, 7, 9, 7, 12, 8, 15, 8, 19, 2, 19, 2, 15, 3, 12), box(STEEL, 4, 0, 2, 1), box(BLACK, 2, 15, 6, 1)].join(""),
  claw: [box(BROWN, 3, 0, 4, 5), poly(BROWN, 3, 3, 7, 3, 10, 7, 10, 11, 8, 11, 7, 8, 3, 8, 2, 11, 0, 11, 0, 7), box(BROWN, 4, 7, 2, 5), poly(WHITE, 0, 11, 2, 11, 2, 15, 1, 17, 0, 17), poly(WHITE, 4, 12, 6, 12, 6, 16, 5, 19, 4, 19), poly(WHITE, 8, 11, 10, 11, 10, 17, 9, 17, 8, 15)].join(""),
  house: [poly(WHITE, 1, 8, 9, 8, 9, 19, 1, 19), poly(RED, 4, 0, 6, 0, 10, 7, 10, 9, 0, 9, 0, 7), box(RED, 7, 0, 2, 5), box(BLACK, 1, 9, 8, 1), box(BLACK, 2, 12, 2, 7), box(BLACK, 6, 12, 2, 3)].join(""),
  egg: [poly(WHITE, 4, 0, 6, 0, 7, 3, 8, 7, 8, 13, 6, 17, 4, 17, 2, 13, 2, 7, 3, 3), poly("#d4d4d4", 7, 6, 8, 8, 8, 13, 6, 17, 5, 17, 7, 12)].join(""),
  axe: [box(BROWN, 4, 0, 2, 19), poly(STEEL, 6, 1, 8, 1, 10, 0, 10, 10, 8, 8, 6, 8), poly(STEEL, 2, 2, 4, 2, 4, 7, 2, 7)].join(""),
  bow: [poly(BROWN, 3, 0, 5, 0, 8, 4, 9, 9.5, 8, 15, 5, 19, 3, 19, 3, 17, 5, 17, 6.6, 13, 7, 9.5, 6.6, 6, 5, 2, 3, 2), box(WHITE, 2, 1, 1, 17), box(WHITE, 0, 9, 10, 1), poly(WHITE, 8, 7, 10, 9, 10, 10, 8, 12)].join(""),
  potion: [box(WHITE, 4, 0, 2, 7), box(WHITE, 3, 2, 4, 1), poly(RED, 4, 6, 6, 6, 9, 9, 10, 13, 9, 17, 7, 19, 3, 19, 1, 17, 0, 13, 1, 9), box(WHITE, 2, 11, 1, 3)].join(""),
  torch: [poly(GOLD, 5, 0, 6, 3, 7, 5, 8, 3, 8, 9, 7, 11, 3, 11, 2, 9, 2, 4, 3, 6, 4, 4), box(BROWN, 4, 7, 2, 4), box(BROWN, 3, 10, 4, 2), box(BROWN, 4, 12, 2, 7)].join(""),
  bee: [poly(WHITE, 1, 0, 4, 0, 6, 3, 6, 7, 3, 7, 1, 4), poly(WHITE, 6, 1, 8, 1, 8, 5, 6, 7), poly(GOLD, 0, 11, 1, 8, 3, 7, 8, 7, 10, 9, 10, 14, 8, 17, 3, 17, 1, 15), box(BLACK, 2, 7, 1, 10), box(BLACK, 5, 7, 1, 10), box(BLACK, 8, 10, 1, 2)].join(""),
  turtle: [poly(GREEN, 7, 9, 8, 5, 9, 4, 10, 5, 10, 8, 9, 9, 8, 12), box(BLACK, 9, 5, 0.9, 1), moving("walk", "leg", 2, 12, 24, poly(GREEN, 1, 11, 3, 11, 3, 15, 1, 15)), moving("walk", "leg", 6.6, 12, -24, poly(GREEN, 5.6, 11, 7.6, 11, 7.6, 15, 5.6, 15)), poly(GREEN, 0, 12, 1, 10, 1, 12), poly(BROWN, 0.6, 11, 1, 6, 3, 3, 5, 3, 7, 6, 7.6, 11), box(GREEN, 0.6, 11, 7.4, 1.4), poly(BLACK, 3, 5, 5, 5, 5.6, 8, 4, 10, 2.4, 8), poly(BROWN, 3.4, 5.8, 4.6, 5.8, 5, 8, 4, 9, 3, 8)].join(""),
  rabbit: [box(WHITE, 2, 0, 2, 8), box(WHITE, 6, 0, 2, 8), box("#ff99aa", 3, 2, 1, 5), box("#ff99aa", 6, 2, 1, 5), poly(WHITE, 1, 8, 2, 7, 8, 7, 9, 8, 9, 12, 8, 13, 2, 13, 1, 12), box(BLACK, 3, 8.6, 1, 2), box(BLACK, 6, 8.6, 1, 2), box("#ff99aa", 4, 11, 2, 1), poly(WHITE, 2, 13, 8, 13, 9, 15, 9, 19, 1, 19, 1, 15), box(BLACK, 3, 13, 4, 0.8), box(BLACK, 4.5, 17, 1, 2)].join(""),
  banana: [poly(GOLD, 7, 0, 9, 0, 9, 3, 10, 7, 9, 13, 6, 17, 2, 19, 0, 18, 0, 16, 3, 14, 6, 10, 7, 5), box(BROWN, 7, 0, 2, 2), box(BROWN, 0, 16, 1, 2)].join(""),
  bomb: [poly(GREY, 3, 6, 7, 6, 9, 9, 9, 15, 7, 19, 3, 19, 1, 15, 1, 9), box(GREY, 4, 4, 2, 3), box(WHITE, 3, 9, 1, 3), box(WHITE, 5, 2, 1, 2), box(WHITE, 6, 1, 2, 1), box(WHITE, 8, 0, 2, 3)].join(""),
  moth: [poly("#b2b2b2", 4, 7, 2, 2, 0, 3, 0, 9, 2, 11, 4, 10), poly("#b2b2b2", 6, 7, 8, 2, 10, 3, 10, 9, 8, 11, 6, 10), poly("#b2b2b2", 4, 11, 1, 12, 1, 16, 3, 18, 4, 15), poly("#b2b2b2", 6, 11, 9, 12, 9, 16, 7, 18, 6, 15), box(BROWN, 1, 5, 1, 3), box(BROWN, 8, 5, 1, 3), box(BROWN, 2, 13, 1, 2), box(BROWN, 7, 13, 1, 2), box(BROWN, 4, 4, 2, 13), box(BROWN, 3, 0, 1, 3), box(BROWN, 6, 0, 1, 3)].join(""),
  windmill: [sym(WHITE, 5, 6, 3, 7, 2, 19, 5, 19), sym(BROWN, 5, 3, 3, 7, 5, 7), box(BLACK, 4, 15, 2, 4), moving("spin", "turn", 5, 7, 90, box(BROWN, 4.5, 0, 1, 14) + box(BROWN, 1.5, 6, 7, 2) + box(BROWN, 5, 0, 1, 5) + box(BROWN, 4, 9, 1, 5) + box(BROWN, 1.5, 5, 2.5, 1) + box(BROWN, 6, 8, 2.5, 1)), box(WHITE, 0, 18, 10, 1)].join(""),
  // Animals of other builds
  bat: [sym(MID, 5, 3, 4, 2, 4, 0, 3, 0, 3, 4, 2, 2, 0, 1, 0, 10, 1, 7, 2, 10, 3, 7, 4, 11, 5, 12), two(WHITE, 4, 3, 1, 1.2), two(BLACK, 2, 3, 1, 3)].join(""),
  ant: [bar(RED, 8, 6, 9.2, 0, 0.8), bar(RED, 4, 11, 2, 19), bar(RED, 5, 11, 5, 19), bar(RED, 5.6, 11, 8, 19), disc(RED, 2.2, 9, 2.2), box(BLACK, 4, 9, 0.6, 4), disc(RED, 5.6, 10.4, 1.3), disc(RED, 8.2, 8, 1.7), box(WHITE, 8.4, 6.4, 1, 1.8)].join(""),
  spider: [...[[7, 0, 2], [10, 0, 9], [12, 0, 15], [13, 2, 19]].map(([y, x, to]) => bar(MID, 3, y, x, to) + bar(MID, 6, y, 9 - x, to)), disc(MID, 5, 12, 2), disc(MID, 5, 7, 1.2), two(RED, 4, 6, 1, 1.2), sym(RED, 4, 11, 4, 14)].join(""),
  scorpion: [poly(ORANGE, 0, 11, 0, 4, 1, 1, 3, 0, 6, 1, 7, 4, 6, 8, 5, 4, 3, 3, 2, 5, 2, 11), poly(ORANGE, 0, 10, 5, 11, 7, 12, 7, 15, 1, 15), box(ORANGE, 7, 13, 1, 1), poly(ORANGE, 7, 11, 8, 9, 10, 9, 9, 11, 10, 12, 10, 15, 8, 15), ...[1, 3, 5].map((x) => box(ORANGE, x, 15, 1, 3)), box(BLACK, 2, 12, 1, 2), box(BLACK, 4, 12, 1, 2), box(BLACK, 0, 7, 2, 1)].join(""),
  ladybug: [round(GREY, 3, 0, 4, 5), two(WHITE, 3, 2, 1, 1.2), disc(RED, 5, 11, 4.1), box(BLACK, 4, 5, 2, 15), two(BLACK, 2, 7, 1, 2), two(BLACK, 1, 11, 1, 2), two(BLACK, 3, 14, 1, 2), two(RED, 0, 8, 1, 5)].join(""),
  fly: [poly(WHITE, 4, 7, 2, 5, 0, 10, 0, 16, 2, 17, 4, 11), poly(WHITE, 6, 7, 8, 5, 10, 10, 10, 16, 8, 17, 6, 11), sym(GREY, 4, 3, 3, 6, 3, 11, 4, 18, 5, 19), two(RED, 2, 0, 2, 4), box(GREY, 4, 1, 2, 4), box(BLACK, 3, 11, 4, 0.9), box(BLACK, 3.4, 14, 3.2, 0.9)].join(""),
  owl: [sym(BROWN, 5, 2, 3, 2, 1, 0, 1, 4, 0, 7, 0, 15, 2, 19, 5, 19), two(WHITE, 1, 4, 3, 5), two(BLACK, 2, 5, 1, 3), sym(WHITE, 5, 11, 3, 11, 3, 15, 5, 17), poly(BLACK, 4, 7, 6, 7, 5, 10), two(BLACK, 1.8, 11, 0.7, 6), two(BLACK, 4, 13, 0.9, 1)].join(""),
  rooster: [poly(RED, 0, 3, 2, 2, 3, 6, 3, 12, 1, 12, 0, 8), poly(WHITE, 2, 8, 5, 9, 6, 3, 9, 3, 9, 9, 8, 14, 6, 16, 3, 16, 1, 12), poly(RED, 6, 3, 6, 0, 7, 1, 7.6, 0, 8.4, 1, 9, 0, 9, 3), box(RED, 8, 7, 1, 3), box(RED, 9, 5, 1, 2), box(BLACK, 7, 4, 1, 1.6), poly(BLACK, 3, 10, 6, 11, 5, 13, 3, 12), two(RED, 3, 16, 1, 3), box(RED, 5, 16, 1, 3)].join(""),
  eagle: [sym(BROWN, 4, 5, 3, 3, 1, 0, 0, 0, 0, 7, 1, 10, 3, 13, 4, 15), sym(WHITE, 4, 14, 3, 19, 5, 19), round(WHITE, 3, 1, 4, 6), box(GOLD, 6, 4, 2, 2), box(BLACK, 5, 3, 1, 1.4), two(BLACK, 1, 4, 0.9, 4), two(BLACK, 2.4, 6, 0.8, 5)].join(""),
  crocodile: [poly(GREEN, 0, 3, 1, 5, 2, 8, 6, 8, 6, 15, 2, 15, 0, 9), poly(GREEN, 5, 12, 10, 13, 10, 15, 5, 16), box(WHITE, 6, 11.4, 4, 1.8), moving("open", "turn", 5.6, 12, -24, poly(GREEN, 5, 7, 6, 5, 7, 5, 7, 8, 10, 9, 10, 11.4, 5, 12) + box(BLACK, 6, 6.4, 0.9, 1.3) + box(WHITE, 7, 11, 0.8, 1) + box(WHITE, 8.8, 11, 0.8, 1)), box(GREEN, 1, 14, 1.6, 5), box(GREEN, 4, 14, 1.6, 5), two(BLACK, 2, 9.6, 1, 1.2), box(BLACK, 4, 9.6, 1, 1.2)].join(""),
  giraffe: [poly(GOLD, 1, 10, 4, 9, 6, 2, 8, 2, 7, 13, 1, 14), poly(GOLD, 6, 1, 8, 0, 10, 3, 10, 5, 7, 5), box(GOLD, 6, 0, 0.9, 2), ...[1, 2.6, 4.4, 6].map((x) => box(GOLD, x, 13, 1, 6)), box(GOLD, 0, 10, 1, 4), box(BLACK, 8, 2, 0.9, 1.2), box(BROWN, 6, 4, 1, 2), box(BROWN, 6, 8, 1, 2), box(BROWN, 2, 10, 1, 2), box(BROWN, 4, 11, 1, 2)].join(""),
  kangaroo: [poly(ORANGE, 0, 18, 0, 16, 2, 14, 2, 10, 4, 7, 6, 6, 6, 3, 5, 0, 6, 0, 7, 2, 7, 0, 8, 0, 8, 3, 10, 5, 10, 7, 8, 7, 7, 10, 7, 14, 8, 17, 9, 17, 9, 19, 5, 19, 4, 17, 2, 18), poly(TAN, 6, 8, 7, 9, 7, 13, 5, 15, 5, 11), box(BLACK, 8, 4, 0.9, 1.3), poly(ORANGE, 6, 9, 9, 11, 9, 12, 6, 11)].join(""),
  penguin: [sym(GREY, 5, 0, 3, 0, 2, 2, 2, 6, 0, 10, 0, 14, 2, 12, 2, 16, 3, 18, 5, 18), sym(WHITE, 5, 8, 3, 8, 3, 15, 4, 17, 5, 17), two(WHITE, 3, 2, 1, 3), box(ORANGE, 4, 5, 2, 2), two(ORANGE, 2, 17, 2, 2)].join(""),
  snail: [poly(TAN, 0, 19, 1, 16, 7, 16, 7, 10, 8, 8, 10, 8, 10, 12, 9, 17, 8, 19), box(TAN, 7.4, 3, 0.8, 6), box(TAN, 9.2, 4, 0.8, 5), disc(BROWN, 4, 9.4, 3.8), disc(BLACK, 4, 9.4, 2.7), disc(BROWN, 4, 9.4, 1.9), box(BLACK, 4, 8, 1, 2.4), box(BROWN, 5, 7, 2, 1.6)].join(""),
  duck: [poly(GOLD, 5, 0, 7, 0, 8, 2, 8, 7, 7, 9, 9, 12, 8, 17, 6, 19, 2, 19, 0, 15, 0, 9, 2, 11, 5, 11, 5, 7, 4, 5, 4, 2), poly(ORANGE, 8, 4, 10, 4, 10, 6, 8, 7), box(BLACK, 6, 3, 1, 2), poly(BLACK, 3, 13, 6, 13, 5, 16, 4, 16)].join(""),
  dragon: [poly(RED, 4, 9, 1, 7, 0, 3, 2, 0, 3, 3, 4, 0, 5, 4, 5, 9), box(BLACK, 2, 3, 1, 4), poly(GREEN, 0, 14, 1, 15, 2, 12, 4, 9, 6, 9, 6, 4, 7, 2, 9, 3, 10, 5, 10, 7, 8, 7, 8, 11, 7, 15, 4, 16, 1, 18, 0, 17), box(GREEN, 6, 0, 1, 3), eyeAt(8, 4), box(GREEN, 3, 15, 2, 4), box(GREEN, 6, 14, 2, 5), box(RED, 7, 9, 1, 5), box(RED, 9, 7, 1, 1)].join(""),
  hydra: [poly(GREEN, 1, 19, 1, 15, 3, 12, 1, 9, 1, 5, 0, 5, 0, 2, 3, 2, 3, 8, 4, 10, 4, 3, 3.6, 0, 6.4, 0, 6, 3, 6, 10, 7, 8, 7, 2, 10, 2, 10, 5, 9, 5, 9, 9, 7, 12, 9, 15, 9, 19), box(GOLD, 1, 3, 1, 1.4), box(GOLD, 4.5, 1, 1, 1.4), box(GOLD, 8, 3, 1, 1.4), sym(GOLD, 4, 13, 4, 18)].join(""),
  shark: [poly(MID, 0, 3, 1, 5, 2, 9, 4, 7, 5, 2, 6, 2, 7, 7, 9, 8, 10, 11, 9, 13, 6, 14, 2, 13, 1, 17, 0, 18, 1, 11), poly(WHITE, 3, 13, 9, 12, 8, 14, 6, 15, 4, 15), box(BLACK, 7.4, 9, 0.9, 1.4), box(BLACK, 7, 12, 3, 0.8), box(BLACK, 5.4, 9, 0.6, 3), poly(MID, 4, 14, 6, 14, 5, 18, 4, 18)].join(""),
  crab: [poly(RED, 0, 7, 0, 2, 2, 0, 2, 3, 3, 3, 3, 6, 2, 8, 2, 11, 1, 11), poly(RED, 10, 7, 10, 2, 8, 0, 8, 3, 7, 3, 7, 6, 8, 8, 8, 11, 9, 11), sym(RED, 5, 8, 2, 8, 1, 11, 2, 15, 5, 16), two(WHITE, 3.4, 5, 1, 3), two(BLACK, 3.4, 5, 0.9, 1), two(BLACK, 4, 12, 0.9, 1), ...[[1, 13, 0, 17], [2, 14, 1.4, 19]].map(([x, y, tx, ty]) => bar(RED, x, y, tx, ty) + bar(RED, 9 - x, y, 9 - tx, ty))].join(""),
  octopus: [sym(PURPLE, 5, 0, 3, 0, 1, 3, 1, 8, 2, 10, 0, 13, 0, 17, 1, 17, 1, 14, 2.6, 13, 2, 19, 3.4, 19, 4, 14, 5, 14), two(PURPLE, 4, 13, 0.9, 5), two(WHITE, 2, 4, 2, 4), two(BLACK, 3, 5, 1, 2.4), box(BLACK, 4, 10, 2, 0.9)].join(""),
  whale: [poly(BLUE, 0, 4, 1, 6, 2, 5, 2, 8, 1, 10, 3, 12, 4, 8, 7, 7, 9, 8, 10, 11, 10, 15, 8, 18, 4, 19, 1, 16, 0, 9), poly(WHITE, 4, 16, 10, 14, 9, 17, 7, 19, 4, 19), box(WHITE, 6.5, 2, 1, 5), poly(WHITE, 5, 0, 6, 0, 7, 2, 8, 0, 9, 0, 9, 2, 8, 3, 6, 3, 5, 2), box(BLACK, 8, 11, 1, 1.6)].join(""),
  dolphin: [poly(MID, 0, 17, 0, 13, 1, 9, 3, 5, 4, 4, 4, 0, 6, 3, 8, 4, 9, 7, 10, 9, 10, 10, 8, 10, 5, 11, 3, 14, 4, 17, 3, 18, 2, 16, 1, 18), poly(WHITE, 8, 10, 4.6, 11, 3, 13.4, 3, 11, 5, 8, 7, 8), box(BLACK, 7, 6, 0.9, 1.4), poly(MID, 5, 10, 7, 10, 6, 14, 5, 14)].join(""),
  seaTurtle: [poly(GREEN, 2, 6, 0, 1, 3, 2, 5, 6), poly(GREEN, 8, 6, 10, 1, 7, 2, 5, 6), two(GREEN, 1, 15, 2, 3), round(GREEN, 4, 0, 2, 5), disc(BROWN, 5, 11, 3.6), box(GREEN, 4, 9, 2, 4), box(BLACK, 4.6, 4, 0.8, 4), box(BLACK, 4.6, 14, 0.8, 4), two(BLACK, 1.6, 10.6, 2, 0.9), two(BLACK, 4, 1.4, 0.7, 1), box(GREEN, 4.5, 17.6, 1, 1.4)].join(""),
  lobster: [poly(RED, 0, 6, 0, 1, 1, 0, 1, 3, 2, 3, 2, 0, 3, 2, 3, 6, 2, 8, 4, 8, 4, 10, 1, 10), poly(RED, 10, 6, 10, 1, 9, 0, 9, 3, 8, 3, 8, 0, 7, 2, 7, 6, 8, 8, 6, 8, 6, 10, 9, 10), sym(RED, 4, 5, 3, 8, 3, 15, 2, 17, 2, 19, 5, 19), two(WHITE, 4, 6, 0.8, 1.5), ...[11, 13, 15.4].map((y) => box(BLACK, 3, y, 4, 0.8)), two(RED, 1, 12, 2, 1), two(RED, 1, 14.4, 2, 1), box(BLACK, 4.7, 17, 0.6, 2)].join(""),
  squid: [sym(SKIN, 5, 0, 2, 4, 1, 7, 3, 7, 3, 11, 2, 13, 5, 13), two(WHITE, 3, 9, 1.4, 2.6), two(BLACK, 3.6, 9.6, 0.8, 1.5), two(SKIN, 4, 13, 0.9, 6), two(SKIN, 2.4, 13, 0.9, 5), two(SKIN, 0, 13, 0.9, 5), two(SKIN, 0, 12, 3, 1.4)].join(""),
  seahorse: [poly(GOLD, 3, 0, 6, 0, 7, 3, 10, 4, 10, 6, 7, 6, 6, 8, 7, 11, 6, 14, 4, 15, 4, 17, 5, 17, 5, 16, 6, 16, 6, 19, 3, 19, 2, 17, 2, 14, 4, 12, 3, 9, 3, 5), poly(ORANGE, 3, 7, 1, 7, 1, 12, 3, 11), eyeAt(6, 3), box(BLACK, 5, 9, 2, 1), box(BLACK, 4, 12, 2, 1), box(GOLD, 2, 1, 1, 2)].join(""),
  starfish: [sym(ORANGE, 5, 0, 4, 2, 3.4, 7, 0, 7, 0, 9, 2.4, 12, 1, 17, 1, 19, 3, 18, 5, 15), box(GOLD, 4.5, 4, 1, 1.6), two(GOLD, 2, 8, 1, 1.4), two(GOLD, 2.4, 14, 1, 1.6), box(GOLD, 4.5, 9, 1, 2)].join(""),
  shell: [disc(SKIN, 4.7, 8.6, 4.5), poly(WHITE, 5, 13, 9, 9, 10, 13, 8, 18, 4, 18), disc(BLACK, 4.4, 8.2, 3.1), disc(SKIN, 4.4, 8.2, 2.6), disc(BLACK, 4.6, 8.6, 1.5), disc(SKIN, 4.6, 8.6, 1), poly(SKIN, 4, 11, 7, 11, 6, 14, 3, 14), box(BLACK, 6, 14, 2, 1)].join(""),
  coral: [box(SKIN, 4, 4, 2, 15), box(SKIN, 1, 8, 2, 5), box(SKIN, 1, 11, 4, 2), box(SKIN, 7, 5, 2, 6), box(SKIN, 5, 9, 4, 2), box(SKIN, 0, 5, 1.4, 4), box(SKIN, 2.6, 6, 1, 3), box(SKIN, 3.4, 1, 1.4, 4), box(SKIN, 5.4, 0, 1.4, 5), box(SKIN, 8.6, 2, 1.4, 4), box(MID, 1, 17, 8, 2)].join(""),
  seal: [poly(MID, 0, 12, 1, 15, 4, 12, 5, 7, 6, 3, 8, 3, 10, 5, 10, 7, 9, 8, 9, 13, 10, 17, 10, 19, 7, 19, 7, 17, 3, 19, 0, 19, 0, 17, 1, 17), poly(STEEL, 8, 8, 9, 9, 8, 16, 6, 16, 6, 12), box(BLACK, 8, 4, 0.9, 1.4), box(BLACK, 9.2, 5, 0.8, 1)].join(""),
  // Weapons
  sword: [poly(STEEL, 4, 1, 4.6, 0, 5.4, 0, 6, 1, 6, 12, 4, 12), box(GOLD, 1, 12, 8, 2), two(GOLD, 1, 11, 1, 1), box(GOLD, 4, 14, 2, 3), box(BLACK, 4, 15, 2, 0.9), box(GOLD, 4, 17, 2, 2)].join(""),
  dagger: [poly(STEEL, 4, 0, 5, 0, 7, 4, 7, 9, 6, 11, 4, 11), box(GOLD, 2, 11, 6, 2), box(BROWN, 4, 13, 2, 4), box(GOLD, 4, 17, 2, 2)].join(""),
  arrow: [box(BROWN, 1, 5, 6, 2), poly(STEEL, 6, 0, 10, 6, 6, 12), poly(WHITE, 0, 1, 2, 1, 3, 5, 1, 5), poly(WHITE, 0, 11, 2, 11, 3, 7, 1, 7)].join(""),
  spear: [bar(BROWN, 0, 19, 6, 6, 1.4), poly(STEEL, 10, 0, 9, 7, 7, 8, 5, 5, 6, 3), poly(WHITE, 9, 1, 7, 6, 6, 5)].join(""),
  mace: [box(BROWN, 4, 9, 2, 10), box(STEEL, 4, 0, 2, 10), box(STEEL, 2, 4, 6, 2), two(STEEL, 2, 1, 1, 2), two(STEEL, 2, 7, 1, 2), disc(STEEL, 5, 5, 2), box(WHITE, 4, 3, 1, 2), box(BLACK, 4, 12, 2, 1), box(BLACK, 4, 15, 2, 1)].join(""),
  dynamite: [...[1, 4, 7].map((x) => box(RED, x, 6, 2, 13)), box(BLACK, 1, 11, 8, 2), box(RED, 3, 12, 0.1, 1), box(WHITE, 4, 3, 1, 3), box(WHITE, 5, 2, 2, 1), box(GOLD, 7, 0, 2, 3)].join(""),
  cannon: [poly(MID, 0, 7, 1, 5, 8, 0, 10, 2, 10, 5, 3, 12, 1, 12), poly(BLACK, 7, 1, 8, 0, 10, 5, 9, 6), poly(BROWN, 0, 19, 0, 17, 3, 13, 5, 13, 3, 19), moving("spin", "turn", 6, 13.5, 360, disc(BLACK, 6, 13.5, 2.9) + disc(BROWN, 6, 13.5, 2.5) + box(BLACK, 5.5, 12.5, 1, 4))].join(""),
  catapult: [box(BROWN, 0, 13, 10, 2), poly(BROWN, 5, 7, 6, 7, 8, 13, 7, 13, 5.5, 9, 4, 13, 3, 13), moving("strike", "turn", 5, 13, 82, poly(ORANGE, 4.6, 13, 5.6, 12, 2, 5, 1, 6) + poly(ORANGE, 0, 5, 1, 7, 3, 5, 2, 3) + disc(STEEL, 1.3, 3.4, 1.3)), wheel(STEEL, 2), wheel(STEEL, 8)].join(""),
  crossbow: [poly(STEEL, 0, 6, 2, 2, 4, 1, 6, 1, 8, 2, 10, 6, 10, 8, 8, 5, 6, 4, 4, 4, 2, 5, 0, 8), poly(WHITE, 0, 7, 5, 11, 10, 7, 10, 8, 5, 12.4, 0, 8), box(BROWN, 4, 2, 2, 15), box(STEEL, 4.5, 0, 1, 11), round(BROWN, 3, 14, 4, 5), box(BLACK, 4.5, 15, 1, 2)].join(""),
  gun: [box(STEEL, 1, 3, 9, 5), box(STEEL, 8, 2, 1, 2), box(BLACK, 2, 6, 7, 0.8), box(BLACK, 2, 3.6, 1, 2), poly(BROWN, 0, 8, 4, 8, 3, 17, 0, 17), poly(STEEL, 4, 8, 7, 8, 7, 11, 6, 12, 4, 12), box(BLACK, 4, 8.4, 2, 2)].join(""),
  rifle: [poly(BROWN, 0, 6, 3, 4, 7, 4, 7, 6, 4, 6, 3, 8, 1, 11, 0, 11), box(STEEL, 3, 2, 7, 2), box(STEEL, 4, 0, 3, 1.4), box(STEEL, 9, 1, 1, 2), box(STEEL, 4, 6, 1, 3)].join(""),
  grenade: [round(GREEN, 1, 6, 8, 13, 1, 2), box(STEEL, 4, 3, 2, 3), box(STEEL, 3, 1, 6, 2), box(STEEL, 9, 2, 1, 6), two(BLACK, 3, 7, 1, 11), box(BLACK, 1, 9, 8, 1), box(BLACK, 1, 14, 8, 1), disc(STEEL, 1.6, 2.4, 1.5), disc(BLACK, 1.6, 2.4, 0.7)].join(""),
  rocket: [sym(WHITE, 5, 0, 4, 2, 3, 6, 3, 15, 5, 15), sym(RED, 5, 0, 4, 2, 3, 5, 5, 5), poly(RED, 3, 9, 1, 13, 1, 17, 3, 15), poly(RED, 7, 9, 9, 13, 9, 17, 7, 15), box(BLACK, 4, 7, 2, 3), sym(GOLD, 4, 15, 4, 17, 5, 19), box(BLACK, 3, 13.4, 4, 0.8)].join(""),
  missile: [box(STEEL, 1, 5, 6, 5), poly(RED, 7, 5, 9, 6, 10, 7.5, 9, 9, 7, 10), poly(RED, 0, 1, 1, 1, 3, 5, 0, 5), poly(RED, 0, 14, 1, 14, 3, 10, 0, 10), box(BLACK, 2, 7, 4, 1), box(RED, 0, 6, 1, 3)].join(""),
  laser: [round(RED, 0, 3, 10, 7, 1, 2), box(WHITE, 2, 5.6, 7, 1.8), box(RED, 4, 0, 2, 1.4), box(RED, 2, 12, 2, 1.4), box(RED, 7, 12, 1, 1.4)].join(""),
  slingshot: [poly(BROWN, 0, 0, 2, 0, 3, 6, 4, 8, 6, 8, 7, 6, 8, 0, 10, 0, 9, 8, 6, 11, 6, 19, 4, 19, 4, 11, 1, 8), poly(RED, 1, 1, 2, 1, 4, 4, 6, 4, 8, 1, 9, 1, 7, 6, 3, 6)].join(""),
  fireball: [poly(RED, 0, 1, 4, 4, 3, 0, 8, 5, 10, 9, 10, 14, 8, 18, 4, 19, 1, 16, 0, 12, 2, 13, 0, 7, 2, 8), disc(GOLD, 6, 12.4, 2.6), poly(GOLD, 2, 5, 6, 8, 4, 11), box(WHITE, 6, 11, 1, 2)].join(""),
  explosion: [sym(RED, 5, 0, 4, 4, 1, 1, 2, 6, 0, 7, 1.6, 10, 0, 13, 2.4, 13, 1, 18, 4, 15, 5, 19), sym(GOLD, 5, 4, 4, 6.4, 3, 6, 3.4, 9, 2.4, 10, 3.4, 12, 3, 14, 5, 15)].join(""),
  turret: [poly(MID, 1, 19, 2, 13, 8, 13, 9, 19), round(MID, 1, 6, 6, 7), poly(STEEL, 6, 7, 10, 2, 10, 5, 7, 10), box(RED, 3, 8, 2, 2), box(BLACK, 2, 13, 6, 0.9), box(STEEL, 1, 17, 8, 2)].join(""),
  // Tools and things
  key: [hoop(GOLD, 2.6, 5.2, 2.6, 1.1), box(GOLD, 5, 4, 5, 2), box(GOLD, 9, 6, 1, 4), box(GOLD, 7, 6, 1, 3)].join(""),
  shovel: [box(BROWN, 2, 0, 6, 2), two(BROWN, 2, 0, 1, 4), box(BROWN, 2, 3, 6, 1), box(BROWN, 4, 4, 2, 8), sym(STEEL, 5, 11, 2, 11, 2, 15, 4, 18, 5, 19), box(BLACK, 4.6, 12, 0.7, 4)].join(""),
  saw: [box(STEEL, 3, 2, 7, 6), ...[3, 5, 7, 9].map((x) => poly(STEEL, x, 7, x + 1, 7, x + 1, 10, x, 10)), poly(BROWN, 0, 0, 3, 0, 4, 3, 3, 12, 0, 12), box(BLACK, 1, 3, 1, 5)].join(""),
  screwdriver: [round(RED, 3, 0, 4, 9), two(BLACK, 4, 1, 0.6, 7), box(STEEL, 4, 9, 2, 10), box(WHITE, 4, 9, 1, 8), box(BLACK, 3, 8.4, 4, 0.8)].join(""),
  rope: [disc(TAN, 4.6, 8.6, 4.5), disc(BLACK, 4.6, 8.6, 3.5), disc(TAN, 4.6, 8.6, 2.8), disc(BLACK, 4.6, 8.6, 1.5), poly(TAN, 7, 14, 9, 12, 10, 16, 10, 19, 9, 19, 9, 16), two(BROWN, 2, 2, 1, 1), box(BROWN, 0.3, 8, 1, 1.4), box(BROWN, 8, 8, 1, 1.4), box(BROWN, 4, 15.6, 1, 1)].join(""),
  bucket: [poly(STEEL, 0, 8, 1, 3, 3, 0, 7, 0, 9, 3, 10, 8, 9, 8, 8, 4, 6.6, 2, 3.4, 2, 2, 4, 1, 8), poly(STEEL, 0, 7, 10, 7, 8, 19, 2, 19), poly(BLUE, 1, 8, 9, 8, 8.6, 10, 1.4, 10), box(BLACK, 1.6, 14, 6.8, 0.9)].join(""),
  lantern: [two(BROWN, 3, 0, 1, 4), box(BROWN, 3, 0, 4, 1), sym(BROWN, 5, 3, 3, 3, 1, 6, 5, 6), two(BROWN, 1, 6, 1, 10), box(GOLD, 2, 6, 6, 10), sym(WHITE, 5, 8, 4, 11, 4, 14, 5, 15), box(BROWN, 0, 16, 10, 3)].join(""),
  flashlight: [box(RED, 0, 5, 5, 5), poly(RED, 5, 5, 7, 2, 7, 13, 5, 10), poly(GOLD, 7.4, 3, 10, 0, 10, 15, 7.4, 12), box(BLACK, 2, 5, 2, 1.4), box(BLACK, 0.9, 5, 0.6, 5)].join(""),
  umbrella: [sym(RED, 5, 0, 3, 1, 1, 5, 0, 10, 1, 9, 2, 10.6, 3.4, 9, 5, 10.6), box(STEEL, 4.5, 10, 1, 7), poly(STEEL, 4.5, 16, 5.5, 16, 5.5, 19, 2, 19, 2, 16, 3, 16, 3, 17.6, 4.5, 17.6), two(BLACK, 3, 3, 0.6, 6)].join(""),
  telescope: [poly(GOLD, 0, 9, 0, 6, 9, 0, 10, 1, 10, 6, 1, 11), poly(BLACK, 6, 2, 7, 1.4, 7.6, 7, 6.8, 7.4), box(BROWN, 4, 8, 2, 3), bar(BROWN, 4, 10, 1, 19, 1.2), bar(BROWN, 5, 10, 7.8, 19, 1.2), box(BROWN, 4.5, 10, 1, 9)].join(""),
  necklace: [poly(GOLD, 0, 0, 1.4, 0, 2, 6, 4, 10, 6, 10, 8, 6, 8.6, 0, 10, 0, 9.4, 7, 7, 12, 3, 12, 0.6, 7), sym(RED, 5, 11, 3, 13, 3, 16, 5, 19), box(WHITE, 4, 13, 1, 2)].join(""),
  gem: [sym(CYAN, 5, 0, 2, 0, 0, 5, 5, 17), poly(WHITE, 2, 0, 4, 0, 3, 5, 0, 5), poly(WHITE, 4, 6, 6, 6, 5, 14), box(BLACK, 0, 5, 10, 0.8)].join(""),
  treasureMap: [poly(GOLD, 0, 1, 3, 0, 7, 2, 10, 0, 10, 17, 7, 19, 3, 17, 0, 19), bar(RED, 6, 4, 8, 9), bar(RED, 8, 4, 6, 9), box(BLACK, 1, 13, 1, 1.5), box(BLACK, 3, 12, 1, 1.5), box(BLACK, 4, 9, 1, 1.5), poly(BROWN, 1, 7, 2, 4, 3, 7), box(BROWN, 6, 13, 3, 1)].join(""),
  trophy: [sym(GOLD, 5, 1, 2, 1, 2, 7, 4, 11, 4, 14, 5, 14), poly(GOLD, 0, 2, 2, 2, 2, 3.6, 1, 3.6, 1, 6, 2.6, 8, 2.6, 9.6, 0, 7), poly(GOLD, 10, 2, 8, 2, 8, 3.6, 9, 3.6, 9, 6, 7.4, 8, 7.4, 9.6, 10, 7), box(WHITE, 3, 2, 1, 4), box(BROWN, 3, 14, 4, 2), box(BROWN, 2, 16, 6, 3)].join(""),
  crystal: [poly(PURPLE, 3, 17, 3, 4, 5, 0, 7, 4, 7, 17), poly(PURPLE, 0, 17, 0, 10, 1.4, 7, 3, 10, 3, 17), poly(PURPLE, 7, 17, 7, 9, 8.6, 6, 10, 9, 10, 17), box(WHITE, 4, 4, 1, 12), box(WHITE, 1, 11, 0.8, 5), box(WHITE, 8, 10, 0.8, 6), box(BLACK, 2.7, 9, 0.6, 8), box(BLACK, 6.8, 8, 0.6, 9), box(PURPLE, 0, 17, 10, 2)].join(""),
  helmet: [poly(RED, 1, 3, 2, 0, 7, 0, 8, 2, 4, 3, 2, 8, 1, 8), poly(STEEL, 2, 6, 3, 3, 7, 3, 9, 6, 9, 13, 8, 19, 3, 19, 2, 14), box(BLACK, 5, 7, 4, 1.8), box(BLACK, 6, 11, 0.8, 5), box(BLACK, 8, 11, 0.7, 4)].join(""),
  armor: [sym(STEEL, 4, 2, 3, 0, 0, 1, 0, 7, 2, 7, 2, 12, 1, 19, 5, 19), box(BLACK, 4.7, 3, 0.6, 16), sym(GOLD, 2, 12, 2, 13.6), two(BLACK, 2, 2, 0.6, 5), two(WHITE, 3, 4, 1, 3), box(GOLD, 3, 0, 1, 2), box(GOLD, 6, 0, 1, 2)].join(""),
  glove: [...[[2, 3], [4, 0], [6, 1], [8, 3]].map(([x, y]) => box(BROWN, x, y, 1, 9)), box(BROWN, 2, 8, 7, 7), poly(BROWN, 0, 7, 1, 7, 3, 11, 3, 15, 0, 10), box(STEEL, 3, 15, 6, 4)].join(""),
  chest: [box(GOLD, 1, 3, 8, 5), box(BROWN, 0, 7, 10, 9), box(BLACK, 0, 7, 10, 1), two(GOLD, 1, 8, 1, 8), moving("open", "rise", 5, 0, 3, poly(BROWN, 0, 7, 0, 5, 1, 3, 9, 3, 10, 5, 10, 7) + two(GOLD, 1, 3, 1, 4) + box(GOLD, 4, 6, 2, 1)), box(GOLD, 4, 7, 2, 4), box(BLACK, 4.6, 8.4, 0.8, 1.5), box(BLACK, 2, 12, 6, 0.8)].join(""),
  // Food
  fishBone: [poly(WHITE, 7, 2, 9, 3, 10, 6, 9, 9, 7, 10), box(BLACK, 8, 4, 1, 1.6), box(WHITE, 1, 5, 7, 2), box(WHITE, 5, 2, 0.9, 8), box(WHITE, 3, 3, 0.9, 6), poly(WHITE, 0, 1, 1, 2, 2, 6, 1, 10, 0, 11)].join(""),
  wine: [sym(STEEL, 5, 0, 2, 0, 2, 6, 3, 9, 4, 11, 4, 17, 2, 17, 2, 19, 5, 19), sym(RED, 5, 3, 2.6, 3, 3, 7, 4, 9.6, 5, 10)].join(""),
  milk: [poly(BLUE, 2, 5, 4, 1, 6, 1, 8, 5), box(BLUE, 3, 0, 4, 2), box(WHITE, 2, 5, 6, 14), box(BLUE, 2, 10, 6, 5), box(WHITE, 4, 11, 2, 3), box(BLACK, 2, 5, 6, 0.7)].join(""),
  meat: [poly(BROWN, 3, 3, 6, 1, 9, 3, 10, 7, 9, 12, 6, 15, 3, 14, 1, 11, 1, 6), disc(SKIN, 5.6, 8, 2.2), disc(WHITE, 5.6, 8, 1), poly(WHITE, 1, 13, 3, 12, 3, 15, 2, 19, 0, 19, 0, 15)].join(""),
  grapes: [...[[2, 6], [5, 6], [8, 6], [3.5, 10], [6.5, 10], [5, 14]].map(([x, y]) => disc(PURPLE, x, y, 1.9) + disc(BLACK, x, y, 1.7) + disc(PURPLE, x, y, 1.4)), disc(PURPLE, 5, 17, 1), box(GREEN, 4.5, 0, 1, 4), poly(GREEN, 5, 2, 7, 0, 9, 1, 8, 4)].join(""),
  pineapple: [sym(GREEN, 5, 0, 4, 2, 2, 0, 3, 4, 2, 5, 5, 7), round(GOLD, 2, 6, 6, 13, 1, 2), ...[8, 11, 14].map((y) => two(BLACK, 3, y, 1, 1) + box(BLACK, 4, y + 1, 2, 1))].join(""),
  watermelon: [poly(GREEN, 0, 6, 10, 6, 9, 12, 7, 16, 3, 16, 1, 12), poly(RED, 1, 6, 9, 6, 8, 11, 6.4, 14, 3.6, 14, 2, 11), two(BLACK, 3, 8, 0.8, 1.6), box(BLACK, 4.6, 10.6, 0.8, 1.6)].join(""),
  // Vehicles
  car: [poly(RED, 0, 9, 2, 8, 3, 4, 7, 4, 9, 8, 10, 9, 10, 15, 0, 15), poly(CYAN, 3, 8, 3.6, 5.4, 5, 5.4, 5, 8), poly(CYAN, 5.8, 8, 5.8, 5.4, 7, 5.4, 8, 8), box(BLACK, 5, 9, 0.7, 5), box(CYAN, 9, 10, 1, 1.6), wheel(CYAN, 2, 15), wheel(CYAN, 8, 15)].join(""),
  racingCar: [poly(RED, 0, 5, 2, 5, 2, 8, 4, 6, 6, 7, 9, 9, 10, 11, 10, 14, 0, 14), disc(WHITE, 4.6, 5.4, 1.2), box(BLACK, 4.6, 5, 1.2, 1), box(WHITE, 3, 9, 2, 3), wheel(WHITE, 2, 13, 1.6), wheel(WHITE, 8, 13, 1.6)].join(""),
  truck: [box(BROWN, 0, 1, 6, 13), box(BLACK, 1, 4, 5, 0.8), box(BLACK, 1, 8, 5, 0.8), poly(GOLD, 6.4, 5, 8.6, 5, 10, 9, 10, 15, 6.4, 15), poly(BLACK, 7, 6, 8.4, 6, 9, 9, 7, 9), box(GOLD, 0, 13, 7, 2), wheel(GOLD, 2, 16), wheel(GOLD, 8, 16)].join(""),
  bus: [round(GOLD, 0, 2, 10, 14), ...[1, 3.4, 5.8].map((x) => box(CYAN, x, 4, 1.8, 4)), box(CYAN, 8.2, 4, 1.8, 6), box(BLACK, 0, 10, 8, 0.9), wheel(CYAN, 2, 16), wheel(CYAN, 8, 16)].join(""),
  fireTruck: [box(RED, 0, 6, 6, 9), poly(RED, 6, 4, 9, 4, 10, 8, 10, 15, 6, 15), box(WHITE, 7.4, 5, 1.6, 4), box(WHITE, 0, 2, 7, 1), box(WHITE, 0, 4.4, 7, 1), ...[1, 3, 5].map((x) => box(WHITE, x, 2, 0.8, 3)), box(WHITE, 0, 10, 6, 1), wheel(WHITE, 2, 16), wheel(WHITE, 8, 16)].join(""),
  ambulance: [poly(WHITE, 0, 3, 7, 3, 9, 8, 10, 9, 10, 15, 0, 15), box(RED, 3, 1, 2, 2), box(RED, 2, 5, 1, 6), box(RED, 1, 7, 3, 2), poly(BLACK, 6, 4.6, 7, 4.6, 8, 8, 6, 8), box(RED, 0, 12, 10, 1), wheel(WHITE, 2, 16), wheel(WHITE, 8, 16)].join(""),
  train: [box(RED, 0, 1, 4, 13), box(GOLD, 1, 3, 2, 4), box(RED, 4, 6, 5, 8), box(RED, 7, 2, 1, 4), box(GOLD, 6.4, 0, 2.2, 2), box(GOLD, 0, 0, 4.6, 1), box(GOLD, 4, 9, 5, 1), poly(GOLD, 9, 13, 10, 18, 8.4, 18), wheel(GOLD, 2, 15.5, 1.7), wheel(GOLD, 4.8, 16.4, 1.3), wheel(GOLD, 8, 16.4, 1.3)].join(""),
  bicycle: [...[2.2, 7.8].map((x) => moving("spin", "turn", x, 14.5, 180, hoop(STEEL, x, 14.5, 2.2, 1.4) + box(STEEL, x - 0.4, 11, 0.8, 7))), bar(RED, 3, 5, 4.4, 14), box(RED, 3, 6, 4, 1), bar(RED, 6.4, 6, 4.4, 14), bar(RED, 6, 3, 7.2, 14), box(RED, 6, 2, 2, 1), box(RED, 2, 4, 3, 1)].join(""),
  motorcycle: [...[2, 8].map((x) => moving("spin", "turn", x, 15, 180, disc(STEEL, x, 15, 2) + disc(BLACK, x, 15, 1.3) + box(STEEL, x - 0.5, 12, 1, 6))), poly(RED, 0, 7, 3, 8, 5, 6, 7, 7, 7, 10, 5, 12, 3, 11, 0, 9), bar(STEEL, 6, 4, 8, 14, 0.9), box(STEEL, 5, 3, 2, 1), box(STEEL, 3, 12, 3, 3), box(RED, 7, 5, 1, 2)].join(""),
  tractor: [box(GREEN, 4, 7, 6, 6), box(GREEN, 1, 1, 5, 1.6), box(GREEN, 1, 2, 1, 7), box(GREEN, 5, 2, 1, 6), box(GREEN, 1, 7, 4, 4), box(GREEN, 8, 3, 1, 4), moving("spin", "turn", 2.8, 13.4, 360, disc(BLACK, 2.8, 13.4, 2.8) + disc(GOLD, 2.8, 13.4, 1.3) + box(BLACK, 2.4, 10, 0.8, 3)), wheel(GOLD, 8, 16, 1.6)].join(""),
  mineCart: [poly(MID, 0, 5, 10, 5, 8.6, 14, 1.4, 14), box(STEEL, 0, 5, 10, 1.6), sym(GOLD, 3, 1, 1, 3, 1, 5, 5, 5), two(GOLD, 3, 2, 2, 3), two(BLACK, 3, 7, 0.7, 7), wheel(STEEL, 2, 16), wheel(STEEL, 8, 16)].join(""),
  helicopter: [moving("spin", "blades", 6, 1, 0, box(STEEL, 2, 0, 8, 1.6)), box(BLACK, 5.6, 1, 0.9, 3), poly(GREEN, 4, 6, 6, 4, 8, 4, 10, 8, 10, 12, 8, 14, 5, 14, 4, 11, 0, 9, 0, 7), poly(GREEN, 0, 3, 1, 3, 2, 8, 0, 9), poly(STEEL, 7, 5.6, 8, 5.6, 9.4, 9, 7, 9), box(BLACK, 5, 14, 0.8, 3), box(BLACK, 8, 14, 0.8, 3), box(STEEL, 3, 17, 7, 1.4)].join(""),
  jet: [poly(STEEL, 0, 1, 2, 1, 4, 6, 7, 6, 10, 9, 10, 10, 7, 12, 0, 12, 1, 7), poly(CYAN, 5, 6, 6, 4, 7, 4, 8.6, 7.4, 5, 7.4), poly(MID, 2, 10, 6, 10, 3, 16, 1, 16), box(BLACK, 0, 9, 1, 2)].join(""),
  sailboat: [poly(WHITE, 4, 1, 4, 13, 0, 13), poly(WHITE, 5.6, 0, 10, 12, 10, 13, 5.6, 13), box(BROWN, 4.3, 0, 0.9, 15), poly(BROWN, 0, 14, 10, 14, 8, 19, 2, 19)].join(""),
  boat: [poly(RED, 0, 10, 10, 9, 9, 15, 8, 17, 1, 17), poly(WHITE, 2, 9.6, 3, 5, 7, 5, 8, 9.4), box(BLACK, 3.4, 6.2, 1.4, 2.2), box(BLACK, 5.4, 6.2, 1.4, 2.2), box(RED, 3, 1, 2, 4), box(WHITE, 0, 12, 9.4, 1.2)].join(""),
  submarine: [round(GOLD, 1, 8, 9, 9, 2, 3), box(GOLD, 4, 4, 3, 4), box(GOLD, 5, 0, 1, 4), box(GOLD, 5, 0, 2.4, 1.4), poly(GOLD, 0, 8, 1, 8, 2, 12, 1, 17, 0, 17), ...[3, 5.2, 7.4].map((x) => box(CYAN, x, 11, 1.3, 2.4)), box(BLACK, 2, 15, 7, 0.7)].join(""),
  tank: [round(MID, 0, 12, 9, 6, 1, 2), ...[1, 3, 5, 7].map((x) => box(BLACK, x, 14, 1, 2)), poly(GREEN, 0, 12, 1, 8, 8, 8, 9, 12), box(GREEN, 2, 3, 4, 4), box(GREEN, 6, 4, 4, 1.6), box(GREEN, 3, 2, 2, 1), box(BLACK, 2, 7, 4, 1)].join(""),
  ufo: [sym(CYAN, 5, 0, 3, 1, 2, 5, 2, 7, 5, 7), sym(STEEL, 2, 6, 0, 9, 0, 11, 2, 14, 5, 14), two(BLACK, 1.4, 9, 1, 2), two(BLACK, 3.6, 10, 1, 2), box(WHITE, 4, 1.6, 1, 2), sym(CYAN, 4, 14, 3, 16)].join(""),
  spaceship: [sym(STEEL, 5, 0, 4, 3, 3, 9, 0, 14, 0, 17, 3, 16, 5, 16), sym(CYAN, 5, 4, 4, 7, 4, 10, 5, 10), two(RED, 0, 10, 1, 5), two(RED, 3, 16, 1.4, 3), two(BLACK, 3, 10, 0.7, 5)].join(""),
  hotAirBalloon: [sym(RED, 5, 0, 3, 0, 1, 3, 1, 7, 3, 12, 5, 12), sym(GOLD, 5, 0, 4, 0, 4, 12, 5, 12), two(RED, 0, 3, 1, 4), two(GOLD, 2, 2, 1, 7), box(GOLD, 3, 15, 4, 4), two(BLACK, 3, 12, 1, 3)].join(""),
  skateboard: [poly(PURPLE, 0, 3, 1, 3, 2, 5, 8, 5, 9, 3, 10, 3, 10, 5, 9, 7.4, 1, 7.4, 0, 5), wheel(WHITE, 2, 9, 1.2), wheel(WHITE, 8, 9, 1.2)].join(""),
  bulldozer: [box(GOLD, 2, 1, 4, 1.4), two(GOLD, 2, 2, 0.9, 5), box(GOLD, 5, 2, 0.9, 5), box(GOLD, 1, 7, 7, 5), box(GOLD, 6.6, 3, 0.9, 4), round(MID, 0, 12, 7.6, 7, 1, 2), ...[1, 3, 5].map((x) => box(BLACK, x, 14.4, 1.4, 2.4)), poly(STEEL, 8.6, 8, 10, 8, 9.6, 13, 10, 19, 8, 19, 8.6, 13), box(GOLD, 7, 13, 1.6, 2)].join(""),
  sled: [box(RED, 0, 8, 8, 2.4), two(BROWN, 1.6, 10, 1, 4), box(BROWN, 6, 10, 1, 4), poly(BROWN, 0, 14, 8, 14, 9, 12, 9, 8, 8, 6, 9, 5, 10, 8, 10, 13, 8, 16, 0, 16), box(RED, 0, 4, 1, 4)].join(""),
  // Buildings
  castle: [two(STEEL, 0, 5, 3, 14), box(STEEL, 3, 9, 4, 10), ...[0, 2, 7, 9].map((x) => box(STEEL, x, 3, 1, 3)), box(STEEL, 3, 7, 1, 3), box(STEEL, 6, 7, 1, 3), box(STEEL, 4.5, 7.6, 1, 2), two(RED, 1, 0, 1.6, 2), two(BLACK, 1, 8, 1, 3), sym(BLACK, 5, 12, 4, 13, 4, 19)].join(""),
  tower: [box(STEEL, 2, 5, 6, 14), box(STEEL, 1, 2, 8, 4), ...[1, 4, 7].map((x) => box(STEEL, x, 0, 2, 3)), box(BLACK, 2, 6, 6, 0.8), box(BLACK, 4.4, 8, 1.2, 3.4), sym(BROWN, 5, 13, 4, 14, 4, 19), box(MID, 2, 10, 1.4, 1), box(MID, 6.6, 12, 1.4, 1), box(MID, 2, 15, 1.4, 1)].join(""),
  church: [box(WHITE, 0, 10, 10, 9), poly(WHITE, 3, 6, 7, 6, 7, 19, 3, 19), sym(RED, 5, 3, 2, 8, 5, 8), two(RED, 0, 9, 3, 3), box(WHITE, 4.5, 0, 1, 4), box(WHITE, 3.6, 1, 2.8, 1), sym(BLACK, 5, 13, 4, 14, 4, 19), box(BLACK, 4.5, 9, 1, 2), two(BLACK, 1, 14, 1, 3)].join(""),
  tent: [poly(RED, 5, 1, 10, 19, 0, 19), poly(GOLD, 5, 1, 7.2, 19, 2.8, 19), poly(BLACK, 5, 8, 6.4, 19, 3.6, 19), box(RED, 4.5, 0, 1, 3)].join(""),
  lighthouse: [sym(WHITE, 5, 5, 3, 5, 2, 18, 5, 18), box(RED, 3, 8, 4, 3), box(RED, 2.4, 14, 5.2, 3), box(GOLD, 3, 2, 4, 3), two(GOLD, 0, 1, 2, 1), two(GOLD, 0, 4, 2, 1), sym(RED, 5, 0, 3, 2, 5, 2), box(BLACK, 3, 5, 4, 0.8), box(RED, 1, 17.4, 8, 1.6)].join(""),
  pyramid: [poly(GOLD, 6, 1, 10, 18, 0, 18), poly(ORANGE, 6, 1, 10, 18, 7, 18), box(BLACK, 4, 6, 1.6, 0.7), box(BLACK, 3, 10, 3, 0.7), box(BLACK, 2, 14, 2, 0.7), box(BLACK, 5, 14, 2, 0.7)].join(""),
  bridge: [poly(STEEL, 0, 8, 3, 5, 7, 5, 10, 8, 10, 17, 8, 17, 8, 14, 6, 11, 4, 11, 2, 14, 2, 17, 0, 17), poly(MID, 0, 5, 3, 2, 7, 2, 10, 5, 10, 7, 7, 4, 3, 4, 0, 7), two(MID, 0, 3, 1, 4), two(MID, 3, 1, 1, 3), two(BLACK, 1, 10, 1, 0.8), box(BLACK, 4.4, 7.4, 1.2, 0.8)].join(""),
  gate: [box(STEEL, 0, 0, 10, 19), sym(BLACK, 5, 4, 3, 5, 2, 8, 2, 19), moving("open", "rise", 5, 4, 12, two(ORANGE, 3, 5, 0.9, 14) + box(ORANGE, 4.6, 4, 0.9, 15) + two(ORANGE, 2, 7.4, 3, 1.2) + two(ORANGE, 2, 11.4, 3, 1.2) + two(ORANGE, 2, 15.4, 3, 1.2)), two(BLACK, 2, 0, 1, 1.8), box(BLACK, 4.5, 0, 1, 1.8), two(BLACK, 0, 7, 1, 0.8), two(BLACK, 0, 13, 1, 0.8)].join(""),
  door: [box(STEEL, 0, 0, 10, 19), box(BLACK, 1.4, 1.6, 7.2, 17.4), moving("open", "swing", 2, 10, 75, box(BROWN, 2, 2, 6, 17) + box(BLACK, 3, 4, 1.4, 5) + box(BLACK, 5.4, 4, 1.4, 5) + box(BLACK, 3, 12, 1.4, 5) + box(BLACK, 5.4, 12, 1.4, 5) + box(STEEL, 6.9, 9.4, 1, 2))].join(""),
  fence: [...[0, 3, 6].map((x) => poly(BROWN, x, 4, x + 1, 1, x + 2, 4, x + 2, 18, x, 18)), poly(BROWN, 9, 2.4, 10, 1, 10, 18, 9, 18), box(TAN, 0, 6, 10, 2), box(TAN, 0, 13, 10, 2)].join(""),
  well: [sym(BROWN, 5, 0, 3, 0, 0, 5, 5, 5), two(BROWN, 1, 5, 1, 7), box(STEEL, 4, 9, 2, 3), box(BLACK, 4.6, 5, 0.7, 4), box(STEEL, 0, 12, 10, 7), box(BLACK, 0, 15, 10, 0.7), two(BLACK, 3, 12.6, 0.6, 2.4), box(BLACK, 4.7, 15, 0.6, 4), two(BLACK, 1, 15, 0.6, 4)].join(""),
  wall: [box(RED, 0, 0, 10, 19), ...[3.4, 8.2, 13].map((y) => box(STEEL, 0, y, 10, 1)), ...[0, 9.2].flatMap((y) => [3, 7].map((x) => box(STEEL, x, y, 0.7, 4))), ...[4.4, 14].flatMap((y) => [1, 5, 9].map((x) => box(STEEL, x, y, 0.7, y > 9 ? 5 : 4)))].join(""),
  // Plants
  flower: [...[[5, 2.6], [2.6, 5.4], [7.4, 5.4], [3.6, 9], [6.4, 9]].map(([x, y]) => disc(RED, x, y, 1.6)), disc(GOLD, 5, 6.2, 1.1), box(GREEN, 4.5, 11, 1, 8), poly(GREEN, 4.6, 17, 2, 15, 1, 12, 4, 13), poly(GREEN, 5.4, 17, 8, 15, 9, 12, 6, 13)].join(""),
  sunflower: [box(GREEN, 4, 11, 2, 8), poly(GREEN, 4, 18, 1, 17, 0, 13, 3, 14), poly(GREEN, 6, 18, 9, 17, 10, 13, 7, 14), sym(GOLD, 5, 0, 4, 1, 2, 0, 2, 2, 0, 4, 1, 6, 0, 8, 2, 9, 2, 11, 4, 10, 5, 11), box(BLACK, 3, 3, 4, 5), box(GREEN, 4, 4, 2, 3)].join(""),
  leaf: [poly(GREEN, 10, 0, 10, 8, 8, 13, 5, 15, 2, 14, 1, 10, 2, 6, 5, 3), poly(BLACK, 8, 3, 9, 4, 3, 14, 2, 13), bar(BROWN, 2, 13, 0, 19), box(BLACK, 4, 7, 0.8, 4), box(BLACK, 5, 9.4, 3, 0.8)].join(""),
  bush: [poly(GREEN, 0, 12, 1, 8, 2, 7, 3, 4, 5, 3, 7, 4, 8, 7, 9, 8, 10, 12, 10, 16, 9, 19, 1, 19, 0, 16), box(RED, 4, 6, 1, 2), box(RED, 2, 10, 1, 2), box(RED, 7, 9, 1, 2), box(RED, 5, 13, 1, 2), box(RED, 2, 15, 1, 2), box(RED, 8, 14, 1, 2), box(BLACK, 6, 6, 1, 0.8), box(BLACK, 3, 12.6, 1, 0.8)].join(""),
  carnivorousPlant: [box(GREEN, 4.5, 10, 1, 9), poly(GREEN, 4.6, 19, 1, 17, 0, 14, 4, 15), poly(GREEN, 5.4, 19, 9, 17, 10, 14, 6, 15), poly(RED, 0, 6, 1, 9, 4, 11, 7, 11, 10, 8, 10, 6.6, 5, 8), ...[2, 5, 8].map((x) => poly(WHITE, x - 0.5, 7.4, x, 5, x + 0.8, 7.4)), moving("open", "turn", 1, 7, -24, poly(RED, 0, 6, 1, 2, 4, 0, 7, 0, 10, 4, 10, 5, 5, 5) + box(WHITE, 3, 2, 1, 1) + box(WHITE, 6, 2, 1, 1))].join(""),
  log: [poly(BROWN, 2, 4, 9, 4, 10, 6, 10, 12, 9, 14, 2, 14), disc(TAN, 2.4, 9, 2.4), disc(BROWN, 2.4, 9, 1.5), disc(TAN, 2.4, 9, 0.8), box(BLACK, 5.4, 6, 3, 0.8), box(BLACK, 6, 11, 3, 0.8), box(BROWN, 7, 1, 1.4, 4)].join(""),
  // Furniture
  bed: [box(BROWN, 0, 2, 1.4, 16), box(BROWN, 8.8, 7, 1.2, 11), box(BROWN, 0, 13, 10, 2), box(WHITE, 1.4, 7, 2.6, 3), box(WHITE, 1.4, 10, 7.4, 3), poly(RED, 4, 8, 8.8, 8, 8.8, 13, 4, 13)].join(""),
  lamp: [sym(GOLD, 5, 0, 3, 0, 1, 9, 5, 9), box(BROWN, 4, 9, 2, 3), sym(BROWN, 5, 11, 3, 12, 3, 15, 4, 17, 5, 17), box(BROWN, 2, 17, 6, 2)].join(""),
  television: [bar(STEEL, 2, 0, 4, 5, 0.8), bar(STEEL, 7.2, 0, 5.2, 5, 0.8), round(BROWN, 0, 5, 10, 12), round(CYAN, 1, 7, 6, 8), box(BLACK, 8, 7.4, 1, 1.6), box(BLACK, 8, 10.4, 1, 1.6), two(BROWN, 1, 17, 1, 2), box(WHITE, 2, 8, 1, 2)].join(""),
  barrel: [sym(BROWN, 5, 0, 2, 0, 1, 6, 1, 13, 2, 19, 5, 19), box(STEEL, 1.5, 3.4, 7, 2), box(STEEL, 1.5, 13.6, 7, 2), two(BLACK, 3, 0, 0.6, 19), box(BLACK, 5, 6, 0.5, 7)].join(""),
  table: [box(BROWN, 0, 5, 10, 3), two(BROWN, 1, 8, 1.4, 11), box(DARK, 1, 8, 8, 1.4), box(BLACK, 0, 7.6, 10, 0.5)].join(""),
  bookshelf: [box(BROWN, 0, 0, 10, 19), ...[1.4, 7.4, 13.2].map((y, i) => box(BLACK, 1, y, 8, 4.4) + [1.2, 2.6, 4, 5.4, 6.8].map((x, k) => ((i + k) % 5 === 4 ? "" : box((i + k) % 2 ? WHITE : RED, x, y + ((i + k) % 3 ? 0.6 : 1.4), 1, (i + k) % 3 ? 3.8 : 3))).join(""))].join(""),
  bath: [box(STEEL, 1, 3, 1, 6), box(STEEL, 1, 3, 2.4, 1.4), poly(WHITE, 0, 8, 10, 8, 9, 14, 8, 16, 2, 16, 1, 14), box(CYAN, 1, 9, 8, 1.6), two(WHITE, 2, 16, 1, 3), box(CYAN, 5, 6, 1, 1.4), box(CYAN, 7, 5, 1, 1.4)].join(""),
  // Machines
  lever: [box(MID, 1, 14, 8, 5), box(BLACK, 3, 14, 4, 1.4), moving("strike", "turn", 5, 15, 76, bar(STEEL, 2, 4, 4.6, 15) + disc(RED, 2, 3, 1.5)), two(BLACK, 2, 16.6, 0.8, 1)].join(""),
  drill: [poly(GOLD, 0, 3, 5, 3, 6, 5, 6, 8, 5, 10, 0, 10), poly(GOLD, 1, 10, 3.6, 10, 3, 17, 0, 17), box(STEEL, 6, 5, 1.4, 3), box(STEEL, 7.4, 6, 2.6, 1.4), box(BLACK, 1, 5, 3, 0.8), box(BLACK, 3.4, 10, 1, 2), box(BLACK, 0, 15, 3, 0.8)].join(""),
  robotArm: [box(MID, 0, 16, 6, 3), moving("strike", "turn", 3, 15, 34, bar(GOLD, 2, 15, 1, 7, 2) + bar(GOLD, 1, 7, 6.4, 2, 2) + disc(MID, 2.2, 6.6, 1.2) + poly(STEEL, 6, 2, 9, 2, 10, 5, 10, 9, 8.8, 9, 8.8, 6, 8, 5, 7, 5, 6.4, 6, 6.4, 9, 5.2, 9, 5.2, 5)), disc(MID, 3, 15, 1.2)].join(""),
  conveyor: [box(BROWN, 3, 2, 4, 8), box(BLACK, 4.5, 2, 1, 2.6), round(STEEL, 0, 11, 10, 6, 1, 2), ...[1.9, 5, 8.1].map((x) => moving("spin", "turn", x, 14, 180, disc(BLACK, x, 14, 1.1) + box(STEEL, x - 0.3, 12.4, 0.6, 3.2))), two(STEEL, 1, 17, 1, 2)].join(""),
  antenna: [poly(WHITE, 1, 1, 3, 3, 8, 9, 10, 11, 7, 13, 3, 12, 0, 7), poly(MID, 1, 1, 3, 3, 8, 9, 10, 11, 7, 10, 4, 7), bar(STEEL, 5, 6, 8, 2, 0.9), disc(RED, 8.6, 1.8, 0.9), poly(MID, 4, 12, 6, 12, 8, 19, 2, 19)].join(""),
  fan: [disc(STEEL, 5, 7, 4), disc(BLACK, 5, 7, 3.3), moving("spin", "turn", 5, 7, 120, [0, 120, 240].map((d) => `<path fill="${CYAN}" transform="rotate(${d} 20 14)" d="M20 14L16 9L17 2L22 2L23 8Z"/>`).join("") + disc(STEEL, 5, 7, 0.7)), box(STEEL, 4, 15, 2, 3), box(STEEL, 2, 17, 6, 2)].join(""),
  wheel: [moving("spin", "turn", 5, 9.5, 90, disc(BROWN, 5, 9.5, 4.7) + disc(BLACK, 5, 9.5, 3.5) + box(BROWN, 4.5, 1, 1, 17) + box(BROWN, 1, 8.5, 8, 2) + disc(STEEL, 5, 9.5, 1))].join(""),
  cassette: [round(STEEL, 0, 3, 10, 13), box(WHITE, 1, 5, 8, 6), two(BLACK, 2, 7, 1.6, 3), box(BLACK, 4.2, 7.6, 1.6, 1.8), box(RED, 1, 5, 8, 1), poly(BLACK, 2, 16, 3, 13, 7, 13, 8, 16)].join(""),
  camera: [round(GREY, 0, 5, 10, 13), box(GREY, 3, 2, 4, 4), box(STEEL, 0, 6, 10, 2), disc(STEEL, 5, 12, 2.3), disc(BLACK, 5, 12, 1.6), box(STEEL, 4, 11, 1, 1.4), box(STEEL, 7.6, 3.4, 1.4, 1.6)].join(""),
  // Space
  planet: [disc(ORANGE, 5, 9.5, 3.2), box(GOLD, 2.4, 6, 5, 1.4), poly(WHITE, 0, 13, 0, 11, 2, 10, 2, 11.6, 5, 11.4, 8, 8.6, 8, 7, 10, 5, 10, 7.4, 8, 11, 5, 13.4, 2, 14)].join(""),
  comet: [poly(CYAN, 0, 0, 3, 2, 2, 0, 8, 6, 9, 10, 5, 16, 1, 10, 2, 9, 0, 5, 2, 6), disc(WHITE, 6.6, 12.6, 3.2), box(CYAN, 7, 13, 1, 2), box(CYAN, 5, 11, 1, 1)].join(""),
  asteroid: [poly(MID, 2, 2, 5, 0, 8, 1, 10, 6, 9, 11, 10, 14, 7, 19, 4, 18, 1, 16, 0, 11, 1, 7), disc(BLACK, 3.6, 6, 1.3), disc(STEEL, 3.8, 6.6, 1), disc(BLACK, 6.8, 11.6, 1.5), disc(STEEL, 7, 12.2, 1.1), box(BLACK, 3, 13, 1, 1.4), box(BLACK, 7, 4, 1, 1)].join(""),
  satellite: [two(BLUE, 0, 5, 3, 8), two(BLACK, 1.3, 5, 0.5, 8), two(BLACK, 0, 8.6, 3, 0.7), two(STEEL, 3, 8, 1, 2), box(STEEL, 3.6, 4, 2.8, 10), poly(STEEL, 3, 14, 7, 14, 6, 17, 4, 17), box(STEEL, 4.6, 0, 0.8, 4), box(BLACK, 4, 7, 2, 0.8)].join(""),
  spaceShuttle: [sym(WHITE, 5, 0, 4, 1, 3, 5, 3, 9, 0, 14, 0, 16, 5, 16), sym(BLACK, 5, 3, 4, 4, 4, 5.4, 5, 5.4), two(BLACK, 3, 9, 0.6, 6), box(MID, 4.5, 9, 1, 7), two(MID, 0, 14.4, 2.4, 1.6), two(ORANGE, 3, 16, 1.4, 3)].join(""),
  spaceStation: [moving("spin", "turn", 5, 9.5, 90, disc(STEEL, 5, 9.5, 4.7) + disc(BLACK, 5, 9.5, 3.6) + box(STEEL, 4.4, 1, 1.2, 17) + box(STEEL, 1, 8.3, 8, 2.4) + two(CYAN, 0.2, 8.7, 0.8, 1.6) + box(CYAN, 4.6, 0.4, 0.8, 1.5) + box(CYAN, 4.6, 17, 0.8, 1.5)), disc(CYAN, 5, 9.5, 1.4)].join(""),
  // Sport
  ball: [disc(WHITE, 5, 9.5, 4.7), poly(RED, 5, 9.5, 1, 4.4, 2.6, 1.4, 5, 0.1), poly(RED, 5, 9.5, 9.7, 8, 9.4, 13, 7.6, 16.6), poly(RED, 5, 9.5, 5, 18.9, 2, 17, 0.4, 12)].join(""),
  bowling: [sym(WHITE, 5, 0, 4, 0, 3.4, 2, 4, 6, 3, 10, 3, 15, 4, 19, 5, 19), sym(RED, 3.8, 5, 4, 7), disc(RED, 7.4, 14.4, 2.3), box(BLACK, 7.4, 12, 0.8, 1), box(BLACK, 8.4, 13.4, 0.8, 1)].join(""),
  dartboard: [disc(RED, 5, 9.5, 4.7), disc(WHITE, 5, 9.5, 3.7), disc(RED, 5, 9.5, 2.7), disc(WHITE, 5, 9.5, 1.7), disc(RED, 5, 9.5, 0.8)].join(""),
  tennisRacket: [disc(RED, 5, 5.4, 2.9), disc(WHITE, 5, 5.4, 2.1), two(BLACK, 4, 1.6, 0.4, 7.6), box(BLACK, 3, 3.6, 4, 0.6), box(BLACK, 3, 6.6, 4, 0.6), poly(RED, 4, 10, 6, 10, 5.5, 13, 4.5, 13), box(RED, 4.2, 12, 1.6, 7)].join(""),
  golfClub: [bar(STEEL, 7, 3, 3.6, 16), bar(BLACK, 8, 0, 7.2, 3), poly(BROWN, 7.8, 0, 9, 0, 8, 5, 6.6, 5), poly(STEEL, 2, 14, 5, 15, 5, 19, 0, 19, 0, 17), disc(WHITE, 8, 17.4, 0.8)].join(""),
  baseballBat: [poly(BROWN, 7, 0, 10, 2, 10, 5, 4, 15, 2, 17, 1, 16, 3, 13), poly(TAN, 7, 1, 8, 1.4, 5, 9, 4.6, 8), poly(BROWN, 0, 15, 3, 18, 2, 19, 0, 18), disc(WHITE, 8, 15.4, 1.8), box(RED, 7.4, 13, 0.6, 4.6)].join(""),
  surfboard: [sym(CYAN, 5, 0, 4, 2, 3, 6, 3, 14, 4, 18, 5, 19), box(WHITE, 4.6, 1, 0.8, 17), box(RED, 3, 7, 4, 2), box(RED, 3, 11, 4, 2)].join(""),
  kite: [poly(RED, 5, 0, 5, 12, 1, 5), poly(GOLD, 5, 0, 9, 5, 5, 5), poly(GOLD, 1, 5, 5, 5, 5, 12), poly(RED, 9, 5, 5, 5, 5, 12), poly(RED, 4.6, 12, 5.6, 12, 4, 15, 5, 17, 3, 19, 2, 19, 3.6, 17, 2.8, 15), box(GOLD, 2, 14, 1, 2), box(GOLD, 5, 15.6, 1, 2)].join(""),
  // Weather
  rainbow: [[RED, 20, 15.6], [GOLD, 15.6, 11], [BLUE, 11, 7]].map(([fill, r, q]) => `<path fill="${fill}" d="M${20 - r} 20A${r} ${r} 0 0 1 ${20 + r} 20L${20 + q} 20A${q} ${q} 0 0 0 ${20 - q} 20Z"/>`).join(""),
  mountain: [poly(MID, 4, 1, 7, 9, 8, 7, 10, 13, 10, 18, 0, 18, 0, 12), poly(WHITE, 4, 1, 6, 6, 5, 7, 4, 6, 3, 8, 2, 6.6), poly(WHITE, 8, 7, 9, 10, 8, 11, 7.2, 9.6), bar(BLACK, 5, 9, 7, 17, 0.7)].join(""),
  snowman: [disc(WHITE, 5, 14.4, 2.9), disc(WHITE, 5, 7, 2.1), box(GREY, 3, 1, 4, 3), box(GREY, 2, 3.6, 6, 1.4), box(BLACK, 4, 6, 0.9, 1.3), box(BLACK, 6, 6, 0.9, 1.3), box(RED, 5, 7.4, 2.4, 1), box(RED, 3, 9.4, 4, 1.4), box(BLACK, 4.6, 12, 0.8, 1), box(BLACK, 4.6, 15, 0.8, 1), bar(BROWN, 0, 9, 2, 13, 0.8), bar(BROWN, 9.2, 9, 7.2, 13, 0.8)].join(""),
  crane: [box(GOLD, 2, 3, 2, 16), box(GOLD, 0, 4, 10, 2), box(GOLD, 2, 0, 1.6, 4), box(GREY, 0, 6, 1.6, 3), box(BLACK, 2, 8, 2, 1), box(BLACK, 2, 11, 2, 1), box(BLACK, 2, 14, 2, 1), box(GOLD, 0, 17, 6, 2), box(GREY, 8, 6, 1, 6), box(GREY, 7, 12, 3, 3)].join(""),
  balloon: [sym(RED, 5, 0, 3, 0, 1, 3, 1, 8, 3, 12, 5, 13), box(WHITE, 3, 3, 1, 3), box(RED, 4, 13, 2, 1), box(STEEL, 4, 14, 1, 2), box(STEEL, 5, 16, 1, 2), box(STEEL, 4, 18, 1, 1)].join(""),
  bottle: [box(BROWN, 4, 0, 2, 2), box(GREEN, 4, 2, 2, 4), sym(GREEN, 5, 5, 4, 5, 2, 9, 2, 19, 5, 19), box(WHITE, 2, 12, 6, 4)].join(""),
  candle: [sym(GOLD, 5, 0, 4, 2, 4, 5, 5, 5), box(BLACK, 4.6, 5, 0.8, 1), box(WHITE, 4, 6, 2, 10), box(WHITE, 3, 7, 1, 4), box(GOLD, 1, 16, 8, 3), box(GOLD, 2, 14, 6, 2), box(WHITE, 4, 13, 2, 3)].join(""),
  mouse: [poly(MID, 2, 10, 4, 7, 7, 6, 9, 8, 10, 11, 10, 12, 8, 13, 7, 15, 2, 15, 1, 13), disc(MID, 5.5, 5, 1.9), disc(SKIN, 5.5, 5, 1.1), box(SKIN, 0, 13, 2, 1), box(SKIN, 0, 8, 1, 6), box(SKIN, 0, 7, 2, 1), eyeAt(8, 8), box(SKIN, 9.2, 11, 0.8, 1.2), two(SKIN, 3, 15, 1.6, 1)].join(""),
  ship: [poly(RED, 0, 11, 7, 11, 10, 9, 9, 15, 8, 18, 1, 18), box(WHITE, 1, 7, 6, 4), box(WHITE, 4, 4, 3, 3), box(RED, 2, 2, 2, 5), box(BLACK, 2, 3, 2, 1), ...[2, 4, 6].map((x) => box(BLACK, x, 8, 1, 1)), box(WHITE, 1, 14, 8, 1)].join(""),
  fish: [poly(ORANGE, 0, 2, 3, 6, 5, 3, 8, 3, 10, 7, 10, 9, 8, 13, 5, 13, 3, 10, 0, 14, 0, 11, 1, 8, 0, 5), poly(ORANGE, 4, 3, 5, 0, 7, 0, 7, 3), eyeAt(8, 5), bar(WHITE, 6, 3, 6, 13), box(WHITE, 3, 6, 1, 4), box(ORANGE, 5, 13, 2, 2)].join(""),
  fire: [poly(RED, 4, 0, 6, 3, 7, 7, 8, 7, 9, 3, 10, 8, 10, 14, 8, 18, 6, 19, 3, 19, 1, 17, 0, 13, 0, 5, 1, 8, 2, 9, 3, 7, 4, 4), poly(GOLD, 5, 8, 6, 11, 8, 12, 7, 17, 6, 18, 4, 18, 2, 15, 2, 12, 4, 12)].join(""),
  lightning: [poly(GOLD, 4, 0, 9, 0, 6, 7, 10, 7, 2, 19, 4, 11, 0, 11)].join(""),
  moon: [poly(GOLD, 6, 0, 3, 1, 1, 5, 1, 13, 3, 17, 6, 19, 9, 17, 9, 15, 6, 14, 5, 11, 5, 7, 6, 4, 9, 3, 9, 1), box(WHITE, 2, 6, 1, 6)].join(""),
  bread: [poly(BROWN, 0, 7, 2, 4, 8, 4, 10, 7, 10, 13, 9, 15, 1, 15, 0, 13), ...[2, 4.6, 7.2].map((x) => poly(GOLD, x, 5, x + 1, 5, x + 0.6, 9, x - 0.6, 9)), box(DARK, 1, 14, 8, 1)].join(""),
  coin: [disc(GOLD, 5, 9.5, 4.7), disc(BLACK, 5, 9.5, 3.6), disc(GOLD, 5, 9.5, 3.1), box(BROWN, 4, 5, 2, 9), box(BROWN, 3, 5, 1, 1), box(BROWN, 3, 13, 4, 1)].join(""),
  cup: [box(WHITE, 0, 3, 7, 14), box(WHITE, 1, 17, 5, 2), box(WHITE, 7, 5, 2, 2), box(WHITE, 9, 6, 1, 8), box(WHITE, 7, 13, 2, 2), box(BROWN, 1, 3, 5, 2), box(CYAN, 0, 9, 7, 2)].join(""),
  telephone: [poly(RED, 0, 3, 2, 0, 8, 0, 10, 3, 10, 7, 7, 7, 7, 4, 3, 4, 3, 7, 0, 7), poly(RED, 3, 6, 7, 6, 8, 9, 10, 14, 10, 19, 0, 19, 0, 14, 2, 9), disc(WHITE, 5, 13, 2.2), disc(RED, 5, 13, 0.9), box(BLACK, 3, 4.6, 4, 1)].join(""),
  guitar: [box(BROWN, 4, 0, 2, 9), box(BROWN, 3, 0, 4, 2), sym(GOLD, 5, 7, 3, 7, 2, 9, 3, 12, 1, 14, 1, 17, 3, 19, 5, 19), disc(BLACK, 5, 12, 0.9), box(BROWN, 3, 16, 4, 1), box(BLACK, 4.7, 2, 0.5, 8)].join(""),
  fishingRod: [bar(BROWN, 0, 18, 6, 1), box(BROWN, 6, 0, 3, 1), box(STEEL, 8, 1, 0.9, 8), poly(STEEL, 7, 13, 7, 16, 9, 19, 9, 17, 10, 16, 10, 12, 9, 9, 8, 9), box(BLACK, 8, 11, 1, 1)].join(""),
  squirrel: [poly(ORANGE, 0, 3, 1, 0, 3, 0, 4, 3, 3, 6, 4, 10, 4, 16, 2, 15, 0, 10), poly(ORANGE, 5, 9, 6, 4, 6, 2, 7, 3, 8, 3, 9, 5, 10, 6, 10, 8, 8, 9, 8, 14, 9, 17, 9, 19, 3, 19, 3, 15), eyeAt(8, 4), poly(WHITE, 7, 9, 8, 10, 8, 15, 6, 15), box(WHITE, 1, 2, 1, 7), box(ORANGE, 8, 11, 1, 1)].join(""),
  monkey: [poly(BROWN, 2, 8, 6, 8, 7, 13, 7, 19, 5, 19, 5, 16, 4, 19, 1, 19, 2, 14), box(BROWN, 0, 15, 2, 1), box(BROWN, 0, 9, 1, 7), box(BROWN, 0, 8, 2, 1), round(BROWN, 3, 0, 6, 8), box(BROWN, 2, 3, 1, 2), box(SKIN, 6, 2, 3, 3), box(SKIN, 5, 5, 5, 2), box(BLACK, 7, 3, 1, 1.3), bar(BROWN, 6, 8, 8, 13), box(SKIN, 8, 12, 2, 1.4), box(SKIN, 4, 10, 2, 4)].join(""),
  sun: [disc(GOLD, 5, 9.5, 2.9), box(GOLD, 4, 0, 2, 2.4), box(GOLD, 4, 17, 2, 2), two(GOLD, 0, 8, 1, 3), two(GOLD, 1, 2, 1, 2.4), two(GOLD, 1, 15, 1, 2), disc(ORANGE, 5, 9.5, 1.7)].join(""),
  ring: [poly(CYAN, 4, 0, 6, 0, 7, 2, 5, 6, 3, 2), hoop(GOLD, 5, 12.4, 3.2, 2.1)].join(""),
  drum: [poly(RED, 0, 7, 10, 7, 9, 18, 1, 18), box(GOLD, 0, 6, 10, 2), box(GOLD, 1, 16, 8, 2), bar(GOLD, 2, 8, 4, 16), bar(GOLD, 7, 8, 5, 16), bar(WHITE, 1, 0, 4, 5), bar(WHITE, 8, 0, 5, 5)].join(""),
  flag: [box(BROWN, 0, 0, 1, 19), poly(RED, 1, 1, 4, 0, 7, 2, 10, 1, 10, 10, 7, 11, 4, 9, 1, 10), bar(BLACK, 4, 2, 4, 8, 0.5), bar(BLACK, 7, 3, 7, 9, 0.5)].join(""),
  rock: [poly(MID, 0, 13, 2, 6, 5, 4, 8, 6, 10, 12, 10, 17, 1, 17), poly(STEEL, 2, 7, 5, 4, 7, 6, 4, 9), bar(BLACK, 5, 10, 7, 15, 0.8), box(BLACK, 2, 13, 2, 1)].join(""),
  cloud: [poly(WHITE, 0, 11, 0, 9, 1, 7, 3, 7, 3, 4, 4, 2, 6, 2, 7, 4, 7, 6, 9, 6, 10, 8, 10, 12, 9, 14, 1, 14), poly(CYAN, 0, 11, 10, 11, 9, 14, 1, 14), box(WHITE, 2, 11, 2, 1), box(WHITE, 6, 11, 2, 1), box(CYAN, 3, 7, 1, 2), box(CYAN, 7, 6, 1, 2)].join(""),
  ghost: [sym(WHITE, 5, 0, 3, 0, 1, 4, 1, 19, 2, 19, 3, 16, 4, 19, 5, 16), two(WHITE, 0, 8, 1, 4), two(BLACK, 3, 4, 1, 3), sym(BLACK, 5, 9, 4, 9, 4, 12, 5, 12)].join(""),
  camel: [poly(ORANGE, 1, 11, 1, 7, 2, 3, 3, 3, 4, 7, 5, 3, 6, 3, 7, 8, 7, 13, 1, 13), poly(ORANGE, 6, 10, 7, 9, 7, 2, 8, 1, 10, 3, 10, 5, 8, 5, 8, 11, 6, 13), ...[1, 2, 5, 6].map((x) => box(x % 4 === 2 || x === 5 ? BROWN : ORANGE, x, 12, 1, 7)), box(ORANGE, 0, 8, 1, 4), eyeAt(8, 1)].join(""),
  lizard: [poly(GREEN, 0, 17, 0, 14, 2, 10, 4, 8, 7, 8, 8, 6, 10, 7, 10, 9, 8, 11, 6, 13, 3, 13, 1, 17), box(GREEN, 3, 12, 1, 4), box(GREEN, 2, 15, 2, 1), box(GREEN, 6, 12, 1, 4), box(GREEN, 6, 15, 2, 1), eyeAt(8, 6), box(GOLD, 4, 9, 1, 1), box(GOLD, 6, 9, 1, 1)].join(""),
  pickaxe: [box(BROWN, 4, 2, 2, 17), poly(STEEL, 0, 7, 1, 3, 4, 0, 6, 0, 9, 3, 10, 7, 8, 5, 6, 4, 4, 4, 2, 5)].join(""),
  hammer: [box(BROWN, 4, 5, 2, 14), box(STEEL, 0, 0, 3, 7), box(STEEL, 3, 1, 4, 5), poly(STEEL, 7, 1, 8, 1, 10, 4, 10, 7, 8, 4, 7, 4), box(BLACK, 3, 1, 0.7, 5)].join(""),
  shipWheel: [moving("spin", "turn", 5, 9.5, 90, box(BROWN, 4, 0, 2, 19) + box(BROWN, 0, 8, 10, 3) + two(BROWN, 1, 2, 1, 2) + two(BROWN, 1, 15, 1, 2) + disc(BROWN, 5, 9.5, 3.8) + disc(BLACK, 5, 9.5, 2.6) + box(BROWN, 4.5, 3, 1, 13) + box(BROWN, 2, 8.6, 6, 2) + disc(GOLD, 5, 9.5, 1))].join(""),
  skull: [poly(WHITE, 2, 0, 8, 0, 10, 4, 10, 11, 8, 14, 8, 19, 2, 19, 2, 14, 0, 11, 0, 4), two(BLACK, 2, 6, 2, 5), box(BLACK, 4.5, 11, 1, 2.4), two(BLACK, 3.3, 15.6, 0.9, 3.4)].join(""),
  anchor: [box(STEEL, 4, 0, 2, 19), box(STEEL, 3, 0, 4, 1.5), box(STEEL, 1, 4, 8, 2), two(STEEL, 0, 11, 2, 5), two(STEEL, 0, 10, 1, 2), box(STEEL, 1, 16, 8, 2)].join(""),
  streetLamp: [box(GREY, 4, 7, 2, 12), box(GREY, 2, 17, 6, 2), poly(GREY, 4, 0, 6, 0, 8, 3, 2, 3), poly(GOLD, 2, 3, 8, 3, 7, 8, 3, 8)].join(""),
  crow: [two(GOLD, 3, 15, 1, 4), box(GOLD, 5, 15, 1, 4), poly(GREY, 5, 2, 7, 1, 8, 2, 8, 6, 8, 11, 6, 15, 3, 16, 0, 17, 0, 13, 2, 9, 5, 6), poly(GOLD, 8, 3, 10, 4, 10, 5, 8, 6), box(WHITE, 6, 3, 1, 1.4)].join(""),
  ore: [poly(MID, 0, 13, 2, 5, 5, 3, 8, 5, 10, 11, 10, 17, 1, 17), box(GOLD, 3, 6, 2, 2), box(GOLD, 6, 8, 2, 2), box(GOLD, 2, 11, 2, 2), box(GOLD, 5, 13, 2, 2), box(WHITE, 3, 6, 1, 1), box(WHITE, 6, 8, 1, 1)].join(""),
  spikes: [...[0, 4, 8].map((x) => box(STEEL, x, 8, 2, 7) + box(STEEL, x, 2, 1, 6)), box(GREY, 0, 15, 10, 4)].join(""),
  treeTrunk: [poly(BROWN, 2, 2, 8, 2, 8, 14, 10, 18, 10, 19, 0, 19, 0, 18, 2, 14), poly(TAN, 2, 2, 4, 0, 6, 0, 8, 2, 6, 4, 4, 4), bar(BLACK, 4, 7, 3, 15, 0.8), bar(BLACK, 6, 6, 6, 13, 0.8)].join(""),
  rails: [...[2, 7, 12].map((y) => box(BROWN, 0, y, 10, 2.4)), two(STEEL, 2, 0, 1, 17)].join(""),
  woodenBridge: [two(BROWN, 0, 2, 1, 15), two(BROWN, 3, 3, 1, 6), box(BROWN, 0, 4, 10, 1.4), box(BROWN, 0, 9, 10, 3), ...[2, 4, 6, 8].map((x) => box(BLACK, x, 9, 0.5, 3)), two(BROWN, 2, 12, 1, 5)].join(""),
  book: [box(RED, 0, 1, 9, 15), box(WHITE, 1, 14, 9, 3), box(RED, 0, 17, 10, 2), box(RED, 0, 1, 1, 18), box(BLACK, 1, 1, 0.9, 13), box(WHITE, 4, 4, 3, 1), box(WHITE, 3, 6, 5, 1), box(BLACK, 1, 15, 8, 0.6)].join(""),
  snowflake: [box(CYAN, 4, 0, 2, 19), bar(CYAN, 0, 4, 8, 14, 2), bar(CYAN, 8, 4, 0, 14, 2), two(CYAN, 3, 2, 1, 1), two(CYAN, 3, 16, 1, 1), box(WHITE, 4, 8, 2, 3)].join(""),
  scissors: [bar(STEEL, 1, 0, 6, 11, 1.4), bar(STEEL, 7.6, 0, 2.6, 11, 1.4), hoop(RED, 2.2, 14.6, 2.2, 1), hoop(RED, 7.8, 14.6, 2.2, 1), box(BLACK, 4.6, 7, 0.9, 1)].join(""),
  airplane: [poly(WHITE, 0, 8, 1, 7, 8, 7, 10, 9, 10, 11, 8, 12, 2, 12, 0, 10), poly(BLUE, 0, 2, 1, 2, 3, 7, 0, 8), poly(BLUE, 4, 10, 7, 10, 4, 17, 2, 17), poly(BLUE, 5, 7, 6, 7, 4, 3, 3, 3), ...[3, 5, 7].map((x) => box(BLACK, x, 8, 1, 1)), box(BLUE, 8, 8, 1, 1.4)].join(""),
  computer: [round(STEEL, 0, 0, 10, 12, 0.5, 1), box(BLUE, 1, 2, 8, 8), box(WHITE, 2, 3, 3, 1), box(WHITE, 2, 5, 5, 1), box(WHITE, 2, 7, 1, 1), box(STEEL, 4, 12, 2, 2), box(STEEL, 0, 14, 10, 5), box(BLACK, 1, 15, 8, 0.9), box(BLACK, 1, 17, 5, 0.9), box(BLACK, 7, 17, 2, 0.9)].join(""),
  joystick: [round(GREY, 0, 11, 10, 8, 1, 2), box(RED, 1, 12, 2, 3), box(STEEL, 4, 5, 2, 8), box(STEEL, 3, 11, 4, 1), disc(RED, 5, 3.4, 1.7), box(STEEL, 0, 17, 10, 1)].join(""),
  shield: [sym(STEEL, 5, 0, 0, 1, 0, 10, 2, 16, 5, 19), sym(RED, 5, 2, 1, 3, 1, 10, 3, 15, 5, 17), box(STEEL, 4, 1, 2, 17), box(STEEL, 1, 7, 8, 2.4)].join(""),
  crate: [box(BROWN, 0, 0, 10, 19), box(BLACK, 2, 3, 6, 13), box(TAN, 2, 4, 6, 11), bar(BROWN, 2, 13, 6, 3, 2), ...[6, 9, 12].map((y) => box(BLACK, 2, y, 6, 0.6)), bar(BROWN, 2, 13, 6, 3, 2), two(BLACK, 0.5, 1, 0.6, 1), two(BLACK, 0.5, 17, 0.6, 1)].join(""),
  iceCream: [disc(SKIN, 5, 5, 2.6), box(SKIN, 2, 6, 6, 4), box(WHITE, 4, 2, 1, 3), poly(ORANGE, 2, 10, 8, 10, 6, 19, 4, 19), bar(BLACK, 3, 10, 5, 16, 0.6), bar(BLACK, 6.4, 10, 4.4, 16, 0.6), box(BLACK, 2, 9.6, 6, 0.7)].join(""),
};
const kebab = (name) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
/** Every figure as the inside of an <svg>. */
export const figures = Object.fromEntries([
  ...Object.entries(people).map(([name, body]) => [`${kebab(name)}-figure`, { body }]),
  ...Object.entries(beasts).map(([name, body]) => [`${kebab(name)}-figure`, { body }]),
  ...Object.entries(animals).map(([name, body]) => [`${kebab(name)}-side`, { body }]),
  ...Object.entries(things).map(([name, body]) => [kebab(name), { body }]),
]);
