// Acceptance check 15 (REVIEW.md U20, U21): every caption, every text of a panel and every state of a diagram or map
// stays fully visible and at rest long enough to read. Full cut: at least `2 s + words / 2`, never less than 3 s; the
// Short: at least `1.5 s + words / 2.5`, never less than 2.5 s. An overview of the tools rests at least 6 s, and 3 s
// when it is seen again. It works on the compiled timeline alone.
import { OPEN, TOUR, tourPlan } from "../web/components/tour.js";
import { restStates } from "../web/lib/architecture.js";
import { focusChanges, PANEL_COMPONENTS } from "../web/lib/slots.js";

/** Frames of the wipe with which a text appears, and of the fade at the end of a scene (web/app.js). */
export const WIPE_FRAMES = 6;
export const SCENE_FADE_FRAMES = 10;
/** The corrected line of a program is rewritten during these frames (web/components/agent.js). */
const REWRITE_FRAMES = 52;

export const countWords = (text) => String(text).split(/\s+/).filter((word) => /[A-Za-z0-9]/.test(word)).length;
export const requiredSeconds = (words) => Math.max(3, 2 + words / 2);
/** The Short keeps its faster rule (U1): U25 keeps it snappy, and its scenes are not paced. */
export const requiredShortSeconds = (words) => Math.max(2.5, 1.5 + words / 2.5);
/** An overview of all tools, and the same overview seen again between two of its zones. */
export const OVERVIEW_SECONDS = Object.freeze({ first: 6, again: 3 });

/** The texts of a panel beat: [{ text, delay }], `delay` in frames after the beat started. */
function textsOf(beat) {
  switch (beat.do) {
    case "title": return [{ text: beat.text, delay: beat.delay ?? 0 }];
    case "prompt": return [{ text: `${beat.label ?? "example prompt"} ${beat.text}`, delay: 0 }];
    case "command": return [{ text: beat.text, delay: 0 }];
    case "chips": return [{ text: beat.items.join(" "), delay: (beat.items.length - 1) * (beat.every ?? 15) }];
    // Code: only a rewritten line is highlighted, and its words come from the trace, so the minimum applies.
    case "program": return [{ text: "", delay: beat.fix ? REWRITE_FRAMES : 0 }];
    case "quote": return [{ text: [beat.title, ...beat.show].join(" "), delay: 0 }];
    case "steps": return beat.steps.map((step, i) => ({ text: step.text, delay: i * (beat.every ?? 60) }));
    // The lines of the technical layer, the targets' names among them, need no reading time.
    case "end-panel": {
      const lines = beat.lines.filter((line) => !line.secondary && line.text !== undefined);
      return [{ text: lines.map((line) => line.text).join(" "), delay: Math.max(0, ...lines.map((line) => line.at ?? 0)) }];
    }
    // The why line is fully visible from frame 45 of the card (ROUND2.md section 4).
    case "chapter-card": return [{ text: beat.why, delay: 40 }];
    // The rows enter one per beat of the drive bed (22 frames) and leave with the move to the indicator.
    case "overview": return [{ text: beat.rows.join(" "), delay: beat.from + 11 + 22 * (beat.rows.length - 1), until: beat.fly },
      ...(beat.targets ? [{ text: beat.targets.join(" "), delay: beat.tiles, until: beat.fly }] : [])];
    case "agent-window": return [{ text: `${beat.label} ${beat.text}`, delay: 0 }];
    case "pane-tag": return [{ text: beat.text, delay: 0 }];
    default: return [];
  }
}

/**
 * The states of the diagrams and maps of a scene: [{ name, words, rests: [[from, to]], least? }] in scene frames. A
 * state passes when its longest rest is long enough for its words, and for `least` seconds where that is given.
 */
