// Pictures that are generated, not stored: the same pixels in every run.
import { Jimp } from "jimp";

const hash = (a, b, seed) => {
  let v = (a * 374761393 + b * 668265263 + seed * 1442695041) | 0;
  v = Math.imul(v ^ (v >>> 13), 1274126177);
  return ((v ^ (v >>> 16)) >>> 0) / 4294967295;
};
const smooth = (t) => t * t * (3 - 2 * t);
const noise = (x, y, size, seed) => {
  const X = Math.floor(x / size), Y = Math.floor(y / size), fx = smooth(x / size - X), fy = smooth(y / size - Y);
  return (hash(X, Y, seed) * (1 - fx) + hash(X + 1, Y, seed) * fx) * (1 - fy)
    + (hash(X, Y + 1, seed) * (1 - fx) + hash(X + 1, Y + 1, seed) * fx) * fy;
};
const photo = (x, y) => [1, 2, 3].map((c) => Math.max(0, Math.min(255, noise(x, y, 48, c) * 200 + noise(x, y, 7, c + 8) * 70 - 10)));

// Many hues that change from line to line: what a colour change on every raster line is for.
const sunset = (x, y) => ((x - 200) ** 2 + (y - 90) ** 2 < 1600
  ? [255, 230 - (y - 50), 90]
  : y < 130 + noise(x, 0, 40, 3) * 30
    ? [60 + y * 1.4, 40 + y * 0.6 + noise(x, y, 30, 5) * 40, 200 - y]
    : [20 + noise(x, y, 6, 7) * 60, 40 + noise(x, y, 3, 9) * 90, 30 + (y - 130)]);
const plasma = (x, y) => [0, 2, 4].map((phase) => 128 + 120 * Math.sin(x / 23 + phase) * Math.cos(y / 17 + phase / 2));

// The left 24 pixels have one palette colour per line (black, white and the palette's yellow), the rest changes as in sunset.
const banded = (x, y) => (x >= 24 ? sunset(x, y) : [[0, 0, 0], [255, 255, 255], [255, 255, 70]][Math.floor(y / 7) % 3]);
// Few colours, two of them in the left 24 pixels.
const blocks = (x, y) => (x < 12 ? [175, 60, 88] : y < 60 ? [44, 61, 236] : x < 200 ? [255, 255, 70] : [98, 212, 50]);

/** name -> [width, height, pixel(x, y) -> [r, g, b] or [r, g, b, a]] */
export const SYNTHETIC = {
  sunset: [320, 200, sunset],
  plasma: [320, 200, plasma],
  banded: [320, 200, banded],
  blocks: [320, 200, blocks],
  gradient: [320, 200, (x, y) => [(x * 255) / 319, (y * 255) / 199, 255 - (x * 255) / 319]],
  photo: [320, 200, photo],
  flat: [320, 200, (x, y) => (x < 107 ? [200, 120, 40] : x < 213 ? (y < 100 ? [40, 140, 160] : [120, 200, 230]) : y < 60 ? [90, 30, 90] : [60, 100, 40])],
  transparent: [320, 200, (x, y) => [...photo(x, y), (x - 160) ** 2 + (y - 100) ** 2 < 8100 ? 255 : 0]],
  tiny: [8, 5, (x, y) => [x * 36, y * 60, 200 - x * 20]],
  huge: [1600, 1000, (x, y) => photo(x / 5, y / 5)],
};

export async function writeSynthetic(name, file) {
  const [width, height, pixel] = SYNTHETIC[name];
  const image = new Jimp({ width, height, color: 0x000000ff });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a = 255] = pixel(x, y);
      image.bitmap.data.set([Math.round(r), Math.round(g), Math.round(b), a], (y * width + x) * 4);
    }
  }
  await image.write(file);
}
