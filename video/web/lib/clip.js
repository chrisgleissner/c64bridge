// Which recorded frame a C64 pane shows (SPEC.md section 7.1).

export const PAL_HZ = 50.1246;
export const VIDEO_FPS = 50;

/** The emulated frame that belongs to video frame `videoFrames` of a clip. */
export function emulatedFrame(videoFrames) {
  return Math.round((videoFrames / VIDEO_FPS) * PAL_HZ);
}

/**
 * The frames of a clip in a shot.json. `clip` selects by `mark` (a name the shot script set), or by `from`, a
 * transition name with an optional offset ("boss+100"), or neither (the whole shot). `frames` limits the length and
 * `skip` leaves out leading frames.
 */
export function clipRange(shot, clip) {
  let first = 0;
  let count = shot.frames;
  if (clip.mark !== undefined) {
    const mark = shot.marks?.[clip.mark];
    if (!mark) throw new Error(`shot ${clip.shot} has no mark ${clip.mark}`);
    ({ first, count } = mark);
  } else if (clip.from !== undefined) {
    const [, state, offset] = /^([A-Za-z]+)([+-]\d+)?$/.exec(clip.from) ?? [];
    const transition = shot.transitions?.find((entry) => entry.state === state);
    if (!transition) throw new Error(`shot ${clip.shot} has no transition ${clip.from}`);
    first = transition.frame + Number(offset ?? 0);
    count = shot.frames - first;
  }
  first += clip.skip ?? 0;
  count -= clip.skip ?? 0;
  if (clip.frames !== undefined) count = Math.min(count, clip.frames);
  if (first < 0 || count < 1 || first + count > shot.frames) throw new Error(`clip ${JSON.stringify(clip)} lies outside shot ${clip.shot}`);
  return { first, count };
}

/** The frame file index `videoFrames` after the clip started: held at the last frame, or repeated with `loop`. */
export function clipFrame(range, videoFrames, loop = false) {
  const n = emulatedFrame(Math.max(0, videoFrames));
  return range.first + (loop ? n % range.count : Math.min(n, range.count - 1));
}
