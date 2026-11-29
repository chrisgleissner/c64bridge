// Stage `derive` (DESIGN.md section 5): from the recorded shots, the README and timeline.yaml to the files the
// renderer, the mix and the package stage read. It fails when a claim of claims.yaml is no longer supported.
//
//   <out>/data/facts.json, palette.json, timeline.<cut>.json   (the renderer's data directory)
//   <out>/captions.<cut>.srt
//   <out>/packets.json                                         the trace lines each scene draws
import fs from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { checkAllClaims, EXPECTED } from "./checks.mjs";
import { buildFacts } from "./facts.mjs";
import { toSrt } from "./srt.mjs";
import { compileCut } from "./timeline.mjs";
import { findMessage, parseTrace } from "../web/lib/trace.js";

export const CUTS = ["full", "short"];

/** For each scene, the trace lines that its beats refer to. Fails when a reference does not resolve. */
export function scenePackets(timeline, traceOf) {
  return Object.fromEntries(timeline.scenes.map((scene) => [scene.id, scene.beats.flatMap((beat) =>
    [beat.ref, beat.fix, ...(beat.refs ?? [])].filter(Boolean).map((ref) => {
      const { record } = findMessage(traceOf(ref.shot), ref);
      return { at: beat.at, component: beat.do, ref, seq: record.seq, bytes: record.bytes };
    }))]));
}

export function claimFailures({ videoRoot, facts, timelineDoc }) {
  const repo = path.dirname(videoRoot);
  const { claims } = parse(fs.readFileSync(path.join(videoRoot, "claims.yaml"), "utf8"));
  return checkAllClaims({ claims, readText: (file) => fs.readFileSync(path.join(repo, file), "utf8"), facts, timelineDoc });
}

/**
 * shots      { name: shot directory }
 * pulseGuard directory with pulse_guard.build.json and .labels.json
 * palette    the palette file the shots were recorded with
 * expected   frames per cut
 */
export function derive({ videoRoot, shots, pulseGuard, palette, outDir, expected = EXPECTED }) {
  const repo = path.dirname(videoRoot);
  const read = (file) => fs.readFileSync(file, "utf8");
  const facts = buildFacts({
    shots,
    readme: read(path.join(repo, "README.md")),
    license: JSON.parse(read(path.join(repo, "package.json"))).license,
    pulseGuard: {
      build: JSON.parse(read(path.join(pulseGuard, "pulse_guard.build.json"))),
      labels: JSON.parse(read(path.join(pulseGuard, "pulse_guard.labels.json"))),
      scoreText: read(path.join(repo, "examples/sidwave-showcase/pulse_guard.yaml")),
    },
  });
  const timelineDoc = parse(read(path.join(videoRoot, "timeline.yaml")));
  const failures = claimFailures({ videoRoot, facts, timelineDoc });
  if (failures.length) throw new Error(`claims.yaml: ${failures.length} failures:\n${failures.join("\n")}`);

  const data = path.join(outDir, "data");
  fs.mkdirSync(data, { recursive: true });
  const write = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
  const traces = new Map();
  const traceOf = (name) => {
    if (!shots[name]) throw new Error(`timeline.yaml refers to shot ${name}, which is not recorded`);
    if (!traces.has(name)) traces.set(name, parseTrace(read(path.join(shots[name], "trace.jsonl"))));
    return traces.get(name);
  };
  const packets = {};
  for (const cut of CUTS) {
    const timeline = compileCut(timelineDoc, cut, facts, expected[cut]?.frames);
    packets[cut] = scenePackets(timeline, traceOf);
    write(path.join(data, `timeline.${cut}.json`), timeline);
    fs.writeFileSync(path.join(outDir, `captions.${cut}.srt`), toSrt(timeline));
  }
  write(path.join(data, "facts.json"), facts);
  write(path.join(data, "palette.json"), JSON.parse(read(palette)));
  write(path.join(outDir, "packets.json"), packets);
  return { facts };
}