export function pictureStates(scene) {
  const states = [];
  for (const beat of scene.beats) {
    // The full diagram; the reduced form beside a panel changes nothing that is read.
    if (beat.do === "architecture" && beat.zoom !== 0) {
      for (const state of restStates(scene.pace ?? 1)) {
        states.push({ name: state.name, words: countWords(state.texts.join(" ")), least: state.overview,
          rests: state.rests.map(([from, to]) => [beat.at + from, Math.min(scene.frames, beat.at + to)]) });
      }
    }
    if (beat.do !== "toolbox") continue;
    const plan = tourPlan(beat.zones, scene.pace ?? 1);
    const names = countWords(beat.zones.map((zone) => zone.name).join(" "));
    const add = (name, words, from, to, least) => states.push({ name, words, least, rests: [[beat.at + from, beat.at + to]] });
    add("tool map", names, OPEN.landed, plan.zones[0].start, OVERVIEW_SECONDS.first);
    plan.zones.forEach((zone, z) => {
      const next = plan.zones[z + 1];
      if (next) add(`tool map after ${beat.zones[z].name}`, 0, zone.end, next.start, OVERVIEW_SECONDS.again);
      zone.stations.forEach((station, k) => {
        // The heading of the card: the zone, the tool and the number of its operations.
        const words = countWords(`${beat.zones[z].name} ${beat.zones[z].stations[k].tool} 0 operations`);
        add(`card ${beat.zones[z].stations[k].tool}`, words, Math.max(station.from + TOUR.change, zone.start + TOUR.move), zone.stations[k + 1]?.from ?? zone.out);
      });
    });
    add("tool map at the end", names, plan.zones.at(-1).end, scene.frames - beat.at - SCENE_FADE_FRAMES, OVERVIEW_SECONDS.first);
  }
  return states;
}

/** timelines: { cut: compiled timeline }. Returns one failure per text that is not visible long enough. */
export function checkReadingTime(timelines) {
  const failures = [];
  let checked = 0;
  for (const [cut, timeline] of Object.entries(timelines)) {
    for (const scene of timeline.scenes) {
      const last = scene.start + scene.frames === timeline.frames;
      const end = scene.frames - (last ? 0 : SCENE_FADE_FRAMES);
      const check = (what, from, to, text) => {
        checked += 1;
        const seconds = Math.max(0, to - from - WIPE_FRAMES) / timeline.fps;
        const needed = (cut === "short" ? requiredShortSeconds : requiredSeconds)(countWords(text));
        if (seconds + 1e-9 < needed) failures.push(`${cut} ${scene.id}: ${what} is readable for ${seconds.toFixed(2)} s, ${needed.toFixed(2)} s required`);
      };
      const secondary = (item) => item.secondary === true || item["data-secondary"] === true;
      for (const caption of scene.captions ?? []) {
        if (!secondary(caption)) check(`caption "${caption.text}"`, caption.from, Math.min(caption.to, end), caption.text);
      }
      for (const state of pictureStates(scene)) {
        checked += 1;
        const seconds = Math.max(...state.rests.map(([from, to]) => to - from)) / timeline.fps;
        const needed = Math.max(state.words ? requiredSeconds(state.words) : OVERVIEW_SECONDS.again, state.least ?? 0);
        if (seconds + 1e-9 < needed) failures.push(`${cut} ${scene.id}: ${state.name} rests for ${seconds.toFixed(2)} s, ${needed.toFixed(2)} s required`);
      }
      const dimmed = focusChanges(scene.beats).filter((change) => change.on === "pane").map((change) => change.at);
      for (const beat of scene.beats) {
        if (secondary(beat)) continue;
        // A panel text ends when another beat takes its place or when the focus moves to the picture.
        const replaced = PANEL_COMPONENTS.has(beat.do)
          ? [...scene.beats.filter((other) => (PANEL_COMPONENTS.has(other.do) || other.do === "blank") && other.at > beat.at).map((other) => other.at), ...dimmed.filter((at) => at > beat.at)]
          : [];
        const to = Math.min(end, beat.until ?? end, ...replaced);
        for (const { text, delay, until } of textsOf(beat)) check(`${beat.do} "${text.slice(0, 50)}"`, beat.at + delay, Math.min(to, until === undefined ? to : beat.at + until), text);
      }
    }
  }
  if (!checked) return ["no text was checked"];
  return failures;
}
