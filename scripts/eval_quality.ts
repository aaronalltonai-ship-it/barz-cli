import path from "path";
import fs from "fs";
import { DEFAULT_CONFIG, DEFAULT_HOOK, DEFAULT_PUNCH } from "../src/defaults";
import {
  buildStructure,
  generateSectionLocal,
  enforceVerseSyllableGroups,
  sanitizeGeneratedLinesArray,
  isCorny,
  isAIClicheLine,
  isGenericLine,
  estimateLineSyllables,
  normalizeLine,
  hashString,
  mulberry32,
  localGenerateHook,
  localGeneratePunchlines
} from "../src/engine";
import { generateSongGroq, generateHookGroq, generatePunchGroq } from "../src/groq-generators";
import { isLineTooSimilar } from "../src/reference-guard";
import { Config, HookContext, PunchContext } from "../src/types";

const DEFAULT_PROMPTS = [
  "pressure and focus at the edge of a comeback",
  "sports metaphor battle bars",
  "introspective late-night drive through the city",
  "hustle story with specific details and receipts",
  "competitive battle verse with layered punches",
  "victory lap after a hard season"
];

type Mode = "local" | "ai" | "both";

type Target = "song" | "hook" | "punch";

type RunResult = {
  prompt: string;
  mode: "local" | "ai";
  target: Target;
  lines: string[];
  metrics: Metrics;
};

type Metrics = {
  totalLines: number;
  corny: number;
  cliche: number;
  generic: number;
  duplicateRatio: number;
  syllableAvgDiff: number;
  syllableMaxDiff: number;
  originalityHits: number;
};

function parseArgs(argv: string[]) {
  const args = { mode: "local" as Mode, model: "", promptsFile: "", json: false, target: "song" as Target };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--mode" && argv[i + 1]) args.mode = argv[++i] as Mode;
    else if (arg === "--model" && argv[i + 1]) args.model = argv[++i];
    else if (arg === "--prompts" && argv[i + 1]) args.promptsFile = argv[++i];
    else if (arg === "--json") args.json = true;
    else if (arg === "--target" && argv[i + 1]) args.target = argv[++i] as Target;
  }
  return args;
}

function loadPrompts(filePath?: string): string[] {
  if (!filePath) return DEFAULT_PROMPTS;
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) return DEFAULT_PROMPTS;
  const raw = fs.readFileSync(resolved, "utf8").trim();
  if (!raw) return DEFAULT_PROMPTS;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.map((p) => String(p)).filter(Boolean);
    }
  } catch {
    // fallthrough to line parsing
  }
  return raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function buildLocalSong(cfg: Config): string[] {
  const sections = buildStructure(cfg.structure);
  const seed = hashString(cfg.prompt + Date.now().toString());
  const rng = mulberry32(seed);
  const output: string[] = [];
  const title = cfg.prompt ? cfg.prompt.split(/\s+/).slice(0, 6).join(" ") : "Untitled Draft";
  output.push("Title: " + title);
  output.push("");
  for (const section of sections) {
    output.push("[" + section.name + "]");
    let lines = generateSectionLocal(section, cfg, rng);
    if (/^verse/i.test(section.name) && cfg.syllableTarget.enabled) {
      lines = enforceVerseSyllableGroups(lines, cfg, rng);
    }
    lines = sanitizeGeneratedLinesArray(lines, cfg);
    output.push(...lines);
    output.push("");
  }
  return output;
}

async function generateLocal(prompt: string, target: Target, cfg: Config): Promise<string[]> {
  const localCfg: Config = { ...cfg, prompt };
  if (target === "song") return buildLocalSong(localCfg);
  if (target === "hook") {
    const hookCtx: HookContext = { ...DEFAULT_HOOK, theme: prompt };
    return localGenerateHook(hookCtx, localCfg).split(/\r?\n/);
  }
  const punchCtx: PunchContext = { ...DEFAULT_PUNCH, topic: prompt };
  return localGeneratePunchlines(punchCtx, localCfg).split(/\r?\n/);
}

async function generateAi(prompt: string, target: Target, cfg: Config, model: string): Promise<string[]> {
  const aiCfg: Config = { ...cfg, prompt };
  if (target === "song") {
    const text = await generateSongGroq(aiCfg, model);
    return text.split(/\r?\n/);
  }
  if (target === "hook") {
    const hookCtx: HookContext = { ...DEFAULT_HOOK, theme: prompt };
    const text = await generateHookGroq(hookCtx, aiCfg, model);
    return text.split(/\r?\n/);
  }
  const punchCtx: PunchContext = { ...DEFAULT_PUNCH, topic: prompt };
  const text = await generatePunchGroq(punchCtx, aiCfg, model);
  return text.split(/\r?\n/);
}

function extractContentLines(lines: string[]): string[] {
  return lines
    .map((line) => String(line || "").trim())
    .filter(Boolean)
    .filter((line) => !/^\[.*\]$/.test(line))
    .filter((line) => !/^title:/i.test(line));
}

function computeDuplicateRatio(lines: string[]): number {
  if (!lines.length) return 0;
  const normalized = lines.map((line) => normalizeLine(line)).filter(Boolean);
  if (!normalized.length) return 0;
  const unique = new Set(normalized);
  const duplicates = normalized.length - unique.size;
  return duplicates / normalized.length;
}

