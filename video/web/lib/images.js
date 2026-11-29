// Decoded C64 frames, cached by URL. `hash` identifies the picture, so that identical frames are recognised.

const LIMIT = 300;
const cache = new Map();

async function load(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`cannot load ${url}: ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  return { bitmap, hash: `${hash.toString(16)}-${bytes.length}` };
}

export function loadImage(url) {
  let entry = cache.get(url);
  if (entry) cache.delete(url);
  else entry = load(url);
  cache.set(url, entry);
  if (cache.size > LIMIT) cache.delete(cache.keys().next().value);
  return entry;
}
