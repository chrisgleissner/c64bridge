const PLACEHOLDER = /\{facts\.([a-zA-Z0-9_.]+)\}/g;

function replaceFacts(value, facts) {
  return value.replace(PLACEHOLDER, (_match, path) => {
    let current = facts;
    for (const part of path.split(".")) {
      if (current === null || current === undefined || !Object.hasOwn(Object(current), part)) {
        throw new Error(`Unknown fact path: facts.${path}`);
      }
      current = current[part];
    }
    if (current === undefined) throw new Error(`Unknown fact path: facts.${path}`);
    return String(current);
  });
}

function replaceStrings(value, facts) {
  if (typeof value === "string") return replaceFacts(value, facts);
  if (Array.isArray(value)) return value.map((item) => replaceStrings(item, facts));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replaceStrings(item, facts)]));
  }
  return value;
}

function wrappedLineCount(text, width) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 1;
  let lines = 1;
  let lineLength = 0;
  for (const word of words) {
    if (lineLength === 0) {
      lineLength = word.length;
    } else if (lineLength + 1 + word.length <= width) {
      lineLength += 1 + word.length;
    } else {
      lines += 1;
      lineLength = word.length;
    }
  }
  return lines;
}

function fail(scene, rule, detail) {
  throw new Error(`Scene ${scene}: ${rule}${detail ? ` (${detail})` : ""}`);
}

/** The beat fields that name a time, in frames. Durations of animations are not among them. */
const BEAT_TIMES = ["delay", "every", "until", "fixAt", "noteAfter", "land", "span", "pauseFrames", "dashed", "experimental", "out", "tiles", "fly"];

/**
 * A beat with its times stretched by `pace`. `authored` is the scene frame of the beat before stretching.
 * A recording that a beat continues (`clip.skip` equal to its own frame) stays continuous.
 */
function paceBeat(beat, authored, at) {
  const result = { ...beat };
  for (const field of BEAT_TIMES) if (typeof result[field] === "number") result[field] = at(result[field]);
  // `from` and `to` of other beats are places on the picture.
  if (["overview", "conversion"].includes(beat.do) && typeof beat.from === "number") result.from = at(beat.from);
  const timed = (list) => list.map((entry) => (typeof entry?.at === "number" ? { ...entry, at: at(entry.at) } : entry));
  for (const field of ["stops", "lines"]) if (Array.isArray(beat[field])) result[field] = timed(beat[field]);
  if (beat.do === "format-losses") result.items = timed(beat.items);
  if (Array.isArray(beat.pulses)) result.pulses = timed(beat.pulses);
  else if (beat.pulses) result.pulses = { ...beat.pulses, from: at(beat.pulses.from), until: at(beat.pulses.until), every: at(beat.pulses.every) };
  if (beat.pull) result.pull = { ...beat.pull, at: at(beat.pull.at) };
  if (beat.clip && beat.clip.skip === authored) result.clip = { ...beat.clip, skip: at(authored) };
  return result;
}

/** A per-cut value of an audio entry (`at`) as the number of this cut, stretched; absent stays absent. */
function paceAudio(audio, cut, at) {
  const entry = (item) => {
    if (item.at === undefined) return item;
    const value = typeof item.at === "object" ? item.at[cut] : item.at;
    return value === undefined ? item : { ...item, at: typeof item.at === "object" ? { ...item.at, [cut]: at(value) } : at(value) };
  };
  return Array.isArray(audio) ? audio.map(entry) : audio && entry(audio);
}

/**
 * `expectedFrames`: the total the cut must have; omit it where the total follows from the timeline itself.
 * A scene's `pace` (full cut only, at least 1) stretches its length and every time in it by that factor.
 */
export function compileCut(doc, cut, facts, expectedFrames) {
  if (cut !== "full" && cut !== "short") throw new Error(`Unknown cut: ${cut}`);

  const scenes = doc.scenes
    .map((scene, position) => ({ scene, position }))
    .filter(({ scene }) => Object.hasOwn(scene, cut))
    .sort((a, b) => {
      const aOrder = a.scene[cut].order ?? a.position + 1;
      const bOrder = b.scene[cut].order ?? b.position + 1;
      return aOrder - bOrder || a.position - b.position;
    });

  let start = 0;
  const compiledScenes = scenes.map(({ scene }) => {
    const cutData = scene[cut];
    const pace = cut === "full" ? scene.pace ?? 1 : 1;
    if (!(Number.isFinite(pace) && pace >= 1)) fail(scene.id, "pace must be a number of at least 1", String(scene.pace));
    const at = (value) => Math.round(value * pace);
    // An even length, so that a draft, which renders every second frame, keeps the duration.
    const frames = pace === 1 ? cutData.frames : 2 * Math.round(cutData.frames * pace / 2);
    const beats = (scene.beats ?? [])
      .filter((beat) => Object.hasOwn(beat.at ?? {}, cut))
      .map((beat) => {
        const compiled = { ...replaceStrings(beat, facts), at: beat.at[cut] };
        return pace === 1 ? compiled : { ...paceBeat(compiled, beat.at[cut], at), at: at(beat.at[cut]) };
      });
    const captions = (scene.captions ?? [])
      .filter((caption) => Object.hasOwn(caption, cut))
      .map((caption) => {
        const [from, to] = caption[cut].map(at);
        return { from, to, text: replaceFacts(caption.text, facts) };
      });

    const byStart = [...captions].sort((a, b) => a.from - b.from);
    let furthestEnd = -Infinity;
    for (let i = 0; i < byStart.length; i += 1) {
      const caption = byStart[i];
      if (caption.to > frames) fail(scene.id, "caption ends after scene", `${caption.to} > ${frames}`);
      if (caption.to - caption.from < 60) fail(scene.id, "caption duration below 60 frames");
      if (caption.text.length / ((caption.to - caption.from) / doc.fps) > 17) {
        fail(scene.id, "caption text exceeds 17 characters per second");
      }
      if (wrappedLineCount(caption.text, cut === "short" ? 32 : 46) > 2) {
        fail(scene.id, `caption wraps to more than two lines at ${cut === "short" ? 32 : 46} characters`);
      }
      if (caption.from < furthestEnd) fail(scene.id, "captions overlap");
      furthestEnd = Math.max(furthestEnd, caption.to);
    }

    const result = {
      id: scene.id,
      title: scene.title,
      ...(scene.chapter === undefined ? {} : { chapter: scene.chapter }),
      ...(scene.card === undefined ? {} : { card: scene.card }),
      ...(scene.restart === undefined ? {} : { restart: scene.restart }),
      ...(scene.section ? { section: scene.section } : {}),
      start,
      frames,
      layout: cutData.layout,
      shots: scene.shots,
      beats,
      captions,
      audio: pace === 1 ? scene.audio : paceAudio(scene.audio, cut, at),
      ...(pace === 1 ? {} : { pace }),
      static: scene.static,
    };
    start += frames;
    return result;
  });

  if (expectedFrames !== undefined && start !== expectedFrames) fail("timeline", "total frames differ from expectedFrames", `${start} !== ${expectedFrames}`);

  return {
    fps: doc.fps,
    cut,
    width: doc.cuts[cut].width,
    height: doc.cuts[cut].height,
    frames: start,
    scenes: compiledScenes,
  };
}
