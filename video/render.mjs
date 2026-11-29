#!/usr/bin/env node
// Renders the video page to lossless segments, one per scene and cut (SPEC.md section 7.1), or to still pictures.
//
//   node video/render.mjs [--cut full|short] [--scene S06] [--draft] [--check] [--workers n]
//   node video/render.mjs --stills 10,50,90 [--guides]     PNG stills at those percentages of each scene
//   node video/render.mjs --frames 0,777 --cut full        PNG stills of those video frames
//   node video/render.mjs --still thumbnail                a still registered by a component
//
// --data <directory> holds timeline.<cut>.json, facts.json and palette.json (stage `derive`). Without it, provisional
// files are made from timeline.yaml and the recorded shots in video/.cache/render/data, for layout work.
// --stand-ins game=hello replaces a shot that is not recorded yet with a marked still of another one.
// Output goes below --out (default video/.cache/render): <cut>/<scene>.mkv, stills/<cut>/<scene>-<pct>.png.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { startChrome } from "./lib/cdp.mjs";
import { startServer, VIDEO_ROOT } from "./lib/serve.mjs";
import { compileCut } from "./lib/timeline.mjs";
import { callNumbers, findMessage, parseTrace, resultText, serverVersion } from "./web/lib/trace.js";

const CACHE = path.join(VIDEO_ROOT, ".cache");
const CUTS = ["full", "short"];

export const defaultWorkers = () => Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2)));

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

export function shotIndex(file = path.join(CACHE, "shots.json")) {
  return fs.existsSync(file) ? readJson(file) : {};
}

/** Stand-in facts for layout work, from the recorded shots and the README. Stage `derive` replaces them. */
export function provisionalFacts(shots) {
  const trace = (name) => {
    if (!shots[name]) throw new Error(`shot ${name} is not recorded: run node video/shots/run.mjs ${name}`);
    return parseTrace(fs.readFileSync(path.join(shots[name], "trace.jsonl"), "utf8"));
  };
  const lists = trace("lists");
  const names = (method) => findMessage(lists, { method, part: "response" }).record.names;
  const readme = fs.readFileSync(path.join(VIDEO_ROOT, "../README.md"), "utf8");
  const install = (client) => {
    const row = readme.split("\n").find((line) => line.startsWith(`| [${client}]`) && line.includes("C64_MODE=vice"));
    const command = row && [...row.matchAll(/`([^`]*C64_MODE=vice[^`]*)`/g)][0]?.[1];
    if (!command) throw new Error(`README.md has no VICE install command for ${client}`);
    return { vice: command };
  };
  const vice = /VICE (\d+\.\d+)/.exec(resultText(findMessage(lists, { call: 1, part: "response" }).message))?.[1];
  if (!vice) throw new Error("shot lists reports no VICE version");
  return {
    provisional: true,
    version: serverVersion(lists),
    vice,
    tools: names("tools/list").length,
    resources: names("resources/list").length,
    prompts: names("prompts/list").length,
    install: { claudeCode: install("Claude Code"), codex: install("Codex CLI"), copilot: install("GitHub Copilot CLI") },
    underTheHood: callNumbers(trace("hello"), 2),
  };
}

export function prepareProvisionalData(directory, shots = shotIndex()) {
  fs.mkdirSync(directory, { recursive: true });
  const write = (name, value) => fs.writeFileSync(path.join(directory, name), `${JSON.stringify(value, null, 2)}\n`);
  const facts = provisionalFacts(shots);
  const doc = parse(fs.readFileSync(path.join(VIDEO_ROOT, "timeline.yaml"), "utf8"));
  for (const cut of CUTS) {
    write(`timeline.${cut}.json`, compileCut(doc, cut, facts));
  }
  write("facts.json", facts);
  const palette = ["palette.json", "palette.provisional.json"].map((name) => path.join(CACHE, name)).find((file) => fs.existsSync(file));
  if (!palette) throw new Error("no palette: record a shot first");
  write("palette.json", readJson(palette));
  return directory;
}

