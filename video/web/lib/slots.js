// Which beats of a scene are drawn at a scene frame. Pure.
//
// A beat is drawn from `at` (until `until`, exclusive, if set). Beats share the slot that their component or their
// `slot` field names: a beat replaces the earlier beats of its slot, unless it says `keep: true`.

/** Returns Map<slot, beats in the order in which they started>. */
export function visibleBeats(beats, frame, slotOf) {
  const started = beats
    .map((beat, order) => ({ beat, order }))
    .filter(({ beat }) => beat.at <= frame)
    .sort((a, b) => a.beat.at - b.beat.at || a.order - b.order);
  const slots = new Map();
  for (const { beat } of started) {
    const slot = slotOf(beat);
    if (!beat.keep || !slots.has(slot)) slots.set(slot, []);
    slots.get(slot).push(beat);
  }
  // `until` is applied after replacement, so an ended beat does not bring back the beats it replaced.
  for (const [slot, list] of slots) {
    const live = list.filter((beat) => beat.until === undefined || frame < beat.until);
    if (live.length) slots.set(slot, live);
    else slots.delete(slot);
  }
  return slots;
}

/** The components that put text into a panel; the C64 picture and the oscilloscope form the other focus group. */
export const PANEL_COMPONENTS = new Set(["title", "prompt", "command", "chips", "program", "quote", "steps", "end-panel"]);
const PICTURE_COMPONENTS = new Set(["c64", "scope"]);

const focusGroup = (beat) => {
  if (beat.do === "focus") return beat.on;
  if (beat.focus === false) return undefined;
  if (PANEL_COMPONENTS.has(beat.do)) return "panel";
  return PICTURE_COMPONENTS.has(beat.do) ? "pane" : undefined;
};

/** The changes of focus of a scene, in order: [{ at, on }]. At the same frame a panel wins over the picture. */
export function focusChanges(beats) {
  const events = beats.map((beat) => ({ at: beat.at, on: focusGroup(beat), dim: beat.dim, keepRunning: beat.keepRunning })).filter((event) => event.on)
    .sort((a, b) => a.at - b.at || (a.on === "panel") - (b.on === "panel"));
  return events.reduce((changes, event) => {
    if (changes.at(-1)?.at === event.at) changes.pop();
    if (changes.at(-1)?.on !== event.on || changes.at(-1)?.dim !== event.dim || changes.at(-1)?.keepRunning !== event.keepRunning) changes.push(event);
    return changes;
  }, []);
}

/**
 * What has the focus at `frame`, and since when: { on: "pane" | "panel", at }. From a beat with `payoff: true` until its
 * `until`, or the end of the scene, the focus is { on: "payoff", at, beat }: the picture and that beat's panel.
 */
export function focusAt(beats, frame) {
  const payoff = beats.find((beat) => beat.payoff && beat.at <= frame && (beat.until === undefined || frame < beat.until));
  if (payoff) return { on: "payoff", at: payoff.at, beat: payoff };
  return focusChanges(beats).filter((change) => change.at <= frame).at(-1) ?? { on: "pane", at: 0 };
}

/** Whether `beat`, in the focus group `group` ("pane", "panel" or none), is drawn without the focus. */
export function isDimmed(focus, group, beat) {
  if (group === undefined) return false;
  if (focus.on === "payoff") return group !== "pane" && beat !== focus.beat;
  return group !== focus.on;
}
