// A measure of its own for converted pictures, not the one that the converter minimises or reports: the mean CIELAB
// distance (D65) after a Gaussian blur with a standard deviation of 1.5 pixels in linear light.
const WIDTH = 320, HEIGHT = 200, RADIUS = 6;
const raw = Array.from({ length: 2 * RADIUS + 1 }, (_, i) => Math.exp(-((i - RADIUS) ** 2) / (2 * 1.5 ** 2)));
const KERNEL = raw.map((value) => value / raw.reduce((a, b) => a + b));
const linear = (value) => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);

function blurredLab(rgbAt) {
  let image = Float64Array.from({ length: WIDTH * HEIGHT * 3 }, (_, i) => linear(rgbAt(Math.floor(i / 3))[i % 3]));
  for (const [dx, dy] of [[1, 0], [0, 1]]) {
    const out = new Float64Array(image.length);
    for (let p = 0; p < WIDTH * HEIGHT; p += 1) {
      for (let k = -RADIUS; k <= RADIUS; k += 1) {
        const x = Math.max(0, Math.min(WIDTH - 1, (p % WIDTH) + k * dx)), y = Math.max(0, Math.min(HEIGHT - 1, Math.floor(p / WIDTH) + k * dy));
        for (let c = 0; c < 3; c += 1) out[p * 3 + c] += KERNEL[k + RADIUS] * image[(y * WIDTH + x) * 3 + c];
      }
    }
    image = out;
  }
  for (let at = 0; at < image.length; at += 3) {
    const [r, g, b] = image.subarray(at, at + 3);
    const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089);
    image.set([116 * y - 16, 500 * (x - y), 200 * (y - z)], at);
  }
  return image;
}

/** `rgba` is the 320 x 200 source, `pixels` the colour indices of the screen with `palette`. */
export function blurredLabError(rgba, pixels, palette) {
  const source = blurredLab((p) => [rgba[p * 4], rgba[p * 4 + 1], rgba[p * 4 + 2]]);
  const shown = blurredLab((p) => palette[pixels[p]]);
  let sum = 0;
  for (let at = 0; at < source.length; at += 3) sum += Math.hypot(source[at] - shown[at], source[at + 1] - shown[at + 1], source[at + 2] - shown[at + 2]);
  return sum / (WIDTH * HEIGHT);
}
