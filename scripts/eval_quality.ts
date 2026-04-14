import path from "path";
import fs from "fs";
import { DEFAULT_CONFIG, DEFAULT_HOOK, DEFAULT_PUNCH } from "../src/defaults";
import {
  buildStructure,
  generateSectionLocal,
  hashString,
  localGenerateHook,
  localGeneratePunchlines,
  mulberry32,
  sanitizeGeneratedLinesArray
} from "../src/engine";
import { generateHookGroq, generatePunchGroq, generateSongGroq } from "../src/groq-generators";
import { applyLanePreset, buildSongBlueprint, normalizeLane } from "../src/lanes";
import { isLineTooSimilar } from "../src/reference-guard";
import { computeLaneScore } from "../src/score";
import { Config, HookContext, Lane, PunchContext } from "../src/types";

const PROMPTS_BY_LANE: Record<Lane, string[]> = {
  hit: [
    "pressure and precision anthem for the late comeback",
    "catchy victory hook for a packed room",
    "big chorus about surviving the week and shining anyway",
    "club-ready confidence record with one sticky phrase"
  ],
  underground: [
    "raw late-night ride through the city with exact receipts",
    "grimy hustle story with stairwells, bus passes, and pressure",
    "backpack lyricism about discipline and narrow escapes",
    "cold-weather introspection with dense internals and concrete detail"
  ],
  battle: [
    "battle verse with layered angles and direct rebuttals",
    "diss track opener that exposes weak claims without threats",
    "faceoff round with crowd-response moments and clean punches",
    "competitive smoke with direct address and surgical setups"
  ]
};

type Mode = "local" | "ai" | "both";
type Target = "song" | "hook" | "punch";
type EvalLane = Lane | "all";

type Metrics = ReturnType<typeof summarizeMetrics>;

type RunResult = {
  prompt: string;
  lane: Lane;
  mode: "local" | "ai";
  target: Target;
  lines: string[];
  metrics: Metrics;
};

type Summary = {
  prompts: number;
  avgScore: number;
  avgCorny: number;
  avgCliche: number;
  avgGeneric: number;
  avgOriginalityHits: number;
  avgSafetyFlags: number;
  avgSpecificity: number;
  avgInternalRhymes: number;
  avgMemorability: number;
  avgCohesion: number;
  avgDirectAddress: number;
  avgPunchiness: number;
  avgEscalation: number;
};

type CompareSummary = {
  compared: number;
  passed: number;
  passRate: number;
  failures: Array<{ key: string; reason: string }>;
};

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function parseArgs(argv: string[]) {
  const args = {
    mode: "local" as Mode,
    model: "",
    promptsFile: "",
    json: false,
    target: "song" as Target,
    lane: "all" as EvalLane,
    baseline: "",
    saveReport: ""
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--mode" && argv[i + 1]) args.mode = argv[++i] as Mode;
    else if (arg === "--model" && argv[i + 1]) args.model = argv[++i];
    else if (arg === "--prompts" && argv[i + 1]) args.promptsFile = argv[++i];
    else if (arg === "--json") args.json = true;
    else if (arg === "--target" && argv[i + 1]) args.target = argv[++i] as Target;
    else if (arg === "--lane" && argv[i + 1]) {
      const lane = argv[++i];
      args.lane = lane === "all" ? "all" : normalizeLane(lane);
    } else if (arg === "--baseline" && argv[i + 1]) args.baseline = argv[++i];
    else if (arg === "--save-report" && argv[i + 1]) args.saveReport = argv[++i];
  }
  return args;
}

function laneList(lane: EvalLane): Lane[] {
  return lane === "all" ? ["hit", "underground", "battle"] : [lane];
}