function pageUrl(base, cut, { scene, guides, standIns, still }) {
  const query = new URLSearchParams({ cut });
  if (scene) query.set("scene", scene);
  if (guides) query.set("guides", "1");
  if (standIns) query.set("standIns", standIns);
  if (still) query.set("still", still);
  return `${base}/index.html?${query}`;
}

function failOnPageErrors(chrome, what) {
  if (chrome.errors.length) throw new Error(`${what}: errors in the page:\n${chrome.errors.splice(0).join("\n")}`);
}

async function openPage(chrome, base, compiled, options) {
  chrome.errors.length = 0;
  await chrome.setViewport(compiled.width, compiled.height);
  await chrome.navigate(pageUrl(base, compiled.cut, options));
  await chrome.evaluate("window.__ready");
  failOnPageErrors(chrome, `${compiled.cut} page load`);
}

/** Runs `job(chrome, item)` for every item on at most `workers` Chrome processes. */
async function pool(items, workers, job) {
  const queue = [...items];
  const results = new Map();
  let failure;
  await Promise.all(Array.from({ length: Math.min(workers, queue.length) }, async () => {
    const chrome = await startChrome();
    try {
      for (let item = queue.shift(); item !== undefined && !failure; item = queue.shift()) results.set(item, await job(chrome, item));
    } catch (error) {
      failure ??= error;
    } finally {
      await chrome.close();
    }
  }));
  if (failure) throw failure;
  return items.map((item) => results.get(item));
}

