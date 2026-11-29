// Shot `preset` (SCRIPT.md): a built-in example score is played, and VICE records the sound.
import { alignToFirstNote, recordPlaying } from "./midi.mjs";

/** S09 plays 18 s of this recording from its first note (900 frames), so the shot waits longer than that. */
const WAIT_MS = 20000;
const NEEDED_SECONDS = 18;

export default {
  name: "preset",
  async run(shot) {
    await shot.tool("c64_memory", { op: "wait_for_text", pattern: "READY.", timeoutMs: 15000 });
    const played = await shot.call(1, "c64_sound", { op: "play_preset", preset: "chiptune_drive" });
    if (played.data?.title !== "Neon Run" || played.data.results?.[0]?.success !== true) throw new Error(`call 1: ${played.text.slice(0, 600)}`);
    // The tools/list response is elided from the trace; S09 counts the example scores of this schema.
    const names = findEnum(shot.client.lists.tools.find((tool) => tool.name === "c64_sound")?.inputSchema, "chiptune_drive");
    if (!names) throw new Error("tools/list names no preset enum for c64_sound");
    shot.extra.presets = names;
    await recordPlaying(shot, WAIT_MS);
    shot.afterRecording = (wav) => alignToFirstNote(shot, wav, NEEDED_SECONDS);
  },
};

/** The first enum in a JSON schema that contains `member`. */
export function findEnum(schema, member) {
  if (!schema || typeof schema !== "object") return undefined;
  if (Array.isArray(schema.enum) && schema.enum.includes(member)) return schema.enum;
  for (const value of Object.values(schema)) {
    const found = findEnum(value, member);
    if (found) return found;
  }
  return undefined;
}