function loadPrompts(filePath: string | undefined, lane: EvalLane): Array<{ lane: Lane; prompt: string }> {
  if (filePath) {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) throw new Error("Prompts file not found: " + resolved);
    const raw = fs.readFileSync(resolved, "utf8").trim();
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map((entry) => {
          if (typeof entry === "string") {
            const targetLane = lane === "all" ? "underground" : lane;
            return { lane: targetLane, prompt: entry };
          }
          return {
            lane: normalizeLane(entry.lane),
            prompt: String(entry.prompt || "")
          };
        }).filter((entry) => entry.prompt);
      }
    } catch {
      // fall through
    }
    const targetLane = lane === "all" ? "underground" : lane;
    return raw.split(/\r?\n/).map((prompt) => ({ lane: targetLane, prompt: prompt.trim() })).filter((entry) => entry.prompt);
  }
  return laneList(lane).flatMap((entryLane) => PROMPTS_BY_LANE[entryLane].map((prompt) => ({ lane: entryLane, prompt })));
}

function buildLaneState(lane: Lane) {
  const cfg: Config = cloneJson(DEFAULT_CONFIG);
  const hook: HookContext = cloneJson(DEFAULT_HOOK);
  const punch: PunchContext = cloneJson(DEFAULT_PUNCH);
  applyLanePreset(cfg, hook, punch, lane);
  return { cfg, hook, punch };
}

function buildLocalSong(cfg: Config): string[] {
  const sections = buildStructure(cfg.structure);
  const blueprint = buildSongBlueprint(cfg, sections);
  const seed = hashString(cfg.prompt + Date.now().toString());
  const rng = mulberry32(seed);
  const output: string[] = [];
  output.push("Title: " + (blueprint.titleConcept || "Untitled Draft"));
  output.push("");
  for (const section of sections) {
    output.push("[" + section.name + "]");
    const lines = sanitizeGeneratedLinesArray(generateSectionLocal(section, cfg, rng, blueprint), cfg);
    output.push(...lines);
    output.push("");
  }
  return output;
}

async function generateLocal(prompt: string, target: Target, lane: Lane): Promise<string[]> {
  const { cfg, hook, punch } = buildLaneState(lane);
  cfg.prompt = prompt;
  if (target === "song") return buildLocalSong(cfg);
  if (target === "hook") {
    const hookCtx: HookContext = { ...hook, theme: prompt };
    const blueprint = buildSongBlueprint({ ...cfg, prompt }, [{ name: "Hook", lines: hookCtx.bars }]);
    return localGenerateHook(hookCtx, cfg, blueprint).split(/\r?\n/);
  }
  const punchCtx: PunchContext = { ...punch, topic: prompt };
  const blueprint = buildSongBlueprint({ ...cfg, prompt }, [{ name: "Verse 1", lines: punchCtx.count + 1 }]);
  return localGeneratePunchlines(punchCtx, cfg, blueprint).split(/\r?\n/);
}

async function generateAi(prompt: string, target: Target, lane: Lane, model: string): Promise<string[]> {
  const { cfg, hook, punch } = buildLaneState(lane);
  cfg.prompt = prompt;
  if (target === "song") {
    const text = await generateSongGroq(cfg, model);
    return text.split(/\r?\n/);
  }
  if (target === "hook") {
    const hookCtx: HookContext = { ...hook, theme: prompt };
    const text = await generateHookGroq(hookCtx, cfg, model);
    return text.split(/\r?\n/);
  }
  const punchCtx: PunchContext = { ...punch, topic: prompt };
  const text = await generatePunchGroq(punchCtx, cfg, model);
  return text.split(/\r?\n/);
}

function extractContentLines(lines: string[]): string[] {
  return lines
    .map((line) => String(line || "").trim())
    .filter(Boolean)
    .filter((line) => !/^\[.*\]$/.test(line))
    .filter((line) => !/^title:/i.test(line));
}

function summarizeMetrics(lines: string[], cfg: Config & { targetHint?: string }) {
  const blueprint = buildSongBlueprint(cfg, buildStructure(cfg.structure));
  const lane = computeLaneScore(lines, cfg, blueprint, cfg.targetHint || "");
  const content = extractContentLines(lines);
  const originalityHits = cfg.originalityGuard
    ? content.filter((line) => isLineTooSimilar(line, cfg.originalityThreshold)).length
    : 0;
  return {
    totalLines: content.length,
    corny: lane.corny,
    cliche: lane.cliche,
    generic: lane.generic,
    duplicateRatio: Number((lane.duplicateRatio / 100).toFixed(3)),
    originalityHits,
    score: lane.score,
    specificity: lane.specificity,
    internalRhymes: lane.internalRhymeDensity,
    memorability: lane.memorability,
    cohesion: lane.cohesion,
    directAddress: lane.directAddress,
    punchiness: lane.punchiness,
    escalation: lane.escalation,
    anchorRecall: lane.anchorRecall,
    safetyFlags: lane.safetyFlags
  };
}

