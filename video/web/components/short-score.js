// The Short's music beat: the SIDSource text of the recorded score, one block per voice in the lane of that voice's
// scope, which turns into the waveform.
import { box, h } from "../lib/dom.js";
import { easeInOut, progress } from "../lib/ease.js";

const COLUMNS = 44;
/** The colours of the three scope lanes (web/components/scope.js). */
const VOICE_COLOURS = [8, 5, 15];
const scores = new Map();

/** The lines of each voice of a SIDSource score, verbatim and cut to the width of a lane: [[line, ...], ...]. */
export function voiceLines(score, columns = COLUMNS) {
  const body = /^voices:\n([\s\S]*?)^timeline:/m.exec(score)?.[1];
  const voices = (body ?? "").split(/^(?= {2}- id:)/m).filter((part) => part.startsWith("  - id:"));
  if (voices.length !== 3) throw new Error("the score does not have three voices");
  return voices.map((voice) => {
    const lines = voice.split("\n");
    const find = (pattern) => lines.find((line) => pattern.test(line))?.trim();
    const wanted = [find(/- id:/), find(/ name:/), find(/ (instrument|role):/), find(/ (groove|steps):/)];
    if (wanted.some((line) => !line)) throw new Error("a voice of the score lacks its name, instrument or notes");
    return wanted.map((line, i) => {
      const shown = i ? `  ${line}` : line;
      return shown.length <= columns ? shown : `${shown.slice(0, columns - 1)}…`;
    });
  });
}

function load(path) {
  const url = `/data/work/${path.split("/work/").at(-1)}`;
  let found = scores.get(url);
  if (!found) {
    found = fetch(url).then(async (response) => {
      if (!response.ok) throw new Error(`cannot load ${url}: ${response.status}`);
      return voiceLines(await response.text());
    });
    scores.set(url, found);
  }
  return found;
}

/**
 * Beat fields: `shot` (its shot.json names the score, `scorePath`), `hold` (frames of the text alone), `turn` (frames
 * in which each block closes onto the middle of its lane and gives way to the scope below it).
 */
export default {
  name: "short-score",
  slot: "overlay",
  async render(ctx, beat, t) {
    const p = easeInOut(progress(t, beat.hold, beat.turn));
    if (p >= 1) return undefined;
    const voices = await load(ctx.shot(beat.shot).info.scorePath);
    return voices.map((lines, i) => {
      const lane = ctx.layout.scopes.voices[i];
      const colour = `var(--ui-${VOICE_COLOURS[i]})`;
      return h("div", {
        class: "short-score", ...(p > 0 ? { "data-moving": true } : {}),
        style: { ...box(lane), "border-color": colour, background: `color-mix(in srgb, var(--panel) ${Math.round(100 * (1 - progress(p, 0.45, 0.55)))}%, transparent)` },
      },
      h("div", { class: "short-score-text mono", style: { opacity: String(1 - progress(p, 0.4, 0.6)), transform: `scaleY(${(1 - 0.96 * p).toFixed(4)})` } },
        lines.map((line, row) => h("div", { ...(p > 0 ? {} : { "data-critical": true, "data-fit": true }), ...(row ? {} : { style: { color: colour } }) }, line))),
      // The text closes into a line in the voice's colour, where the waveform begins.
      p > 0 ? h("div", { class: "short-score-line", style: { background: colour, opacity: String(progress(p, 0.4, 0.4) * (1 - progress(p, 0.8, 0.2))) } }) : undefined);
    });
  },
};
