#!/usr/bin/env node
// Builds the published benchmark figures from doc/benchmark/results.json.
//
//   node scripts/benchmark-report.mjs --import <jsonl>...   replace results.json with these result files of benchmark/run.py, then regenerate
//   ... --import <jsonl>... --note "<text>"                  the same, with a remark that stands before the figures
//   node scripts/benchmark-report.mjs                       regenerate the README, the project page, doc/benchmark/README.md and the charts
//   node scripts/benchmark-report.mjs --check               fail when one of them is stale
//
// The figures: per model, task and arm the median over all valid runs, solved or not. A ratio is direct/bridge, so above 1
// means that C64 Bridge needed less. Over tasks the geometric mean is used (each task counts the same), and only tasks with
// runs in both arms count.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const TASKS = ["greeting", "picture", "song", "trainer", "find-faults", "speed-up", "raster", "hardware-config", "disk-tool"];
export const RESULTS = "doc/benchmark/results.json";
const DETAILS = "doc/benchmark/README.md";
const DETAILS_URL = "https://github.com/chrisgleissner/c64bridge/blob/main/doc/benchmark/README.md";
const ASSERTION = "<!-- A:TOOL-999 -->";
const FAMILIES = ["luna", "haiku", "sonnet", "opus"];
const ARMS = ["bridge", "direct"];

// --- data ----------------------------------------------------------------------------------------------------------------

/** One record per valid run, with only the published fields. A later line replaces an earlier one of the same run. */
export function importRuns(files) {
  const runs = new Map();
  for (const file of files) {
    const series = path.basename(file, ".jsonl");
    const lines = fs.readFileSync(file, "utf8").split("\n").filter((line) => line.trim());
    lines.forEach((line, index) => {
      let row;
      try {
        row = JSON.parse(line);
      } catch (error) {
        if (index === lines.length - 1) return; // a line that the benchmark is writing right now
        throw new Error(`${path.basename(file)}: line ${index + 1} is not JSON: ${error.message}`);
      }
      if ("invalid" in row) return;
      const bridge = row.arm === "bridge";
      runs.set(`${row.model}|${row.task}|${row.arm}|${row.run}`, {
        model: row.model,
        task: row.task,
        arm: row.arm,
        run: row.run,
        solved: row.solved === true,
        defects: row.checker?.defects?.length ?? 0,
        tokens: row.tokens.total,
        seconds: row.seconds,
        turns: row.turns,
        toolCalls: row.tool_call_count,
        costUsd: row.cost_usd === null ? null : Math.round(row.cost_usd * 10000) / 10000,
        effort: row.effort,
        date: String(row.started).slice(0, 10),
        // A run that was copied from an earlier series lies in that series' folder.
        reused: row.run_dir ? row.run_dir.split("/")[1] !== series : false,
        ...(bridge ? { version: row.server.version, commit: row.server.commit.slice(0, 8) } : {}),
      });
    });
  }
  const key = (r) => [modelOrder(r.model), taskOrder(r.task), r.arm, String(r.run).padStart(3, "0")].join("|");
  return [...runs.values()].sort((a, b) => key(a).localeCompare(key(b)));
}

function modelOrder(model) {
  const rank = FAMILIES.findIndex((family) => model.includes(family));
  return `${rank < 0 ? FAMILIES.length : rank}${model}`;
}

function taskOrder(task) {
  const rank = TASKS.indexOf(task);
  return String(rank < 0 ? TASKS.length : rank).padStart(2, "0") + task;
}