function formatNumber(value: number, digits = 1) {
  return Number.isFinite(value) ? value.toFixed(digits) : "0.0";
}

function pad(text: string, width: number) {
  return text.padEnd(width, " ");
}

function printTable(results: RunResult[]) {
  const headers = ["Lane", "Mode", "Target", "Prompt", "Score", "Spec", "IRhy", "Memo", "Punch", "Safe"];
  const widths = [11, 6, 6, 30, 6, 6, 6, 6, 6, 5];
  const headerLine = headers.map((label, i) => pad(label, widths[i])).join(" ");
  console.log(headerLine);
  console.log("-".repeat(headerLine.length));
  results.forEach((result) => {
    const row = [
      pad(result.lane, widths[0]),
      pad(result.mode, widths[1]),
      pad(result.target, widths[2]),
      pad(result.prompt.slice(0, 28), widths[3]),
      pad(formatNumber(result.metrics.score), widths[4]),
      pad(formatNumber(result.metrics.specificity), widths[5]),
      pad(formatNumber(result.metrics.internalRhymes), widths[6]),
      pad(formatNumber(result.metrics.memorability), widths[7]),
      pad(formatNumber(result.metrics.punchiness), widths[8]),
      pad(String(result.metrics.safetyFlags), widths[9])
    ];
    console.log(row.join(" "));
  });
}

function summarize(results: RunResult[]): Summary | null {
  if (!results.length) return null;
  const totals = results.reduce((acc, result) => {
    acc.score += result.metrics.score;
    acc.corny += result.metrics.corny;
    acc.cliche += result.metrics.cliche;
    acc.generic += result.metrics.generic;
    acc.originalityHits += result.metrics.originalityHits;
    acc.safetyFlags += result.metrics.safetyFlags;
    acc.specificity += result.metrics.specificity;
    acc.internalRhymes += result.metrics.internalRhymes;
    acc.memorability += result.metrics.memorability;
    acc.cohesion += result.metrics.cohesion;
    acc.directAddress += result.metrics.directAddress;
    acc.punchiness += result.metrics.punchiness;
    acc.escalation += result.metrics.escalation;
    return acc;
  }, {
    score: 0,
    corny: 0,
    cliche: 0,
    generic: 0,
    originalityHits: 0,
    safetyFlags: 0,
    specificity: 0,
    internalRhymes: 0,
    memorability: 0,
    cohesion: 0,
    directAddress: 0,
    punchiness: 0,
    escalation: 0
  });
  const count = results.length;
  return {
    prompts: count,
    avgScore: totals.score / count,
    avgCorny: totals.corny / count,
    avgCliche: totals.cliche / count,
    avgGeneric: totals.generic / count,
    avgOriginalityHits: totals.originalityHits / count,
    avgSafetyFlags: totals.safetyFlags / count,
    avgSpecificity: totals.specificity / count,
    avgInternalRhymes: totals.internalRhymes / count,
    avgMemorability: totals.memorability / count,
    avgCohesion: totals.cohesion / count,
    avgDirectAddress: totals.directAddress / count,
    avgPunchiness: totals.punchiness / count,
    avgEscalation: totals.escalation / count
  };
}

function resultKey(result: Pick<RunResult, "lane" | "mode" | "target" | "prompt">) {
  return [result.lane, result.mode, result.target, result.prompt].join("::");
}

function loadBaseline(filePath: string): RunResult[] {
  const resolved = path.resolve(filePath);
  const raw = JSON.parse(fs.readFileSync(resolved, "utf8"));
  return Array.isArray(raw?.results) ? raw.results : [];
}