function computeSyllableDiff(lines: string[]) {
  if (!lines.length) return { avg: 0, max: 0 };
  let totalDiff = 0;
  let totalCount = 0;
  let maxDiff = 0;
  for (let i = 0; i < lines.length; i += 4) {
    const group = lines.slice(i, i + 4);
    if (!group.length) continue;
    const target = estimateLineSyllables(group[0] || "") || 0;
    group.forEach((line) => {
      const count = estimateLineSyllables(line || "");
      const diff = Math.abs(count - target);
      totalDiff += diff;
      totalCount += 1;
      if (diff > maxDiff) maxDiff = diff;
    });
  }
  const avg = totalCount ? totalDiff / totalCount : 0;
  return { avg, max: maxDiff };
}

function computeMetrics(lines: string[], cfg: Config): Metrics {
  const content = extractContentLines(lines);
  const corny = content.filter((line) => isCorny(line)).length;
  const cliche = content.filter((line) => isAIClicheLine(line)).length;
  const generic = content.filter((line) => isGenericLine(line)).length;
  const duplicateRatio = computeDuplicateRatio(content);
  const syllable = computeSyllableDiff(content);
  const originalityHits = cfg.originalityGuard
    ? content.filter((line) => isLineTooSimilar(line, cfg.originalityThreshold)).length
    : 0;
  return {
    totalLines: content.length,
    corny,
    cliche,
    generic,
    duplicateRatio,
    syllableAvgDiff: Number(syllable.avg.toFixed(2)),
    syllableMaxDiff: Number(syllable.max.toFixed(2)),
    originalityHits
  };
}

function formatNumber(value: number, digits = 2) {
  return value.toFixed(digits);
}

function pad(text: string, width: number) {
  return text.padEnd(width, " ");
}

function printTable(results: RunResult[]) {
  const headers = [
    "Prompt",
    "Mode",
    "Target",
    "Lines",
    "Corny",
    "Cliche",
    "Generic",
    "Dup%",
    "SylAvg",
    "SylMax",
    "Orig"
  ];
  const widths = [30, 6, 6, 5, 5, 6, 7, 6, 6, 6, 4];
  const headerLine = headers.map((h, i) => pad(h, widths[i])).join(" ");
  console.log(headerLine);
  console.log("-".repeat(headerLine.length));
  results.forEach((result) => {
    const m = result.metrics;
    const row = [
      pad(result.prompt.slice(0, 28), widths[0]),
      pad(result.mode, widths[1]),
      pad(result.target, widths[2]),
      pad(String(m.totalLines), widths[3]),
      pad(String(m.corny), widths[4]),
      pad(String(m.cliche), widths[5]),
      pad(String(m.generic), widths[6]),
      pad(formatNumber(m.duplicateRatio * 100, 1), widths[7]),
      pad(formatNumber(m.syllableAvgDiff, 1), widths[8]),
      pad(formatNumber(m.syllableMaxDiff, 1), widths[9]),
      pad(String(m.originalityHits), widths[10])
    ];
    console.log(row.join(" "));
  });
}

function summarize(results: RunResult[]) {
  if (!results.length) return null;
  const totals = results.reduce(
    (acc, curr) => {
      acc.lines += curr.metrics.totalLines;
      acc.corny += curr.metrics.corny;
      acc.cliche += curr.metrics.cliche;
      acc.generic += curr.metrics.generic;
      acc.dup += curr.metrics.duplicateRatio;
      acc.sylAvg += curr.metrics.syllableAvgDiff;
      acc.sylMax = Math.max(acc.sylMax, curr.metrics.syllableMaxDiff);
      acc.orig += curr.metrics.originalityHits;
      return acc;
    },
    { lines: 0, corny: 0, cliche: 0, generic: 0, dup: 0, sylAvg: 0, sylMax: 0, orig: 0 }
  );
  const count = results.length;
  return {
    prompts: count,
    avgLines: totals.lines / count,
    avgCorny: totals.corny / count,
    avgCliche: totals.cliche / count,
    avgGeneric: totals.generic / count,
    avgDupPct: (totals.dup / count) * 100,
    avgSyllableDiff: totals.sylAvg / count,
    maxSyllableDiff: totals.sylMax,
    avgOriginalityHits: totals.orig / count
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const prompts = loadPrompts(args.promptsFile);
  const cfg: Config = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  const model = args.model || process.env.GROQ_CHAT_MODEL || "llama-3.3-70b-versatile";
  const results: RunResult[] = [];
  for (const prompt of prompts) {
    if (args.mode === "local" || args.mode === "both") {
      const lines = await generateLocal(prompt, args.target, cfg);
      results.push({
        prompt,
        mode: "local",
        target: args.target,
        lines,
        metrics: computeMetrics(lines, cfg)
      });
    }
    if (args.mode === "ai" || args.mode === "both") {
      const lines = await generateAi(prompt, args.target, cfg, model);
      results.push({
        prompt,
        mode: "ai",
        target: args.target,
        lines,
        metrics: computeMetrics(lines, cfg)
      });
    }
  }

  if (args.json) {
    console.log(JSON.stringify({ results, summary: summarize(results) }, null, 2));
    return;
  }
  printTable(results);
  const summary = summarize(results);
  if (summary) {
    console.log("\nSummary:");
    console.log(JSON.stringify(summary, null, 2));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