/** ffmpeg reading PNG pictures from its standard input and writing one segment. */
function encoder(file, fps, draft) {
  const child = spawn("ffmpeg", [
    "-v", "error", "-y", "-f", "image2pipe", "-c:v", "png", "-framerate", String(fps), "-i", "-",
    "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv444p",
    "-c:v", "libx264", ...(draft ? ["-crf", "28"] : ["-qp", "0"]), "-preset", "ultrafast",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", file,
  ], { stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr = (stderr + chunk).slice(-4000)));
  child.stdin.on("error", () => {}); // reported through the exit code
  const done = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg failed with code ${code}: ${stderr}`))));
  });
  done.catch(() => {});
  return {
    async write(picture) {
      if (child.exitCode !== null) await done;
      if (!child.stdin.write(picture)) await Promise.race([new Promise((resolve) => child.stdin.once("drain", resolve)), done]);
    },
    async end() {
      child.stdin.end();
      await done;
    },
    kill: () => child.kill("SIGKILL"),
  };
}

async function renderSegment(chrome, base, compiled, scene, { outDir, draft, check, guides, standIns, hashFrames }) {
  await openPage(chrome, base, compiled, { scene: scene.id, guides, standIns });
  const directory = path.join(outDir, compiled.cut);
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, `${scene.id}.mkv`);
  const step = draft ? 2 : 1;
  const ffmpeg = encoder(file, compiled.fps / step, draft);
  const audits = [];
  const hashes = {};
  const started = performance.now();
  let previousKey;
  let picture;
  let screenshots = 0;
  try {
    for (let f = 0; f < scene.frames; f += step) {
      const n = scene.start + f;
      if (check && f % 5 === 0) audits.push(await chrome.evaluate(`window.__audit(${n})`));
      const key = await chrome.evaluate(`window.__renderFrame(${n})`);
      // The page is a function of what it draws: an unchanged key means an unchanged picture.
      if (key !== previousKey) {
        picture = await chrome.screenshot();
        screenshots += 1;
        previousKey = key;
      }
      if (hashFrames?.(compiled, scene).includes(n)) hashes[n] = createHash("sha256").update(picture).digest("hex");
      await ffmpeg.write(picture);
    }
    failOnPageErrors(chrome, `${compiled.cut} ${scene.id}`);
    await ffmpeg.end();
  } catch (error) {
    ffmpeg.kill();
    throw new Error(`${compiled.cut} ${scene.id}: ${error.message}`);
  }
  if (check) fs.writeFileSync(path.join(directory, `${scene.id}.audit.json`), `${JSON.stringify(audits)}\n`);
  return { cut: compiled.cut, scene: scene.id, file, frames: Math.ceil(scene.frames / step), screenshots, seconds: (performance.now() - started) / 1000, audits: check ? audits : undefined, hashes };
}

function jobsFor(dataDir, cuts, scenes, select = () => true) {
  const jobs = [];
  for (const cut of cuts) {
    const compiled = readJson(path.join(dataDir, `timeline.${cut}.json`));
    for (const scene of compiled.scenes) {
      if ((!scenes || scenes.includes(scene.id)) && select(cut, scene.id)) jobs.push({ compiled, scene });
    }
  }
  const missing = (scenes ?? []).filter((id) => !jobs.some((job) => job.scene.id === id));
  if (missing.length) throw new Error(`no scene ${missing.join(", ")} in cut ${cuts.join(", ")}`);
  return jobs;
}

async function withServer({ dataDir, shots = shotIndex(), workRoot, paths }, run) {
  const server = await startServer({ dataDir, shots, workRoot, paths });
  try {
    return await run(server.url);
  } finally {
    await server.close();
  }
}

/**
 * Renders segments: { dataDir, outDir, cuts, scenes?, select?, shots?, workRoot?, draft?, check?, guides?, standIns?,
 * workers?, hashFrames? }. `select(cut, scene)` limits the jobs. `hashFrames(compiled, scene)` lists video frames
 * whose screenshot hashes are returned.
 * Returns [{ cut, scene, file, frames, screenshots, seconds, audits?, hashes }] in timeline order.
 */
export async function renderSegments({ dataDir, outDir, cuts = CUTS, scenes, select, workers = defaultWorkers(), ...options }) {
  const jobs = jobsFor(dataDir, cuts, scenes, select);
  // Long scenes first, so that the workers finish together.
  const order = [...jobs].sort((a, b) => b.scene.frames - a.scene.frames);
  const results = await withServer({ dataDir, ...options }, (base) =>
    pool(order, workers, (chrome, job) => renderSegment(chrome, base, job.compiled, job.scene, { outDir, ...options })));
  return jobs.map((job) => results[order.indexOf(job)]);
}

/**
 * Renders PNG stills, at `percents` of each scene or at the video frames `frames`. With `check`, each still is also
 * audited. Returns [{ cut, scene, frame, file, audit? }].
 */
export async function renderStills({ dataDir, outDir, cuts = CUTS, scenes, percents = [50], frames, workers = defaultWorkers(), check, ...options }) {
  const jobs = jobsFor(dataDir, cuts, scenes).map((job) => {
    const wanted = frames
      ? frames.filter((n) => n >= job.scene.start && n < job.scene.start + job.scene.frames).map((n) => ({ n, label: `f${n}` }))
      : percents.map((pct) => ({ n: job.scene.start + Math.min(job.scene.frames - 1, Math.round((job.scene.frames * pct) / 100)), label: String(pct) }));
    return { ...job, wanted };
  }).filter((job) => job.wanted.length);
  const results = await withServer({ dataDir, ...options }, (base) => pool(jobs, workers, async (chrome, { compiled, scene, wanted }) => {
    await openPage(chrome, base, compiled, { scene: scene.id, guides: options.guides, standIns: options.standIns });
    const directory = path.join(outDir, "stills", compiled.cut);
    fs.mkdirSync(directory, { recursive: true });
    const stills = [];
    for (const { n, label } of wanted) {
      const audit = check ? await chrome.evaluate(`window.__audit(${n})`) : undefined;
      await chrome.evaluate(`window.__renderFrame(${n})`);
      const file = path.join(directory, `${scene.id}-${label}${options.guides ? "-guides" : ""}.png`);
      fs.writeFileSync(file, await chrome.screenshot());
      failOnPageErrors(chrome, `${compiled.cut} ${scene.id} frame ${n}`);
      stills.push({ cut: compiled.cut, scene: scene.id, frame: n, file, audit });
    }
    return stills;
  }));
  return results.flat();
}

/** Renders the registered still `name` (for example the thumbnail) to <outDir>/<name>.png. */
export async function renderNamedStill({ name, dataDir, outDir, includeText = false, ...options }) {
  return withServer({ dataDir, ...options }, async (base) => {
    const chrome = await startChrome();
    try {
      await chrome.navigate(pageUrl(base, "full", { still: name, standIns: options.standIns }));
      await chrome.evaluate("window.__ready");
      const size = await chrome.evaluate(`window.__renderStill(${JSON.stringify(name)})`);
      await chrome.setViewport(size.width, size.height);
      failOnPageErrors(chrome, `still ${name}`);
      const text = includeText ? await chrome.evaluate("document.body.innerText") : undefined;
      fs.mkdirSync(outDir, { recursive: true });
      const file = path.join(outDir, `${name}.png`);
      fs.writeFileSync(file, await chrome.screenshot());
      return includeText ? { file, text } : file;
    } finally {
      await chrome.close();
    }
  });
}

const USAGE = "usage: node video/render.mjs [--cut full|short] [--scene S01[,S02]] [--draft] [--check] [--guides] [--workers n] [--stills pct,... | --frames n,... | --still name] [--data dir] [--out dir] [--stand-ins shot=other,...]";

async function main(argv) {
  const options = {};
  const flags = { "--draft": "draft", "--check": "check", "--guides": "guides" };
  const list = (value) => value.split(",");
  const numbers = (value) => list(value).map((entry) => {
    if (!/^\d+$/.test(entry)) throw new Error(`not a number: ${entry}\n${USAGE}`);
    return Number(entry);
  });
  const values = {
    "--cut": (v) => {
      if (!CUTS.includes(v)) throw new Error(USAGE);
      options.cuts = [v];
    },
    "--scene": (v) => (options.scenes = list(v)),
    "--workers": (v) => (options.workers = numbers(v)[0] || 1),
    "--stills": (v) => (options.percents = numbers(v)),
    "--frames": (v) => (options.frames = numbers(v)),
    "--still": (v) => (options.name = v),
    "--data": (v) => (options.dataDir = path.resolve(v)),
    "--out": (v) => (options.outDir = path.resolve(v)),
    "--stand-ins": (v) => (options.standIns = v.replaceAll("=", ":")),
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (flags[argv[i]]) options[flags[argv[i]]] = true;
    else if (values[argv[i]] && argv[i + 1] !== undefined) values[argv[i]](argv[++i]);
    else throw new Error(USAGE);
  }
  options.outDir ??= path.join(CACHE, "render");
  options.dataDir ??= prepareProvisionalData(path.join(CACHE, "render/data"));

  const started = performance.now();
  if (options.name) {
    console.log(await renderNamedStill(options));
    return;
  }
  const stills = options.percents || options.frames;
  const results = stills ? await renderStills(options) : await renderSegments(options);
  const problems = [];
  for (const result of results) {
    console.log(stills ? result.file : `${result.cut} ${result.scene}: ${result.frames} frames, ${result.screenshots} screenshots, ${result.seconds.toFixed(1)} s -> ${result.file}`);
    for (const audit of result.audits ?? (result.audit ? [result.audit] : [])) {
      for (const kind of ["fit", "unsafe", "overlap"]) {
        for (const found of audit[kind]) problems.push(`${result.cut} ${audit.scene} frame ${audit.frame} ${kind}: ${JSON.stringify(found)}`);
      }
    }
  }
  console.log(`done in ${((performance.now() - started) / 1000).toFixed(1)} s`);
  if (options.check) {
    console.log(problems.length ? `${problems.length} audit problems:\n${problems.slice(0, 40).join("\n")}` : "audit: no problems");
    if (problems.length) process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));
  await main(process.argv.slice(2));
}