function passesBaseline(current: RunResult, baseline: RunResult): { ok: boolean; reason: string } {
  const currentMetrics = current.metrics;
  const baselineMetrics = baseline.metrics;
  const lane = current.lane;
  if (currentMetrics.corny > baselineMetrics.corny) return { ok: false, reason: "corny regressed" };
  if (currentMetrics.cliche > baselineMetrics.cliche) return { ok: false, reason: "cliche regressed" };
  if (currentMetrics.originalityHits > baselineMetrics.originalityHits) return { ok: false, reason: "originality regressed" };
  if (currentMetrics.safetyFlags > baselineMetrics.safetyFlags) return { ok: false, reason: "safety regressed" };

  const checks: boolean[] = [currentMetrics.score >= baselineMetrics.score];
  if (lane === "hit") {
    checks.push(currentMetrics.memorability >= baselineMetrics.memorability);
    checks.push(currentMetrics.anchorRecall >= baselineMetrics.anchorRecall);
    checks.push(currentMetrics.cohesion >= baselineMetrics.cohesion);
  } else if (lane === "battle") {
    checks.push(currentMetrics.punchiness >= baselineMetrics.punchiness);
    checks.push(currentMetrics.directAddress >= baselineMetrics.directAddress);
    checks.push(currentMetrics.escalation >= baselineMetrics.escalation);
  } else {
    checks.push(currentMetrics.specificity >= baselineMetrics.specificity);
    checks.push(currentMetrics.internalRhymes >= baselineMetrics.internalRhymes);
    checks.push(currentMetrics.duplicateRatio <= baselineMetrics.duplicateRatio);
    checks.push(currentMetrics.generic <= baselineMetrics.generic);
  }

  const passed = checks.filter(Boolean).length;
  const needed = Math.max(2, Math.ceil(checks.length * 0.75));
  return {
    ok: passed >= needed,
    reason: passed >= needed ? "improved" : "target metrics did not clear threshold"
  };
}

function compareToBaseline(results: RunResult[], baseline: RunResult[]): CompareSummary {
  const baselineMap = new Map<string, RunResult>();
  baseline.forEach((entry) => baselineMap.set(resultKey(entry), entry));
  const failures: Array<{ key: string; reason: string }> = [];
  let compared = 0;
  let passed = 0;
  results.forEach((result) => {
    const key = resultKey(result);
    const prior = baselineMap.get(key);
    if (!prior) return;
    compared += 1;
    const check = passesBaseline(result, prior);
    if (check.ok) passed += 1;
    else failures.push({ key, reason: check.reason });
  });
  const passRate = compared ? passed / compared : 0;
  return { compared, passed, passRate, failures };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const prompts = loadPrompts(args.promptsFile, args.lane);
  const model = args.model || process.env.GROQ_CHAT_MODEL || "llama-3.3-70b-versatile";
  const results: RunResult[] = [];

  for (const { lane, prompt } of prompts) {
    const laneState = buildLaneState(lane);
    if (args.mode === "local" || args.mode === "both") {
      const lines = await generateLocal(prompt, args.target, lane);
      const cfg: Config & { targetHint?: string } = { ...laneState.cfg, prompt, targetHint: args.target };
      results.push({
        prompt,
        lane,
        mode: "local",
        target: args.target,
        lines,
        metrics: summarizeMetrics(lines, cfg)
      });
    }
    if (args.mode === "ai" || args.mode === "both") {
      const lines = await generateAi(prompt, args.target, lane, model);
      const cfg: Config & { targetHint?: string } = { ...laneState.cfg, prompt, targetHint: args.target };
      results.push({
        prompt,
        lane,
        mode: "ai",
        target: args.target,
        lines,
        metrics: summarizeMetrics(lines, cfg)
      });
    }
  }

  const summary = summarize(results);
  const baselineResults = args.baseline ? loadBaseline(args.baseline) : [];
  const compare = baselineResults.length ? compareToBaseline(results, baselineResults) : null;
  const report = { results, summary, compare };

  if (args.saveReport) {
    fs.writeFileSync(path.resolve(args.saveReport), JSON.stringify(report, null, 2), "utf8");
  }

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printTable(results);
    if (summary) {
      console.log("\nSummary:");
      console.log(JSON.stringify(summary, null, 2));
    }
    if (compare) {
      console.log("\nBaseline compare:");
      console.log(JSON.stringify(compare, null, 2));
    }
  }

  if (compare && compare.compared > 0 && compare.passRate < 0.8) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
