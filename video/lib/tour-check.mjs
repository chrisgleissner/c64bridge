// Check 19 (SPEC.md section 11.1): the stations of the toolbox map are the tools of the recorded tools/list, and the
// operation chips of each station are that tool's recorded operations.
import { toolStations } from "../web/components/tour.js";

const toolboxOf = (timeline) => timeline?.scenes?.flatMap((scene) => scene.beats ?? []).find((beat) => beat.do === "toolbox");

/**
 * timeline   the compiled full cut
 * toolOps    facts.toolOps: [{ name, description, ops }] from the lists shot
 * view       what the map shows: [{ tool, ops }]; by default the model that the component draws
 */
export function checkTour({ timeline, toolOps, view } = {}) {
  const toolbox = toolboxOf(timeline);
  // The registry can run before the toolbox scene and the recorded list are present.
  if (!toolbox && toolOps === undefined && view === undefined) return [];
  if (!toolOps?.length) return ["tool coverage: no recorded tools/list"];
  if (!toolbox && !view) return ["tool coverage: the timeline has no toolbox beat"];
  const shown = view ?? toolStations(toolbox.zones, toolOps);
  const failures = [];
  const names = shown.map((station) => station.tool);
  for (const { name } of toolOps) if (!names.includes(name)) failures.push(`tool coverage: no station for ${name}`);
  shown.forEach((station, i) => {
    const recorded = toolOps.find((tool) => tool.name === station.tool);
    if (!recorded) failures.push(`tool coverage: station ${station.tool} is not in the recorded tools/list`);
    else if (names.indexOf(station.tool) !== i) failures.push(`tool coverage: ${station.tool} has two stations`);
    else if (JSON.stringify(station.ops) !== JSON.stringify(recorded.ops)) failures.push(`tool coverage: the operations of ${station.tool} differ from the recorded tools/list`);
  });
  return failures;
}
