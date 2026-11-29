export function progress(frame, start, length) {
  return Math.max(0, Math.min(1, (frame - start) / length));
}

export function easeOut(t) {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - (1 - clamped) ** 3;
}

export function easeInOut(t) {
  const clamped = Math.max(0, Math.min(1, t));
  return clamped < 0.5
    ? 4 * clamped ** 3
    : 1 - ((-2 * clamped + 2) ** 3) / 2;
}

export function countUp(frame, start, length, target) {
  return Math.round(easeOut(progress(frame, start, length)) * target);
}

export function seededRandom(key) {
  let seed = 0x811c9dc5;
  for (let index = 0; index < key.length; index += 1) {
    seed ^= key.charCodeAt(index);
    seed = Math.imul(seed, 0x01000193);
  }

  return function random() {
    let value = (seed += 0x6d2b79f5);
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