export function modelName(model) {
  const match = /^claude-([a-z]+)-(\d+)-(\d+)/.exec(model);
  if (match) return `${match[1][0].toUpperCase()}${match[1].slice(1)} ${match[2]}.${match[3]}`;
  const gpt = /^gpt-([\d.]+)-([a-z]+)$/.exec(model);
  return gpt ? `GPT-${gpt[1]} ${gpt[2][0].toUpperCase()}${gpt[2].slice(1)}` : model;
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function geometricMean(values) {
  return Math.exp(values.reduce((sum, value) => sum + Math.log(value), 0) / values.length);
}

function side(runs) {
  return { runs: runs.length, solved: runs.filter((r) => r.solved).length, tokens: median(runs.map((r) => r.tokens)), seconds: median(runs.map((r) => r.seconds)) };
}

/** Totals over the compared tasks of one model, or over the compared model and task cells of all models. */
function total(cells) {
  if (!cells.length) return null;
  const sum = (arm, field) => cells.reduce((n, cell) => n + cell[arm][field], 0);
  const out = {};
  for (const arm of ARMS) {
    out[arm] = {
      runs: sum(arm, "runs"),
      solved: sum(arm, "solved"),
      tokens: geometricMean(cells.map((cell) => cell[arm].tokens)),
      seconds: geometricMean(cells.map((cell) => cell[arm].seconds)),
    };
  }
  out.tokens = geometricMean(cells.map((cell) => cell.tokens));
  out.seconds = geometricMean(cells.map((cell) => cell.seconds));
  return out;
}

export function summarise(runs, note) {
  const tasks = [...TASKS, ...new Set(runs.map((r) => r.task).filter((t) => !TASKS.includes(t)))];
  const models = [...new Set(runs.map((r) => r.model))].sort((a, b) => modelOrder(a).localeCompare(modelOrder(b))).map((model) => {
    const cells = [];
    for (const task of tasks) {
      const [bridge, direct] = ARMS.map((arm) => runs.filter((r) => r.model === model && r.task === task && r.arm === arm));
      if (!bridge.length || !direct.length) continue;
      const cell = { task, bridge: side(bridge), direct: side(direct) };
      cell.tokens = cell.direct.tokens / cell.bridge.tokens;
      cell.seconds = cell.direct.seconds / cell.bridge.seconds;
      cells.push(cell);
    }
    return { model, name: modelName(model), cells, total: total(cells) };
  });
  const cells = models.flatMap((m) => m.cells);
  const compared = runs.filter((r) => models.some((m) => m.model === r.model && m.cells.some((c) => c.task === r.task)));
  const dates = compared.map((r) => r.date).sort();
  const perSide = cells.flatMap((c) => [c.bridge.runs, c.direct.runs]);
  return {
    ...(note ? { note } : {}),
    models,
    taskCount: tasks.length,
    total: total(cells),
    allRuns: runs.length,
    comparedRuns: compared.length,
    reused: compared.filter((r) => r.reused).length,
    firstDate: dates[0],
    lastDate: dates.at(-1),
    versions: [...new Set(compared.filter((r) => r.version).map((r) => `${r.version} (commit ${r.commit})`))],
    minRuns: perSide.length ? Math.min(...perSide) : 0,
    maxRuns: perSide.length ? Math.max(...perSide) : 0,
  };
}

// --- wording -------------------------------------------------------------------------------------------------------------

export const tokenText = (n) => (n >= 999_500 ? `${(n / 1_000_000).toFixed(1)}M` : `${Math.round(n / 1000)}k`);
export const timeText = (s) => (s < 90 ? `${Math.round(s)} s` : `${(s / 60).toFixed(1)} min`);
const round1 = (x) => Math.round(x * 10) / 10;

/** "1.7x fewer" when C64 Bridge needed less, "1.3x more" when it needed more. */
export function ratioText(ratio, less = "fewer", more = "more") {
  if (round1(ratio) > 1) return `${ratio.toFixed(1)}x ${less}`;
  if (round1(1 / ratio) > 1) return `${(1 / ratio).toFixed(1)}x ${more}`;
  return "the same";
}

const tokensPhrase = (ratio) => (ratioText(ratio) === "the same" ? "the same number of tokens" : `${ratioText(ratio)} tokens`);
const timePhrase = (ratio) => (ratioText(ratio) === "the same" ? "the same time" : `${ratioText(ratio, "less", "more")} time`);

/** The compared tasks in which C64 Bridge was not better in tokens or time, or solved a smaller share of its runs. */
export function notBetter(model) {
  return model.cells.flatMap((cell) => {
    const reasons = [];
    if (cell.bridge.solved / cell.bridge.runs < cell.direct.solved / cell.direct.runs) {
      reasons.push(`solved ${cell.bridge.solved} of ${cell.bridge.runs} runs with it, ${cell.direct.solved} of ${cell.direct.runs} without`);
    }
    if (round1(cell.tokens) <= 1) reasons.push(tokensPhrase(cell.tokens));
    if (round1(cell.seconds) <= 1) reasons.push(timePhrase(cell.seconds));
    return reasons.length ? [{ task: cell.task, text: reasons.join(", ") }] : [];
  });
}

const comparedModels = (s) => s.models.filter((m) => m.total);
const notBetterLines = (s) => comparedModels(s).flatMap((m) => {
  const list = notBetter(m);
  return list.length ? [{ name: m.name, text: list.map((x) => `${x.task} (${x.text})`).join("; ") }] : [];
});
const NO_DATA = "The benchmark is running; no task has results both with and without C64 Bridge yet.";
const NONE_WORSE = "In every compared task, C64 Bridge used fewer tokens and less time and solved at least as large a share of the runs.";

function agents(s) {
  const names = comparedModels(s).map((m) => m.model);
  return [names.some((n) => n.startsWith("claude-")) && "Claude models in Claude Code", names.some((n) => n.startsWith("gpt-")) && "GPT models in Codex CLI"].filter(Boolean).join(", ");
}

function provenance(s) {
  const dates = s.firstDate === s.lastDate ? s.firstDate : `${s.firstDate} to ${s.lastDate}`;
  const perSide = s.minRuns === s.maxRuns ? `${s.minRuns}` : `${s.minRuns} to ${s.maxRuns}`;
  const versions = s.versions.length === 1 ? `C64 Bridge ${s.versions[0]}` : `C64 Bridge versions ${s.versions.join(", ")}`;
  return `${s.comparedRuns} runs, ${perSide} per task and side, ${dates}, ${versions}, ${agents(s)}`;
}

// --- README --------------------------------------------------------------------------------------------------------------

export function headline(s) {
  // Figures with a remark, such as interim ones, do not stand alone at the top of the README.
  if (!s.total || s.note) return "";
  const t = s.total;
  return `**In our [benchmark](#measured-benefit), an AI agent with C64 Bridge used ${tokensPhrase(t.tokens)} and ${timePhrase(t.seconds)} for the same task, ` +
    `and solved ${t.bridge.solved} of ${t.bridge.runs} runs (without it: ${t.direct.solved} of ${t.direct.runs}).** ${ASSERTION}`;
}

export function readmeBlock(s) {
  const lines = ["We compared the same model, the same task, the same computer, with and without C64 Bridge.", ""];
  if (!s.total) return [...lines, `${NO_DATA} ${ASSERTION}`, "", `[How it is measured](${DETAILS})`].join("\n");
  lines[0] += ` ${ASSERTION}`;
  if (s.note) lines.push(`> **${s.note}** ${ASSERTION}`, "");
  lines.push(
    "<picture>",
    '  <source media="(prefers-color-scheme: dark)" srcset="doc/img/benchmark-dark.svg">',
    '  <img src="doc/img/benchmark-light.svg" width="560" alt="Bar chart of tokens and time for a typical task, with and without C64 Bridge, per model. The table below holds the same numbers.">',
    "</picture>",
    "",
    "| Model | Tasks compared | Solved runs: with / without | Tokens per task: with vs without | Time per task: with vs without |",
    "| --- | --- | --- | --- | --- |",
  );
  for (const m of s.models) {
    const t = m.total;
    lines.push(t
      ? `| ${m.name} | ${m.cells.length} of ${s.taskCount} | ${t.bridge.solved}/${t.bridge.runs} / ${t.direct.solved}/${t.direct.runs} ` +
        `| **${ratioText(t.tokens)}** (${tokenText(t.bridge.tokens)} vs ${tokenText(t.direct.tokens)}) ` +
        `| **${ratioText(t.seconds, "less", "more")}** (${timeText(t.bridge.seconds)} vs ${timeText(t.direct.seconds)}) |`
      : `| ${m.name} | 0 of ${s.taskCount} | - | - | - |`);
  }
  lines.push("", `"Per task" is a typical task: the geometric mean of the task medians. Unsolved runs are included. ${ASSERTION}`, "");
  const worse = notBetterLines(s);
  if (worse.length) {
    lines.push("Tasks where C64 Bridge brought no advantage or a disadvantage:", "");
    for (const w of worse) lines.push(`- ${w.name}: ${w.text} ${ASSERTION}`);
  } else {
    lines.push(`${NONE_WORSE} ${ASSERTION}`);
  }
  lines.push("", `${provenance(s)}. Other work ran on the computer, so times are rough. ${ASSERTION}`, "", `[Tasks, method, limits and every run](${DETAILS})`);
  return lines.join("\n");
}

// --- chart ---------------------------------------------------------------------------------------------------------------

const THEMES = {
  light: { ink: "#1f2328", muted: "#59636e", bridge: "#257de0", direct: "#8c959f" },
  dark: { ink: "#e6edf3", muted: "#9198a1", bridge: "#338ced", direct: "#6e7681" },
};
const escapeXml = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function chart(s, theme) {
  const c = THEMES[theme];
  const width = 440;
  const left = 2;
  const barMax = 340;
  const models = comparedModels(s);
  const body = [];
  let y = 0;
  const text = (x, at, value, size, fill, weight = 400, extra = "") =>
    body.push(`<text x="${x}" y="${at}" font-size="${size}" font-weight="${weight}" fill="${fill}"${extra}>${escapeXml(value)}</text>`);
  const bar = (at, w, fill) => body.push(`<path d="M${left} ${at}h${(w - 4).toFixed(1)}q4 0 4 4v10q0 4 -4 4h-${(w - 4).toFixed(1)}z" fill="${fill}"/>`);
  const legend = (x, fill, label) => {
    body.push(`<rect x="${x}" y="${y}" width="12" height="12" rx="3" fill="${fill}"/>`);
    text(x + 18, y + 11, label, 14, c.ink);
  };
  legend(left, c.bridge, "With C64 Bridge");
  legend(170, c.direct, "Without");
  y += 30;
  const panels = [["tokens", "Tokens for a typical task", tokenText], ["seconds", "Time for a typical task", timeText]];
  for (const [field, title, format] of panels) {
    if (!models.length) break;
    y += 18;
    text(left, y, `${title} (shorter is better)`, 15, c.ink, 700);
    y += 8;
    const largest = Math.max(...models.flatMap((m) => ARMS.map((arm) => m.total[arm][field])));
    for (const m of models) {
      y += 20;
      text(left, y, `${m.name} (${m.cells.length} of ${s.taskCount} tasks)`, 13, c.muted);
      y += 7;
      for (const arm of ARMS) {
        const w = Math.max(6, (m.total[arm][field] / largest) * barMax);
        bar(y, w, c[arm]);
        text((left + w + 8).toFixed(1), y + 14, format(m.total[arm][field]), 14, c.ink, arm === "bridge" ? 700 : 400);
        y += 20;
      }
    }
    y += 12;
  }
  if (!models.length) {
    y += 20;
    text(left, y, "No comparison data yet.", 14, c.muted);
  }
  const height = y + 6;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Tokens and time for a typical task, with and without C64 Bridge" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif">`,
    ...body,
    "</svg>",
    "",
  ].join("\n");
}

// --- project page --------------------------------------------------------------------------------------------------------

export function siteBlock(s) {
  const t = s.total;
  const title = t ? `${capitalise(tokensPhrase(t.tokens))}. ${capitalise(timePhrase(t.seconds))}.` : "What C64 Bridge changes, measured.";
  const out = [
    '<section id="benefit" aria-labelledby="benefit-title">',
    '  <div class="wrap">',
    '    <div class="section-head">',
    '      <p class="kicker">Measured benefit</p>',
    `      <h2 id="benefit-title">${title}</h2>`,
    "      <p>The same model, the same task, the same computer, with and without C64 Bridge." +
      (t ? ` With it, the agent solved ${t.bridge.solved} of ${t.bridge.runs} runs; without it, ${t.direct.solved} of ${t.direct.runs}.` : ` ${NO_DATA}`) + "</p>",
    "    </div>",
  ];
  if (t) {
    if (s.note) out.push(`    <p><b>${escapeXml(s.note)}</b></p>`);
    out.push('    <ul class="bench">');
    for (const m of comparedModels(s)) {
      out.push('      <li class="bench-card">', `        <h3>${m.name}</h3>`, `        <p class="bench-sub">${m.cells.length} of ${s.taskCount} tasks compared</p>`);
      for (const [field, label, format, less] of [["tokens", "Tokens per task", tokenText, "fewer"], ["seconds", "Time per task", timeText, "less"]]) {
        const largest = Math.max(m.total.bridge[field], m.total.direct[field]);
        out.push(`        <p class="bench-label">${label} <b>${ratioText(m.total[field], less, "more")}</b></p>`, "        <dl>");
        for (const [arm, name] of [["bridge", "With C64 Bridge"], ["direct", "Without"]]) {
          const width = ((m.total[arm][field] / largest) * 100).toFixed(1);
          out.push(`          <div class="bench-${arm}"><dt>${name}</dt><dd><span class="bench-bar" aria-hidden="true"><i style="width:${width}%"></i></span><span class="bench-value">${format(m.total[arm][field])}</span></dd></div>`);
        }
        out.push("        </dl>");
      }
      const x = m.total;
      out.push(`        <p class="bench-solved">Solved runs: <b>${x.bridge.solved} of ${x.bridge.runs}</b> with, ${x.direct.solved} of ${x.direct.runs} without</p>`, "      </li>");
    }
    out.push("    </ul>");
    const worse = notBetterLines(s);
    if (worse.length) {
      out.push('    <div class="bench-worse">', "      <h3>Where it did not help</h3>", "      <ul>");
      for (const w of worse) out.push(`        <li><b>${w.name}:</b> ${w.text}</li>`);
      out.push("      </ul>", "    </div>");
    } else {
      out.push(`    <p class="fine">${NONE_WORSE}</p>`);
    }
    out.push(`    <p class="fine">A typical task is the geometric mean of the task medians; unsolved runs are included. ${provenance(s)}. Other work ran on the computer, so times are rough.</p>`);
  }
  out.push(`    <p class="more"><a href="${DETAILS_URL}">Tasks, method, limits and every run</a></p>`, "  </div>", "</section>");
  return out.join("\n");
}

const capitalise = (text) => text[0].toUpperCase() + text.slice(1);

// --- details page --------------------------------------------------------------------------------------------------------

export function detailsSummary(s) {
  if (!s.total) return `${NO_DATA} ${ASSERTION}`;
  const t = s.total;
  const lines = [
    ...(s.note ? [`> **${s.note}** ${ASSERTION}`, ""] : []),
    `Over all compared models and tasks, an agent with C64 Bridge used ${tokensPhrase(t.tokens)} and ${timePhrase(t.seconds)} for the same task. ${ASSERTION}`,
    `It solved ${t.bridge.solved} of ${t.bridge.runs} runs with C64 Bridge and ${t.direct.solved} of ${t.direct.runs} without. ${ASSERTION}`,
    `${provenance(s)}. ${ASSERTION}`,
    `${s.reused} of these runs were taken over from an earlier series. ${ASSERTION}`,
    "",
  ];
  const worse = notBetterLines(s);
  if (worse.length) {
    lines.push("No advantage or a disadvantage:", "");
    for (const w of worse) lines.push(`- ${w.name}: ${w.text} ${ASSERTION}`);
  } else {
    lines.push(`${NONE_WORSE} ${ASSERTION}`);
  }
  return lines.join("\n");
}

export function detailsTables(s, runs) {
  const lines = ["### Per task", "", `Medians. "Factor" is without divided by with, written as what C64 Bridge needed. ${ASSERTION}`, ""];
  lines.push("| Model | Task | Solved with | Solved without | Tokens with | Tokens without | Factor | Time with | Time without | Factor |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const m of s.models) {
    for (const c of m.cells) {
      lines.push(`| ${m.name} | ${c.task} | ${c.bridge.solved}/${c.bridge.runs} | ${c.direct.solved}/${c.direct.runs} | ${tokenText(c.bridge.tokens)} | ${tokenText(c.direct.tokens)} ` +
        `| ${ratioText(c.tokens)} | ${timeText(c.bridge.seconds)} | ${timeText(c.direct.seconds)} | ${ratioText(c.seconds, "less", "more")} |`);
    }
  }
  lines.push("", "### Every run", "",
    `All valid runs, also those of tasks that do not yet have both sides. Cost is what Claude Code reports; Codex reports none. "Defects" are quality defects that the hidden checker found in a delivery. ${ASSERTION}`, "",
    "| Model | Task | Side | Run | Solved | Defects | Tokens | Seconds | Turns | Tool calls | USD | Date | Earlier series |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const r of runs) {
    lines.push(`| ${modelName(r.model)} | ${r.task} | ${r.arm === "bridge" ? "with" : "without"} | ${r.run} | ${r.solved ? "yes" : "no"} | ${r.defects} ` +
      `| ${r.tokens.toLocaleString("en-US")} | ${Math.round(r.seconds)} | ${r.turns} | ${r.toolCalls} | ${r.costUsd === null ? "" : r.costUsd.toFixed(2)} | ${r.date} | ${r.reused ? "yes" : ""} |`);
  }
  return lines.join("\n");
}

// --- files ---------------------------------------------------------------------------------------------------------------

export function replaceBlock(text, name, block, file) {
  const start = `<!-- AUTO-GENERATED:${name}-START -->`;
  const end = `<!-- AUTO-GENERATED:${name}-END -->`;
  const pattern = new RegExp(`${start}[\\s\\S]*?${end}`);
  if (!pattern.test(text)) throw new Error(`${file}: markers ${start} ... ${end} are missing`);
  return text.replace(pattern, () => (block ? `${start}\n\n${block}\n\n${end}` : `${start}\n${end}`));
}

/** Path below the root to the content that it must have. */
export function outputs(root) {
  const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
  const { runs, note } = JSON.parse(read(RESULTS));
  const s = summarise(runs, note);
  const readme = replaceBlock(replaceBlock(read("README.md"), "BENCHMARK-HEADLINE", headline(s), "README.md"), "BENCHMARK", readmeBlock(s), "README.md");
  const details = replaceBlock(replaceBlock(read(DETAILS), "BENCHMARK-SUMMARY", detailsSummary(s), DETAILS), "BENCHMARK-TABLES", detailsTables(s, runs), DETAILS);
  return new Map([
    ["README.md", readme],
    ["site/index.html", replaceBlock(read("site/index.html"), "BENCHMARK", siteBlock(s), "site/index.html")],
    [DETAILS, details],
    ["doc/img/benchmark-light.svg", chart(s, "light")],
    ["doc/img/benchmark-dark.svg", chart(s, "dark")],
  ]);
}

export function main(args, root) {
  const [command, ...files] = args;
  if (command === "--import") {
    const at = files.indexOf("--note");
    const note = at < 0 ? undefined : files.splice(at, 2)[1];
    if (at >= 0 && !note) throw new Error("--note needs a text");
    if (!files.length) throw new Error("--import needs at least one result file");
    const runs = importRuns(files);
    if (!runs.length) throw new Error("the result files hold no valid run");
    fs.mkdirSync(path.join(root, path.dirname(RESULTS)), { recursive: true });
    fs.writeFileSync(path.join(root, RESULTS), `{\n${note ? ` "note": ${JSON.stringify(note)},\n` : ""} "runs": [\n${runs.map((r) => `  ${JSON.stringify(r)}`).join(",\n")}\n ]\n}\n`);
  } else if (command !== undefined && command !== "--check") {
    throw new Error(`unknown argument ${command}; usage: benchmark-report.mjs [--import <jsonl>... [--note <text>] | --check]`);
  }
  const stale = [];
  for (const [file, content] of outputs(root)) {
    const target = path.join(root, file);
    if (fs.existsSync(target) && fs.readFileSync(target, "utf8") === content) continue;
    stale.push(file);
    if (command !== "--check") fs.writeFileSync(target, content);
  }
  return stale;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const check = process.argv[2] === "--check";
  try {
    const stale = main(process.argv.slice(2), root);
    if (check && stale.length) {
      console.error(`Stale: ${stale.join(", ")}. Run: node scripts/benchmark-report.mjs`);
      process.exit(1);
    }
    console.log(check ? "Benchmark figures are up to date." : `Updated: ${stale.join(", ") || "nothing"}`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
