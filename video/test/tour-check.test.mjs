import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { checkTour } from "../lib/tour-check.mjs";
import { basicError } from "../shots/tour.mjs";
import { CARD_RECT, TOUR, TOUR_END, ZONE_VIEW, ZOOM_CAP, badgeOf, cameraAt, layoutMap, liveAt, tourPlan, toolStations } from "../web/components/tour.js";

const scene = parse(fs.readFileSync(new URL("../timeline.yaml", import.meta.url), "utf8")).scenes.find((entry) => entry.id === "S10");
const { zones } = scene.beats.find((beat) => beat.do === "toolbox");
const toolOps = zones.flatMap((zone) => zone.stations).map(({ tool }) => ({ name: tool, description: "", ops: [`${tool}_a`, `${tool}_b`] }));
const timeline = { scenes: [scene] };

test("check 19: stations and chips equal the recorded tools/list", () => {
  assert.equal(toolOps.length, 17);
  assert.deepEqual(checkTour({ timeline, toolOps }), []);
});

test("check 19 fails on a missing, extra or repeated station and on differing operations", () => {
  const extra = [...toolOps, { name: "c64_new", description: "", ops: [] }];
  assert.match(checkTour({ timeline, toolOps: extra }).join(), /no station for c64_new/);
  assert.match(checkTour({ timeline, toolOps: toolOps.slice(1) }).join(), /c64_program is not in the recorded/);
  const view = toolStations(zones, toolOps);
  assert.match(checkTour({ timeline, toolOps, view: [...view, view[0]] }).join(), /c64_program has two stations/);
  const typed = view.map((station, i) => (i === 0 ? { ...station, ops: station.ops.slice(1) } : station));
  assert.match(checkTour({ timeline, toolOps, view: typed }).join(), /operations of c64_program differ/);
  assert.match(checkTour({ timeline }).join(), /no recorded tools\/list/);
  assert.match(checkTour({ timeline: { scenes: [] }, toolOps }).join(), /no toolbox beat/);
});

test("a badge appears only when the description names where the tool runs", () => {
  assert.equal(badgeOf("VICE resources, snapshots."), "VICE only");
  assert.equal(badgeOf("Grouped entry point for starting and stopping Ultimate streaming sessions."), "Ultimate only");
  assert.equal(badgeOf("Cross-platform PETSCII typing plus native Ultimate keyboard and joystick events."), "VICE and Ultimate");
  assert.equal(badgeOf("Switch between C64U hardware and the VICE emulator."), "VICE and Ultimate");
  assert.equal(badgeOf("Grouped entry point for memory I/O."), undefined);
});

test("the tour fills the scene, and the camera moves once per zone onto the whole zone, left of the card", () => {
  const plan = tourPlan(zones);
  assert.equal(plan.end + TOUR_END, scene.full.frames);
  const { plates, tiles } = layoutMap(zones);
  // One grid: no two tiles or zones overlap.
  const apart = (a, b) => a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
  tiles.forEach((a, i) => tiles.slice(i + 1).forEach((b) => assert.ok(apart(a, b), "tiles overlap")));
  plates.forEach((a, i) => plates.slice(i + 1).forEach((b) => assert.ok(apart(a, b), "zones overlap")));
  // The overview rests between two zones (SPEC.md section 9.3).
  plan.zones.slice(1).forEach((zone, z) => assert.equal(zone.start - plan.zones[z].end, TOUR.rest));
  const inner = { left: ZONE_VIEW.x + ZONE_VIEW.margin, top: ZONE_VIEW.y + ZONE_VIEW.margin, right: ZONE_VIEW.x + ZONE_VIEW.w - ZONE_VIEW.margin, bottom: ZONE_VIEW.y + ZONE_VIEW.h - ZONE_VIEW.margin };
  assert.ok(ZONE_VIEW.x + ZONE_VIEW.w <= CARD_RECT.x);
  plan.zones.forEach((zone, z) => {
    const first = cameraAt(plan, plates, zone.start + 50);
    const fit = Math.min((ZONE_VIEW.w - 2 * ZONE_VIEW.margin) / plates[z].w, (ZONE_VIEW.h - 2 * ZONE_VIEW.margin) / plates[z].h, ZOOM_CAP);
    assert.equal(first.z, fit, `zone ${z} camera scale`);
    // No pan between the stations of a zone.
    for (let f = zone.start + 50; f <= zone.out; f += 1) {
      const camera = cameraAt(plan, plates, f);
      assert.deepEqual([camera.z, camera.x, camera.y, camera.moving, camera.zone], [first.z, first.x, first.y, false, z], `frame ${f}`);
    }
    const plate = plates[z];
    const [left, top] = [plate.x * first.z + first.x, plate.y * first.z + first.y];
    assert.ok(left >= inner.left - 0.01 && left + plate.w * first.z <= inner.right + 0.01, `zone ${z} across`);
    assert.ok(top >= inner.top - 0.01 && top + plate.h * first.z <= inner.bottom + 0.01, `zone ${z} down`);
    assert.equal(cameraAt(plan, plates, zone.start + 49).moving, true);
    assert.equal(cameraAt(plan, plates, zone.out + 29).moving, true);
    assert.deepEqual(zone.stations.map((station) => station.from - zone.start), zone.stations.map((_, k) => 50 + 200 * k));
  });
  assert.deepEqual(cameraAt(plan, plates, plan.end), { z: 1, x: 0, y: 0, moving: false, share: 0, zone: undefined });
  // At a pace every time of the plan is stretched and the camera moves take as long as before.
  const paced = tourPlan(zones, 1.5);
  assert.equal(paced.end, Math.round(plan.end * 1.5));
  paced.zones.forEach((zone, z) => {
    assert.equal(zone.start, Math.round(plan.zones[z].start * 1.5));
    assert.equal(zone.end - zone.out, TOUR.zoomOut);
    if (z > 0) assert.ok(zone.start - paced.zones[z - 1].end >= 150);
  });
});

test("the live picture of a card runs through its segments", () => {
  const live = { shot: "debug", crop: [0, 0, 8, 8], scale: 2, segments: [{ mark: "stopped", frames: 70, tag: "stopped" }, { mark: "resumed", from: 3 }] };
  assert.deepEqual([liveAt(live, 69).part.mark, liveAt(live, 69).tag], ["stopped", "stopped"]);
  assert.deepEqual([liveAt(live, 80).part.mark, liveAt(live, 80).part.frame, liveAt(live, 80).tag], ["resumed", 13, undefined]);
});

test("the tour recording fails on a BASIC error", () => {
  assert.equal(basicError("RUN\n?NOT IMPLEMENTED ERROR IN 10\nREADY."), "?NOT IMPLEMENTED ERROR IN 10");
  assert.equal(basicError("?FILE NOT FOUND  ERROR\nREADY."), "?FILE NOT FOUND  ERROR");
  assert.equal(basicError('LOAD"$",8\nSEARCHING FOR $\nREADY.'), undefined);
});
