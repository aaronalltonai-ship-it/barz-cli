import { exec } from "child_process";
import fs from "fs";
import http from "http";
import { AddressInfo } from "net";
import os from "os";
import path from "path";
import { DEFAULT_CONFIG, DEFAULT_HOOK, DEFAULT_PUNCH } from "./defaults";
import {
  buildStructure,
  ensureLineCount,
  enforceRapMapSyllables,
  enforceVerseSyllableGroups,
  estimateLineSyllables,
  fixFillersInVerses,
  fixNonHumanLines,
  generateSectionLocal,
  getLineDiagnostics,
  hashString,
  hasPlaceholderToken,
  isAIClicheLine,
  isCorny,
  isGenericLine,
  isIncompleteBar,
  isPromptEchoLine,
  lineHasGroundedDetail,
  localGenerateHook,
  localGeneratePunchlines,
  mulberry32,
  normalizeLine,
  parseRapMap,
  sanitizeGeneratedLine,
  sanitizeGeneratedLinesArray,
  sanitizeGeneratedText
} from "./engine";
import { groqChatWithUsage } from "./groq";
import { generateHookGroq, generatePunchGroq, generateSongGroq, polishLineGroq } from "./groq-generators";
import { GroqModelInfo, groqListModels } from "./groq-models";
import { groqTranscribeAudio } from "./groq-whisper";
import { applyLanePreset, buildSongBlueprint, detectLaneCue, normalizeLane, SongBlueprint } from "./lanes";
import { ProjectState, createProject, listProjects, loadProject, saveProject } from "./project-store";
import { splitRhymeParts } from "./rhyme";
import { computeLaneScore, LaneScore } from "./score";
import {
  estimateCost,
  getTokenBudget,
  inferContextLimit,
  mergeUsage,
  TokenUsage
} from "./token-meter";
import { Config, HookContext, Lane, PunchContext, Structure } from "./types";

type WorkspaceTarget = "song" | "hook" | "punch";

type BarzUiOptions = {
  host?: string;
  port?: number;
  model?: string;
  open?: boolean;
};

type WorkspaceForm = {
  target: WorkspaceTarget;
  projectName: string;
  model: string;
  aiFirst: boolean;
  lane: Lane;
  prompt: string;
  energy: Config["energy"];
  perspective: Config["perspective"];
  genre: string;
  structure: Structure;
  rapMap: string;
  explicit: boolean;
  cornyFilter: boolean;
  originalityGuard: boolean;
  originalityThreshold: number;
  styleSample: string;
  sliders: Config["sliders"];
  hook: HookContext;
  punch: PunchContext;
  keepLines: number[];
};

type WorkspaceSession = {
  target: WorkspaceTarget;
  projectName: string;
  model: string;
  aiFirst: boolean;
  config: Config;
  hook: HookContext;
  punch: PunchContext;
  blueprint: SongBlueprint;
  keepLines: Set<number>;
};

type LineDiagnostic = { type: "bad" | "warn" | "ok"; label: string };

type AssistantCommand = "generate" | "polish" | "fix" | "ideal" | "save" | "load";

type AssistantMessage = {
  role: "user" | "assistant";
  content: string;
};

type LineView = {
  index: number;
  text: string;
  role: "title" | "section" | "label" | "gap" | "bar";
  tone: "neutral" | "anchor" | "scene" | "punch" | "tighten";
  note: string;
  issues: LineDiagnostic[];
  flags: string[];
};

type DiagnosticsReport = {
  summary: { bad: number; warn: number; ok: number; total: number };
  buckets: Array<{
    label: string;
    type: "bad" | "warn";
    count: number;
    lines: number[];
  }>;
  lines: Array<{
    index: number;
    text: string;
    labels: string[];
    bad: number;
    warn: number;
  }>;
  text: string;
};

type WorkspaceResult = {
  text: string;
  renderedTextHtml: string;
  score: LaneScore;
  scoreText: string;
  blueprint: SongBlueprint;
  blueprintText: string;
  diagnostics: DiagnosticsReport;
  cliMirror: string;
  target: WorkspaceTarget;
  lane: Lane;
  mode: "ai" | "local" | "local-fallback" | "loaded" | "fixed" | "polished" | "ideal-pass";
  model: string;
  usage: TokenUsage;
  usageMeta?: {
    budget: number;
    contextLimit: number;
    lastCostUsd: number;
    pricingKnown: boolean;
    session: TokenUsage;
    project: TokenUsage;
  };
  keepLines?: number[];
  warning?: string;
  lineViews: LineView[];
};

const DEFAULT_MODEL = process.env.GROQ_CHAT_MODEL || "llama-3.3-70b-versatile";
const RHYME_PALETTE = [
  "#61E4FF", "#FEE440", "#8AC926", "#FF6B6B", "#9B5DE5", "#FB8500", "#FF006E", "#00D1B2",
  "#3A86FF", "#C7F464", "#F15BB5", "#E76F51", "#06D6A0", "#FFD166", "#7BDFF2", "#EF476F"
];
const STATIC_MODELS = [
  "llama-3.1-8b-instant",
  "llama-3.3-70b-versatile",
  "openai/gpt-oss-20b",
  "openai/gpt-oss-120b",
  "openai/gpt-oss-safeguard-20b",
  "qwen/qwen3-32b",
  "moonshotai/kimi-k2-instruct"
];
const SCENE_BANK = [
  "under the kitchen light",
  "by the corner store",
  "in the damp stairwell",
  "over wet concrete",
  "with the cold rail in my palm",
  "by the bus stop glass",
  "through the deadbolt click",
  "under buzzing lights",
  "with cracked glass on the sink",
  "through the back hallway"
];
const ASSISTANT_COMMANDS: Array<{ id: AssistantCommand; label: string; description: string }> = [
  { id: "generate", label: "generate", description: "Generate a fresh draft from the current form." },
  { id: "polish", label: "polish", description: "Polish the current text while preserving structure." },
  { id: "fix", label: "fix", description: "Run the diagnostics-safe fixer on the current text." },
  { id: "ideal", label: "ideal", description: "Choose the closest-to-100 candidate." },
  { id: "save", label: "save", description: "Save the current project using the active project name." },
  { id: "load", label: "load", description: "Load the current project using the active project name." }
];
const EMPTY_USAGE = (): TokenUsage => ({ promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0 });

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function compactWhitespace(value: unknown) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function toNumber(value: unknown, fallback: number) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function asBool(value: unknown, fallback: boolean) {
  return typeof value === "boolean" ? value : fallback;
}

function cloneUsage(usage?: TokenUsage): TokenUsage {
  return {
    promptTokens: Number(usage?.promptTokens || 0),
    completionTokens: Number(usage?.completionTokens || 0),
    totalTokens: Number(usage?.totalTokens || 0),
    costUsd: Number(usage?.costUsd || 0)
  };
}

function normalizeKeepLines(value: unknown) {
  if (!Array.isArray(value)) return [];
  return Array.from(
    new Set(
      value
        .map((item) => Number(item))
        .filter((item) => Number.isInteger(item) && item >= 0)
    )
  ).sort((a, b) => a - b);
}

function escapeHtml(value: string) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function textResponse(res: http.ServerResponse, status: number, body: string, contentType: string) {
  res.writeHead(status, {
    "Content-Type": contentType + "; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function json(res: http.ServerResponse, status: number, payload: unknown) {
  textResponse(res, status, JSON.stringify(payload, null, 2), "application/json");
}

function html(res: http.ServerResponse, body: string) {
  textResponse(res, 200, body, "text/html");
}

async function readJsonBody(req: http.IncomingMessage) {
  let raw = "";
  for await (const chunk of req) {
    raw += String(chunk);
    if (raw.length > 1024 * 1024 * 2) throw new Error("Request body too large");
  }
  return raw ? JSON.parse(raw) : {};
}

function tryOpenBrowser(url: string) {
  const command = process.platform === "win32"
    ? `start "" "${url}"`
    : process.platform === "darwin"
      ? `open "${url}"`
      : `xdg-open "${url}"`;
  exec(command, () => undefined);
}

function isEnergy(value: string): value is Config["energy"] {
  return value === "focused" || value === "intense" || value === "smooth" || value === "uplift";
}

function isPerspective(value: string): value is Config["perspective"] {
  return [
    "first",
    "second",
    "third",
    "introspective",
    "confessional",
    "observational"
  ].includes(value);
}

function isStructure(value: string): value is Structure {
  return [
    "v1-h-v2-h-v3-h",
    "v1-v2-h-v3-h",
    "v1-h-v2-bridge-h",
    "v1-h-v2-h-outro"
  ].includes(value);
}

function buildDefaultForm(defaultModel: string): WorkspaceForm {
  return {
    target: "song",
    projectName: "",
    model: defaultModel,
    aiFirst: true,
    lane: DEFAULT_CONFIG.lane,
    prompt: DEFAULT_CONFIG.prompt,
    energy: DEFAULT_CONFIG.energy,
    perspective: DEFAULT_CONFIG.perspective,
    genre: DEFAULT_CONFIG.genre,
    structure: DEFAULT_CONFIG.structure,
    rapMap: DEFAULT_CONFIG.rapMap,
    explicit: DEFAULT_CONFIG.explicit,
    cornyFilter: DEFAULT_CONFIG.cornyFilter,
    originalityGuard: DEFAULT_CONFIG.originalityGuard,
    originalityThreshold: DEFAULT_CONFIG.originalityThreshold,
    styleSample: DEFAULT_CONFIG.styleSample,
    sliders: cloneJson(DEFAULT_CONFIG.sliders),
    hook: cloneJson(DEFAULT_HOOK),
    punch: cloneJson(DEFAULT_PUNCH),
    keepLines: []
  };
}

function parseForm(body: any, defaultModel: string): WorkspaceForm {
  const base = buildDefaultForm(defaultModel);
  const lane = normalizeLane(
    body?.lane || detectLaneCue(body?.prompt || body?.hook?.theme || body?.punch?.topic || "") || base.lane
  );
  const cfg = cloneJson(DEFAULT_CONFIG);
  const hook = cloneJson(DEFAULT_HOOK);
  const punch = cloneJson(DEFAULT_PUNCH);
  applyLanePreset(cfg, hook, punch, lane);

  const sourceSliders = body?.sliders || {};
  cfg.lane = lane;
  cfg.prompt = compactWhitespace(body?.prompt || cfg.prompt);
  if (isEnergy(body?.energy)) cfg.energy = body.energy;
  if (isPerspective(body?.perspective)) cfg.perspective = body.perspective;
  if (isStructure(body?.structure)) cfg.structure = body.structure;
  cfg.genre = compactWhitespace(body?.genre || cfg.genre) || cfg.genre;
  cfg.rapMap = String(body?.rapMap || "");
  cfg.explicit = asBool(body?.explicit, cfg.explicit);
  cfg.cornyFilter = asBool(body?.cornyFilter, cfg.cornyFilter);
  cfg.originalityGuard = asBool(body?.originalityGuard, cfg.originalityGuard);
  cfg.originalityThreshold = clamp(toNumber(body?.originalityThreshold, cfg.originalityThreshold), 0.1, 0.99);
  cfg.styleSample = String(body?.styleSample || cfg.styleSample || "");
  cfg.sliders.rhymeDensity = clamp(toNumber(sourceSliders.rhymeDensity ?? body?.rhymeDensity, cfg.sliders.rhymeDensity), 0, 100);
  cfg.sliders.internalDensity = clamp(toNumber(sourceSliders.internalDensity ?? body?.internalDensity, cfg.sliders.internalDensity), 0, 100);
  cfg.sliders.wordplayDensity = clamp(toNumber(sourceSliders.wordplayDensity ?? body?.wordplayDensity, cfg.sliders.wordplayDensity), 0, 100);
  cfg.sliders.imageryIntensity = clamp(toNumber(sourceSliders.imageryIntensity ?? body?.imageryIntensity, cfg.sliders.imageryIntensity), 0, 100);
  cfg.sliders.narrativeComplexity = clamp(toNumber(sourceSliders.narrativeComplexity ?? body?.narrativeComplexity, cfg.sliders.narrativeComplexity), 0, 100);
  cfg.sliders.polishIntensity = clamp(toNumber(sourceSliders.polishIntensity ?? body?.polishIntensity, cfg.sliders.polishIntensity), 0, 100);
  cfg.sliders.gangsterMeter = clamp(toNumber(sourceSliders.gangsterMeter ?? body?.gangsterMeter, cfg.sliders.gangsterMeter), 0, 100);
  cfg.sliders.idiomIntensity = clamp(toNumber(sourceSliders.idiomIntensity ?? body?.idiomIntensity, cfg.sliders.idiomIntensity), 0, 100);
  cfg.sliders.homophoneIntensity = clamp(toNumber(sourceSliders.homophoneIntensity ?? body?.homophoneIntensity, cfg.sliders.homophoneIntensity), 0, 100);

  const hookBody = body?.hook || {};
  hook.theme = compactWhitespace(hookBody.theme || body?.hookTheme || hook.theme);
  hook.keywords = compactWhitespace(hookBody.keywords || body?.hookKeywords || hook.keywords);
  hook.mood = compactWhitespace(hookBody.mood || body?.hookMood || hook.mood);
  hook.bars = clamp(toNumber(hookBody.bars ?? body?.hookBars, hook.bars), 2, 16);
  hook.callResponse = asBool(hookBody.callResponse ?? body?.hookCallResponse, hook.callResponse);

  const punchBody = body?.punch || {};
  punch.topic = compactWhitespace(punchBody.topic || body?.punchTopic || punch.topic);
  punch.keywords = compactWhitespace(punchBody.keywords || body?.punchKeywords || punch.keywords);
  punch.setup = punchBody.setup === "short" || punchBody.setup === "medium" || punchBody.setup === "long"
    ? punchBody.setup
    : body?.punchSetup === "short" || body?.punchSetup === "medium" || body?.punchSetup === "long"
      ? body.punchSetup
      : punch.setup;
  punch.count = clamp(toNumber(punchBody.count ?? body?.punchCount, punch.count), 1, 12);
  punch.angle = compactWhitespace(punchBody.angle || body?.punchAngle || punch.angle);
  punch.tone = compactWhitespace(punchBody.tone || body?.punchTone || punch.tone);

  return {
    target: body?.target === "hook" || body?.target === "punch" ? body.target : "song",
    projectName: compactWhitespace(body?.projectName || ""),
    model: compactWhitespace(body?.model || defaultModel) || defaultModel,
    aiFirst: asBool(body?.aiFirst, true),
    lane,
    prompt: cfg.prompt,
    energy: cfg.energy,
    perspective: cfg.perspective,
    genre: cfg.genre,
    structure: cfg.structure,
    rapMap: cfg.rapMap,
    explicit: cfg.explicit,
    cornyFilter: cfg.cornyFilter,
    originalityGuard: cfg.originalityGuard,
    originalityThreshold: cfg.originalityThreshold,
    styleSample: cfg.styleSample,
    sliders: cloneJson(cfg.sliders),
    hook,
    punch,
    keepLines: normalizeKeepLines(body?.keepLines)
  };
}

function formToSession(form: WorkspaceForm): WorkspaceSession {
  const cfg = cloneJson(DEFAULT_CONFIG);
  const hook = cloneJson(DEFAULT_HOOK);
  const punch = cloneJson(DEFAULT_PUNCH);
  applyLanePreset(cfg, hook, punch, form.lane);
  cfg.prompt = form.prompt;
  cfg.energy = form.energy;
  cfg.perspective = form.perspective;
  cfg.genre = form.genre;
  cfg.structure = form.structure;
  cfg.rapMap = form.rapMap;
  cfg.explicit = form.explicit;
  cfg.cornyFilter = form.cornyFilter;
  cfg.originalityGuard = form.originalityGuard;
  cfg.originalityThreshold = form.originalityThreshold;
  cfg.styleSample = form.styleSample;
  cfg.sliders = cloneJson(form.sliders);
  Object.assign(hook, cloneJson(form.hook));
  Object.assign(punch, cloneJson(form.punch));
  const sections = form.target === "song"
    ? buildStructure(cfg.structure)
    : form.target === "hook"
      ? [{ name: "Hook", lines: hook.bars }]
      : [{ name: "Verse 1", lines: Math.max(2, punch.count * 2) }];
  return {
    target: form.target,
    projectName: form.projectName,
    model: form.model || DEFAULT_MODEL,
    aiFirst: form.aiFirst,
    config: cfg,
    hook,
    punch,
    blueprint: buildSongBlueprint(cfg, sections),
    keepLines: new Set(normalizeKeepLines(form.keepLines))
  };
}

function buildSongLocal(cfg: Config): string {
  const sections = buildStructure(cfg.structure);
  const blueprint = buildSongBlueprint(cfg, sections);
  const seed = hashString(cfg.prompt + Date.now());
  const rng = mulberry32(seed);
  const output: string[] = ["Title: " + (blueprint.titleConcept || "Untitled Draft"), ""];
  for (const section of sections) {
    output.push("[" + section.name + "]");
    let lines = ensureLineCount(generateSectionLocal(section, cfg, rng, blueprint), section.lines, []);
    if (/^verse/i.test(section.name)) {
      if (cfg.rapMap) lines = enforceRapMapSyllables(lines, cfg, rng);
      else if (cfg.syllableTarget.enabled) lines = enforceVerseSyllableGroups(lines, cfg, rng);
    }
    output.push(...sanitizeGeneratedLinesArray(lines, cfg), "");
  }
  return output.join("\n").trim();
}

function postProcessSong(text: string) {
  const lines = fixNonHumanLines(fixFillersInVerses(String(text || "").split(/\r?\n/)));
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function generateTarget(session: WorkspaceSession): Promise<{
  text: string;
  mode: WorkspaceResult["mode"];
  usage: TokenUsage;
  warning?: string;
}> {
  const usage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  const model = session.model || DEFAULT_MODEL;
  const local = () => {
    if (session.target === "hook") return sanitizeGeneratedText(localGenerateHook(session.hook, session.config, session.blueprint), session.config);
    if (session.target === "punch") return sanitizeGeneratedText(localGeneratePunchlines(session.punch, session.config, session.blueprint), session.config);
    return postProcessSong(buildSongLocal(session.config));
  };
  if (!session.aiFirst) {
    return { text: local(), mode: "local", usage };
  }
  try {
    const text = session.target === "hook"
      ? await generateHookGroq(session.hook, session.config, model, (batch) => mergeUsage(usage, batch))
      : session.target === "punch"
        ? await generatePunchGroq(session.punch, session.config, model, (batch) => mergeUsage(usage, batch))
        : await generateSongGroq(session.config, model, (batch) => mergeUsage(usage, batch));
    if (!text.trim()) throw new Error("AI returned empty output");
    return {
      text: session.target === "song" ? postProcessSong(text) : sanitizeGeneratedText(text, session.config),
      mode: "ai",
      usage
    };
  } catch (err) {
    return {
      text: local(),
      mode: "local-fallback",
      usage,
      warning: err instanceof Error ? err.message : String(err)
    };
  }
}

function buildDuplicates(lines: string[]) {
  const duplicates: Record<string, number> = {};
  lines.forEach((line) => {
    const normalized = normalizeLine(line);
    if (!normalized) return;
    duplicates[normalized] = (duplicates[normalized] || 0) + 1;
  });
  return duplicates;
}

function buildSyllableInfo(lines: string[], cfg: Config) {
  const info: Record<number, { count: number; target: number }> = {};
  const editable: number[] = [];
  lines.forEach((line, idx) => {
    if (!line || !line.trim()) return;
    if (/^\[.*\]$/.test(line.trim())) return;
    if (/^(title:|setup:|punch:)/i.test(line.trim())) return;
    editable.push(idx);
  });
  const rapTokens = parseRapMap(cfg.rapMap);
  if (rapTokens.length) {
    editable.forEach((idx, order) => {
      const token = rapTokens[order % rapTokens.length];
      info[idx] = { count: estimateLineSyllables(lines[idx] || ""), target: token.syllables };
    });
    return info;
  }
  for (let i = 0; i < editable.length; i += 4) {
    const group = editable.slice(i, i + 4);
    const target = cfg.syllableTarget.enabled
      ? cfg.syllableTarget.count
      : estimateLineSyllables(lines[group[0]] || "") || 12;
    group.forEach((idx) => {
      info[idx] = { count: estimateLineSyllables(lines[idx] || ""), target };
    });
  }
  return info;
}

function anchorWords(blueprint: SongBlueprint) {
  return normalizeLine(blueprint.hookAnchor || "").split(/\s+/).filter((word) => word.length >= 3);
}

function sectionContext(lines: string[], index: number) {
  let section = "";
  let offset = 0;
  let lastLabel = "";
  for (let i = 0; i <= index; i += 1) {
    const line = lines[i] || "";
    if (/^\[(.+)\]$/.test(line.trim())) {
      section = line.trim().slice(1, -1);
      offset = -1;
      lastLabel = "";
    } else if (/^(setup:|punch:)/i.test(line.trim())) {
      lastLabel = line.trim().replace(/:$/, "").toLowerCase();
    } else if (line.trim()) {
      offset += 1;
    }
  }
  return { section, offset: Math.max(0, offset), lastLabel };
}

function describeLine(line: string, session: WorkspaceSession, issues: LineDiagnostic[], context: { section: string; lastLabel: string }) {
  const normalized = normalizeLine(line);
  if (!line.trim()) return { tone: "neutral" as const, note: "" };
  if (/^title:/i.test(line.trim())) {
    return { tone: "neutral" as const, note: "Title line frames the concept before the bars start." };
  }
  if (/^\[.*\]$/.test(line.trim())) {
    return { tone: "neutral" as const, note: "" };
  }
  if (/^(setup:|punch:)/i.test(line.trim())) {
    const note = /^punch:/i.test(line.trim())
      ? "Punch marker flags the payoff line that should hit shorter and cleaner."
      : "Setup marker tells you the next bars are building the angle before the turn.";
    return { tone: "neutral" as const, note };
  }
  if (issues.length) {
    return {
      tone: "tighten" as const,
      note: "Needs tightening: " + issues.map((item) => item.label).join(", ") + "."
    };
  }
  const hasAnchor = anchorWords(session.blueprint).some((word) => normalized.includes(word));
  if ((session.target === "hook" || /^hook/i.test(context.section)) && hasAnchor) {
    return {
      tone: "anchor" as const,
      note: "Anchor line keeps the refrain memorable without collapsing into straight repetition."
    };
  }
  if (context.lastLabel === "punch" || (session.config.lane === "battle" && /\b(you|your)\b/i.test(line))) {
    return {
      tone: "punch" as const,
      note: "This is a payoff line. The direct turn is what makes the hit land."
    };
  }
  if (lineHasGroundedDetail(line)) {
    return {
      tone: "scene" as const,
      note: "Concrete detail grounds the bar so it feels visual instead of generic."
    };
  }
  return { tone: "neutral" as const, note: "Clean connective bar keeping the section moving." };
}

function filterDiagnostics(
  issues: LineDiagnostic[],
  session: WorkspaceSession,
  role: LineView["role"],
  context: { section: string; lastLabel: string }
) {
  if (role !== "bar") return issues;
  const hookLike = session.target === "hook" || /^hook/i.test(context.section);
  const punchLike = session.target === "punch" || context.lastLabel === "setup" || context.lastLabel === "punch";
  return issues.filter((issue) => {
    if (/^Syllables\s+/i.test(issue.label) && (hookLike || punchLike)) return false;
    if (issue.label === "Needs concrete detail" && hookLike && session.config.lane === "hit") return false;
    return true;
  });
}

function formatDiagnosticsText(report: DiagnosticsReport) {
  if (!report.lines.length) return "No diagnostics issues found.";
  const buckets = report.buckets.length
    ? report.buckets.map((bucket) => {
        const lineText = bucket.lines.map((line) => line + 1).join(", ");
        return `${bucket.type.toUpperCase()} x${bucket.count} - ${bucket.label} (lines ${lineText})`;
      })
    : [];
  const rows = report.lines.map((line) => "Line " + (line.index + 1) + ": " + line.labels.join(", ") + "\n" + line.text);
  return [
    "Bad: " + report.summary.bad,
    "Warn: " + report.summary.warn,
    "Total flagged lines: " + report.lines.length,
    "",
    "Issue buckets:",
    ...(buckets.length ? buckets : ["None"]),
    "",
    ...rows
  ].join("\n");
}

function formatScoreText(score: LaneScore) {
  return [
    "Lane: " + score.lane,
    "Score: " + score.score,
    "Rhyme density: " + score.rhymeDensity,
    "Internal rhyme: " + score.internalRhymeDensity,
    "Specificity: " + score.specificity,
    "Memorability: " + score.memorability,
    "Cohesion: " + score.cohesion,
    "Direct address: " + score.directAddress,
    "Punchiness: " + score.punchiness,
    "Escalation: " + score.escalation,
    "Anchor recall: " + score.anchorRecall,
    "Broken bars: " + score.brokenBars,
    "Safety flags: " + score.safetyFlags,
    "Corny: " + score.corny,
    "AI cliche: " + score.cliche,
    "Generic: " + score.generic,
    "Duplicate ratio: " + score.duplicateRatio
  ].join("\n");
}

function formatBlueprintText(blueprint: SongBlueprint) {
  return [
    "Lane: " + blueprint.lane,
    "Title concept: " + blueprint.titleConcept,
    "Hook anchor: " + blueprint.hookAnchor,
    "",
    "Verse intents:",
    ...blueprint.verseIntents.map((item, idx) => (idx + 1) + ". " + item),
    "",
    "Guardrails:",
    ...blueprint.tonalGuardrails.map((item, idx) => (idx + 1) + ". " + item),
    "",
    "Phrase bank:",
    blueprint.phraseBank.join(", ")
  ].join("\n");
}

function buildCliMirror(session: WorkspaceSession) {
  const shared = [
    "--lane " + session.config.lane,
    "--prompt " + JSON.stringify(session.config.prompt),
    "--genre " + JSON.stringify(session.config.genre),
    "--energy " + session.config.energy,
    "--perspective " + session.config.perspective,
    "--structure " + session.config.structure,
    session.config.explicit ? "--explicit" : "--clean",
    "--model " + JSON.stringify(session.model),
    "--rhymeDensity " + String(session.config.sliders.rhymeDensity)
  ];
  if (session.target === "hook") {
    return [
      "node dist/index.js generate hook",
      "--lane " + session.config.lane,
      "--theme " + JSON.stringify(session.hook.theme),
      "--keywords " + JSON.stringify(session.hook.keywords || ""),
      "--bars " + String(session.hook.bars),
      session.hook.callResponse ? "--call-response" : "",
      "--model " + JSON.stringify(session.model)
    ].filter(Boolean).join(" ");
  }
  if (session.target === "punch") {
    return [
      "node dist/index.js generate punch",
      "--lane " + session.config.lane,
      "--topic " + JSON.stringify(session.punch.topic),
      "--angle " + JSON.stringify(session.punch.angle),
      "--setup " + session.punch.setup,
      "--count " + String(session.punch.count),
      "--model " + JSON.stringify(session.model)
    ].filter(Boolean).join(" ");
  }
  return ["node dist/index.js generate song", ...shared].join(" ");
}

function buildRhymeMap(lines: string[]) {
  const counts: Record<string, number> = {};
  const tokenKeys: Record<string, string> = {};
  for (const line of lines) {
    if (!line.trim() || /^\[.*\]$/.test(line.trim()) || /^(title:|setup:|punch:)/i.test(line.trim())) continue;
    const words = line.match(/[A-Za-z0-9']+/g) || [];
    for (const word of words) {
      const parts = splitRhymeParts(word);
      const key = parts?.slantKey || parts?.nearKey || parts?.exactKey || "";
      if (!key) continue;
      tokenKeys[word.toLowerCase()] = key;
      counts[key] = (counts[key] || 0) + 1;
    }
  }
  const colors: Record<string, string> = {};
  Object.keys(counts)
    .filter((key) => counts[key] >= 2)
    .sort()
    .forEach((key, idx) => {
      colors[key] = RHYME_PALETTE[idx % RHYME_PALETTE.length];
    });
  return { tokenKeys, colors };
}

function renderLineHtml(line: string, rhymeMap: ReturnType<typeof buildRhymeMap>) {
  const parts = String(line || "").split(/([A-Za-z0-9']+)/g);
  return parts.map((part) => {
    if (!part) return "";
    if (!/^[A-Za-z0-9']+$/.test(part)) return escapeHtml(part);
    const key = rhymeMap.tokenKeys[part.toLowerCase()];
    const color = key ? rhymeMap.colors[key] : "";
    if (!color) return escapeHtml(part);
    return `<span class="rhyme-token" style="--rhyme:${color}">${escapeHtml(part)}</span>`;
  }).join("");
}

function lineIssueWeight(issues: LineDiagnostic[]) {
  return issues.reduce((total, issue) => total + (issue.type === "bad" ? 10 : issue.type === "warn" ? 1 : 0), 0);
}

function buildUsageMeta(model: string, usage: TokenUsage, sessionUsage?: TokenUsage, projectUsage?: TokenUsage) {
  const priced = cloneUsage(usage);
  const estimate = estimateCost(priced, model);
  if (!priced.costUsd && estimate.costUsd) priced.costUsd = estimate.costUsd;
  return {
    usage: priced,
    usageMeta: {
      budget: getTokenBudget(),
      contextLimit: inferContextLimit(model),
      lastCostUsd: priced.costUsd || 0,
      pricingKnown: !!estimate.pricing,
      session: cloneUsage(sessionUsage),
      project: cloneUsage(projectUsage)
    }
  };
}

function renderAnnotatedHtml(lines: string[], views: LineView[], keepLines: Set<number>) {
  const rhymeMap = buildRhymeMap(lines);
  return views.map((view) => {
    if (view.role === "gap") return `<div class="line-gap"></div>`;
    const text = renderLineHtml(view.text, rhymeMap);
    const pills = view.flags.length
      ? `<div class="line-flags">${view.flags.map((flag) => `<span class="line-flag">${escapeHtml(flag)}</span>`).join("")}</div>`
      : "";
    const keepPill = keepLines.has(view.index) ? `<span class="line-flag keep-flag">Keep</span>` : "";
    const note = view.note ? `<div class="line-note">${escapeHtml(view.note)}</div>` : `<div class="line-note empty"></div>`;
    const roleClass = "role-" + view.role;
    const toneClass = "tone-" + view.tone;
    const selectable = view.role === "bar" ? "is-selectable" : "";
    const kept = keepLines.has(view.index) ? "is-keep" : "";
    const controls = view.role === "bar"
      ? `<div class="line-inline-actions"><button type="button" data-line-action="select" data-line-index="${view.index}">Select</button></div>`
      : "";
    return `<div class="line-row ${roleClass} ${toneClass} ${selectable} ${kept}" data-line-index="${view.index}" data-line-role="${view.role}"><div class="line-main"><div class="line-flags">${keepPill}${pills}</div><div class="line-text">${text}</div>${controls}</div>${note}</div>`;
  }).join("");
}

function buildWorkspaceResultFromText(
  text: string,
  session: WorkspaceSession,
  meta: {
    mode: WorkspaceResult["mode"];
    usage: TokenUsage;
    warning?: string;
    sessionUsage?: TokenUsage;
    projectUsage?: TokenUsage;
  }
): WorkspaceResult {
  const lines = String(text || "").split(/\r?\n/);
  const duplicates = buildDuplicates(lines);
  const syllableInfo = buildSyllableInfo(lines, session.config);
  const lineViews: LineView[] = [];
  let bad = 0;
  let warn = 0;
  let ok = 0;
  const flagged: DiagnosticsReport["lines"] = [];
  const bucketMap = new Map<string, { label: string; type: "bad" | "warn"; count: number; lines: Set<number> }>();
  lines.forEach((line, idx) => {
    const context = sectionContext(lines, idx);
    const role: LineView["role"] = !line.trim()
      ? "gap"
      : /^title:/i.test(line.trim())
        ? "title"
        : /^\[.*\]$/.test(line.trim())
          ? "section"
          : /^(setup:|punch:)/i.test(line.trim())
            ? "label"
            : "bar";
    const issues = role === "bar"
      ? filterDiagnostics(getLineDiagnostics(line, idx, session.config, { duplicates }, syllableInfo), session, role, context)
      : [];
    const badCount = issues.filter((item) => item.type === "bad").length;
    const warnCount = issues.filter((item) => item.type === "warn").length;
    const okCount = issues.filter((item) => item.type === "ok").length;
    bad += badCount;
    warn += warnCount;
    ok += okCount;
    if (badCount || warnCount) {
      issues.filter((item) => item.type === "bad" || item.type === "warn").forEach((item) => {
        const issueType: "bad" | "warn" = item.type === "bad" ? "bad" : "warn";
        const currentBucket = bucketMap.get(item.label) || {
          label: item.label,
          type: issueType,
          count: 0,
          lines: new Set<number>()
        };
        currentBucket.type = currentBucket.type === "bad" || issueType === "bad" ? "bad" : "warn";
        currentBucket.count += 1;
        currentBucket.lines.add(idx);
        bucketMap.set(item.label, currentBucket);
      });
      flagged.push({
        index: idx,
        text: line,
        labels: issues.filter((item) => item.type !== "ok").map((item) => item.label),
        bad: badCount,
        warn: warnCount
      });
    }
    const description = describeLine(line, session, issues.filter((item) => item.type !== "ok"), context);
    lineViews.push({
      index: idx,
      text: line,
      role,
      tone: description.tone,
      note: description.note,
      issues,
      flags: issues.filter((item) => item.type !== "ok").map((item) => item.label)
    });
  });
  const buckets = Array.from(bucketMap.values())
    .map((bucket) => ({
      label: bucket.label,
      type: bucket.type,
      count: bucket.count,
      lines: Array.from(bucket.lines).sort((a, b) => a - b)
    }))
    .sort((a, b) => {
      const severity = (value: "bad" | "warn") => (value === "bad" ? 1 : 0);
      return severity(b.type) - severity(a.type) || b.count - a.count || a.label.localeCompare(b.label);
    });
  const diagnostics: DiagnosticsReport = {
    summary: { bad, warn, ok, total: bad + warn + ok },
    buckets,
    lines: flagged,
    text: ""
  };
  diagnostics.text = formatDiagnosticsText(diagnostics);
  const score = computeLaneScore(
    lines,
    session.config,
    session.blueprint,
    session.target === "song" ? "Song" : session.target === "hook" ? "Hook" : "Punch"
  );
  const usageBundle = buildUsageMeta(session.model, meta.usage, meta.sessionUsage, meta.projectUsage);
  return {
    text,
    renderedTextHtml: renderAnnotatedHtml(lines, lineViews, session.keepLines),
    score,
    scoreText: formatScoreText(score),
    blueprint: session.blueprint,
    blueprintText: formatBlueprintText(session.blueprint),
    diagnostics,
    cliMirror: buildCliMirror(session),
    target: session.target,
    lane: session.config.lane,
    mode: meta.mode,
    model: session.model,
    usage: usageBundle.usage,
    usageMeta: usageBundle.usageMeta,
    keepLines: Array.from(session.keepLines).sort((a, b) => a - b),
    warning: meta.warning,
    lineViews
  };
}

function countIssues(result: WorkspaceResult) {
  return result.diagnostics.summary.bad * 10 + result.diagnostics.summary.warn;
}

function getLineView(result: WorkspaceResult, index: number) {
  return result.lineViews.find((line) => line.index === index);
}

function isBetterResult(next: WorkspaceResult, current: WorkspaceResult) {
  const nextIssues = countIssues(next);
  const currentIssues = countIssues(current);
  if (nextIssues !== currentIssues) return nextIssues < currentIssues;
  if (next.score.score !== current.score.score) return next.score.score > current.score.score;
  return next.text.length >= current.text.length;
}

function lineRepairAccepted(next: WorkspaceResult, current: WorkspaceResult, index: number) {
  const currentLine = getLineView(current, index);
  const nextLine = getLineView(next, index);
  const currentWeight = lineIssueWeight(currentLine?.issues || []);
  const nextWeight = lineIssueWeight(nextLine?.issues || []);
  if (nextWeight > currentWeight) return false;
  const nextIssues = countIssues(next);
  const currentIssues = countIssues(current);
  if (nextIssues > currentIssues) return false;
  if (nextIssues < currentIssues || nextWeight < currentWeight) return true;
  if (next.score.score !== current.score.score) return next.score.score >= current.score.score;
  return true;
}

function uniqueOtherLines(lines: string[], index: number) {
  const out = new Set<string>();
  lines.forEach((line, idx) => {
    if (idx === index) return;
    const normalized = normalizeLine(line);
    if (normalized) out.add(normalized);
  });
  return out;
}

function chooseSceneCue(session: WorkspaceSession, index: number) {
  const bank = session.blueprint.phraseBank.length ? session.blueprint.phraseBank : session.config.prompt.split(/\s+/);
  return bank[index % Math.max(1, bank.length)] || session.blueprint.hookAnchor || "pressure";
}

function projectToForm(project: ProjectState, defaultModel: string, target: WorkspaceTarget): WorkspaceForm {
  return {
    target,
    projectName: project.name,
    model: defaultModel,
    aiFirst: true,
    lane: project.config.lane,
    prompt: project.config.prompt,
    energy: project.config.energy,
    perspective: project.config.perspective,
    genre: project.config.genre,
    structure: project.config.structure,
    rapMap: project.config.rapMap,
    explicit: project.config.explicit,
    cornyFilter: project.config.cornyFilter,
    originalityGuard: project.config.originalityGuard,
    originalityThreshold: project.config.originalityThreshold,
    styleSample: project.config.styleSample,
    sliders: cloneJson(project.config.sliders),
    hook: cloneJson(project.hook),
    punch: cloneJson(project.punch),
    keepLines: normalizeKeepLines(project.keepLines)
  };
}

function persistProject(name: string, form: WorkspaceForm, text: string) {
  const session = formToSession(form);
  const project = loadProject(name) || createProject(name);
  project.config = cloneJson(session.config);
  project.hook = cloneJson(session.hook);
  project.punch = cloneJson(session.punch);
  project.lastOutput = text;
  project.keepLines = normalizeKeepLines(form.keepLines);
  if (form.target === "song") project.songLines = text.split(/\r?\n/);
  if (form.target === "hook") project.lastHook = text;
  if (form.target === "punch") project.lastPunch = text;
  return saveProject(project, name);
}

function projectUsageForName(projectName: string) {
  const name = compactWhitespace(projectName);
  if (!name) return EMPTY_USAGE();
  const project = loadProject(name);
  return cloneUsage(project?.usage);
}

function mergeUsageIntoProject(projectName: string, usage: TokenUsage) {
  const name = compactWhitespace(projectName);
  if (!name || !usage.totalTokens) return cloneUsage(projectUsageForName(name));
  const project = loadProject(name) || createProject(name);
  mergeUsage(project.usage, cloneUsage(usage));
  saveProject(project, name);
  return cloneUsage(project.usage);
}

function buildLocalRepairLine(lines: string[], index: number, session: WorkspaceSession) {
  const context = sectionContext(lines, index);
  const cue = chooseSceneCue(session, index);
  const scene = SCENE_BANK[index % SCENE_BANK.length];
  const rng = mulberry32(hashString([cue, scene, context.section, index, session.config.lane].join("|")));
  const pick = <T,>(items: T[]) => items[Math.floor(rng() * items.length) % items.length];
  if (session.target === "hook" || /^hook/i.test(context.section)) {
    const templates = session.config.lane === "hit"
      ? [
          scene + ", " + cue + " stays locked in place",
          "Cold timing " + scene + ", " + cue + " lands clean",
          "Hands steady " + scene + ", " + cue + " holds firm",
          cue + " cuts right " + scene
        ]
      : session.config.lane === "battle"
        ? [
            "Say " + cue + " direct and the whole room shifts",
            "You hear " + cue + " once and your whole stance folds",
            scene + ", I bring " + cue + " back with teeth"
          ]
        : [
            scene + ", I keep " + cue + " close to the ribs",
            "Cold rail in my palm, " + cue + " stays sharp",
            "Wet concrete underfoot, " + cue + " comes back"
          ];
    return sanitizeGeneratedLine(pick(templates), session.config);
  }
  if (session.target === "punch" || context.lastLabel === "setup" || context.lastLabel === "punch") {
    const generated = localGeneratePunchlines(session.punch, session.config, session.blueprint)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((line) => !/^(setup:|punch:)/i.test(line));
    const fallback = context.lastLabel === "punch"
      ? pick([
          "I cut the bluff short and leave your claim in the lights",
          "I land on the point and your whole angle folds",
          "I press the seam and the borrowed image breaks"
        ])
      : pick([
          "You sell the posture loud while the cracks show",
          "You lean on the noise, I keep the line exact",
          "You rush the room, I hold the angle still"
        ]);
    return sanitizeGeneratedLine(generated[context.offset % Math.max(1, generated.length)] || fallback, session.config);
  }
  const templates = session.config.lane === "hit"
    ? [
        "Clean timing in my step, I keep " + cue + " in frame",
        "I move with " + cue + " steady " + scene,
        scene + ", I keep the whole run clean"
      ]
    : session.config.lane === "battle"
      ? [
          "You wear " + cue + " loud, I test it " + scene,
          "You sell the image bold, I cut it at the seam",
          "I hold the point still while your whole claim slips"
        ]
      : [
          scene + ", I keep " + cue + " under my ribs",
          "Cold detail on my sleeve, " + cue + " in the breath",
          "I drag " + cue + " through the damp hall and make it real"
        ];
  return sanitizeGeneratedLine(pick(templates), session.config);
}

function lineCandidateScore(line: string, session: WorkspaceSession, otherLines: Set<string>) {
  const normalized = normalizeLine(line);
  if (!normalized) return -999;
  let score = 40;
  if (otherLines.has(normalized)) score -= 60;
  if (hasPlaceholderToken(line)) score -= 40;
  if (isCorny(line)) score -= 22;
  if (isAIClicheLine(line)) score -= 24;
  if (isGenericLine(line)) score -= 26;
  if (/the line comes back|all eyes on us|shine bright/i.test(line)) score -= 30;
  if (isIncompleteBar(line)) score -= 28;
  if (isPromptEchoLine(line, session.config.prompt)) score -= 22;
  if (lineHasGroundedDetail(line)) score += 18;
  else if (session.config.lane !== "hit") score -= 8;
  if (session.config.lane === "battle" && /\b(you|your)\b/i.test(line)) score += 8;
  const anchorHit = anchorWords(session.blueprint).some((word) => normalized.includes(word));
  if (session.target === "hook" && anchorHit) score += 8;
  score += Math.min(12, normalized.split(/\s+/).filter(Boolean).length);
  return score;
}

async function repairLineCandidates(lines: string[], index: number, session: WorkspaceSession, model: string) {
  const original = lines[index];
  const otherLines = uniqueOtherLines(lines, index);
  const usage = EMPTY_USAGE();
  const candidates: string[] = [original];
  if (session.aiFirst) {
    try {
      const ai = await polishLineGroq(
        original,
        session.config,
        session.target === "hook" ? 2 : 3,
        model,
        (batch) => mergeUsage(usage, batch)
      );
      if (ai && ai.trim()) candidates.push(sanitizeGeneratedLine(ai, session.config));
    } catch {
      // keep local fallback
    }
  }
  candidates.push(buildLocalRepairLine(lines, index, session));
  return {
    usage,
    candidates: candidates
      .filter((line, idx, arr) => arr.findIndex((item) => normalizeLine(item) === normalizeLine(line)) === idx)
      .sort((a, b) => lineCandidateScore(b, session, otherLines) - lineCandidateScore(a, session, otherLines))
  };
}

async function applyDiagnosticPass(session: WorkspaceSession, current: string, model: string) {
  let working = buildWorkspaceResultFromText(current, session, { mode: "fixed", usage: EMPTY_USAGE() });
  const usage = EMPTY_USAGE();
  const accepted: number[] = [];
  const rejected: number[] = [];
  const skipped: number[] = [];
  const pre = working;
  const targets = pre.diagnostics.lines.map((item) => item.index);
  for (const index of targets) {
    const lines = working.text.split(/\r?\n/);
    if (!lines[index] || /^(title:|setup:|punch:|\[)/i.test(lines[index].trim())) continue;
    if (session.keepLines.has(index)) {
      skipped.push(index);
      continue;
    }
    const candidateSet = await repairLineCandidates(lines, index, session, model);
    mergeUsage(usage, candidateSet.usage);
    let nextAccepted = false;
    for (const candidate of candidateSet.candidates) {
      if (candidate === lines[index]) continue;
      const nextLines = [...lines];
      nextLines[index] = candidate;
      const stitched = session.target === "song"
        ? postProcessSong(nextLines.join("\n"))
        : sanitizeGeneratedText(nextLines.join("\n"), session.config);
      const next = buildWorkspaceResultFromText(stitched, session, { mode: "fixed", usage: EMPTY_USAGE() });
      if (!lineRepairAccepted(next, working, index)) continue;
      working = next;
      accepted.push(index);
      nextAccepted = true;
      break;
    }
    if (!nextAccepted) rejected.push(index);
  }
  return { text: working.text, usage, accepted, rejected, skipped };
}

async function polishText(session: WorkspaceSession, text: string, model: string) {
  let working = buildWorkspaceResultFromText(text, session, { mode: "polished", usage: EMPTY_USAGE() });
  const usage = EMPTY_USAGE();
  for (let i = 0; i < working.lineViews.length; i += 1) {
    const lines = working.text.split(/\r?\n/);
    const line = lines[i] || "";
    if (!line.trim() || /^(title:|setup:|punch:|\[)/i.test(line.trim())) continue;
    if (session.keepLines.has(i)) continue;
    const candidateSet = await repairLineCandidates(lines, i, session, model);
    mergeUsage(usage, candidateSet.usage);
    for (const candidate of candidateSet.candidates) {
      if (candidate === line) continue;
      const nextLines = [...lines];
      nextLines[i] = candidate;
      const stitched = session.target === "song"
        ? postProcessSong(nextLines.join("\n"))
        : sanitizeGeneratedText(nextLines.join("\n"), session.config);
      const next = buildWorkspaceResultFromText(stitched, session, { mode: "polished", usage: EMPTY_USAGE() });
      if (!lineRepairAccepted(next, working, i)) continue;
      working = next;
      break;
    }
  }
  return { text: working.text, usage };
}

async function regenerateCandidate(session: WorkspaceSession, model: string) {
  const generated = await generateTarget({ ...session, model });
  return buildWorkspaceResultFromText(generated.text, session, generated);
}

async function runFixDiagnostics(
  session: WorkspaceSession,
  text: string,
  model: string,
  options: { allowAi?: boolean; maxPasses?: number; allowRegenerate?: boolean } = {}
) {
  const effectiveSession = options.allowAi === false ? { ...session, aiFirst: false } : session;
  const maxPasses = typeof options.maxPasses === "number" ? options.maxPasses : 4;
  const allowRegenerate = options.allowRegenerate !== false;
  const usage = EMPTY_USAGE();
  let best = buildWorkspaceResultFromText(text, effectiveSession, {
    mode: "fixed",
    usage: EMPTY_USAGE()
  });
  let current = best.text;
  let lastNormalized = normalizeLine(current);
  const warnings: string[] = [];
  let rejectedLines = 0;
  for (let pass = 0; pass < maxPasses; pass += 1) {
    if (!best.diagnostics.summary.bad && !best.diagnostics.summary.warn) break;
    const repaired = await applyDiagnosticPass(effectiveSession, current, model);
    mergeUsage(usage, repaired.usage);
    rejectedLines += repaired.rejected.length;
    const normalized = normalizeLine(repaired.text);
    if (!normalized || normalized === lastNormalized) break;
    lastNormalized = normalized;
    const next = buildWorkspaceResultFromText(repaired.text, effectiveSession, {
      mode: "fixed",
      usage
    });
    if (isBetterResult(next, best)) {
      best = next;
      current = next.text;
    }
    if (!best.diagnostics.summary.bad && !best.diagnostics.summary.warn) break;
    if (allowRegenerate && pass === 1) {
      const regenerated = await regenerateCandidate(effectiveSession, model);
      mergeUsage(usage, regenerated.usage);
      if (isBetterResult(regenerated, best)) {
        best = { ...regenerated, mode: "fixed", usage: cloneUsage(usage) };
        current = best.text;
      }
    }
  }
  if (rejectedLines) {
    warnings.push("Kept " + rejectedLines + " line change(s) out because they would have worsened diagnostics.");
  }
  if (best.diagnostics.summary.bad) {
    const hardLabels = best.diagnostics.buckets
      .filter((bucket) => bucket.type === "bad")
      .slice(0, 4)
      .map((bucket) => bucket.label);
    warnings.push("Hard issues remain: " + (hardLabels.join(", ") || "unresolved bad diagnostics") + ".");
  }
  if (best.diagnostics.summary.bad || best.diagnostics.summary.warn) {
    warnings.push(
      "Diagnostics improved, but " +
      (best.diagnostics.summary.bad + best.diagnostics.summary.warn) +
      " issue(s) still remain after the safe pass limit."
    );
  }
  return buildWorkspaceResultFromText(best.text, effectiveSession, {
    mode: "fixed",
    usage,
    warning: warnings.join(" ").trim() || best.warning
  });
}

async function runIdealPass(session: WorkspaceSession, text: string, model: string) {
  const base = buildWorkspaceResultFromText(text, session, {
    mode: "ideal-pass",
    usage: EMPTY_USAGE()
  });
  const fastFixed = await runFixDiagnostics(session, text, model, { allowAi: false, maxPasses: 2, allowRegenerate: false });
  const regenerated = await regenerateCandidate(session, model);
  const usage = EMPTY_USAGE();
  mergeUsage(usage, fastFixed.usage);
  mergeUsage(usage, regenerated.usage);
  const best = [base, fastFixed, regenerated].sort((a, b) => {
    const aIssues = countIssues(a);
    const bIssues = countIssues(b);
    if (aIssues !== bIssues) return aIssues - bIssues;
    return b.score.score - a.score.score;
  })[0];
  return buildWorkspaceResultFromText(best.text, session, {
    mode: "ideal-pass",
    usage,
    warning: best.warning || "Fast pass chosen by fewest diagnostics issues, then highest lane score."
  });
}

async function loadModelCatalog(defaultModel: string) {
  try {
    const live = await groqListModels();
    const ids = live.map((item) => item.id);
    if (!ids.includes(defaultModel)) live.unshift({ id: defaultModel } as GroqModelInfo);
    return live;
  } catch {
    const deduped = Array.from(new Set([defaultModel, ...STATIC_MODELS]));
    return deduped.map((id) => ({ id }));
  }
}

function normalizeAssistantCommand(value: unknown): AssistantCommand | null {
  return value === "generate" || value === "polish" || value === "fix" || value === "ideal" || value === "save" || value === "load"
    ? value
    : null;
}

function parseAssistantEnvelope(raw: string) {
  const match = String(raw || "").match(/\{[\s\S]*\}/);
  if (match) {
    try {
      const parsed = JSON.parse(match[0]);
      return {
        reply: compactWhitespace(parsed?.reply || ""),
        command: normalizeAssistantCommand(parsed?.command)
      };
    } catch {
      // fall through
    }
  }
  return { reply: compactWhitespace(raw), command: null };
}

function assistantContextSummary(session: WorkspaceSession, text: string) {
  const result = buildWorkspaceResultFromText(text, session, { mode: "loaded", usage: EMPTY_USAGE() });
  return [
    "Target: " + session.target,
    "Lane: " + session.config.lane,
    "Project: " + (session.projectName || "untitled"),
    "Score: " + result.score.score,
    "Diagnostics bad/warn: " + result.diagnostics.summary.bad + "/" + result.diagnostics.summary.warn,
    "Keep lines: " + (Array.from(session.keepLines).map((index) => index + 1).join(", ") || "none"),
    "Issue buckets: " + (result.diagnostics.buckets.map((bucket) => bucket.label + " x" + bucket.count).join("; ") || "none"),
    "Commands: " + ASSISTANT_COMMANDS.map((item) => item.id + "=" + item.description).join(" | "),
    "Current draft:",
    text || "[empty]"
  ].join("\n");
}

async function runAssistantChat(
  session: WorkspaceSession,
  text: string,
  history: AssistantMessage[],
  model: string
) {
  const messages = [
    {
      role: "system" as const,
      content: [
        "You are the Barz UI corner assistant.",
        "Return strict JSON with keys reply and command.",
        "reply must be short, direct, and helpful.",
        "command must be one of generate, polish, fix, ideal, save, load, or null.",
        "Only set command when the user clearly asks for that action.",
        "Never use markdown fences."
      ].join(" ")
    },
    {
      role: "user" as const,
      content: assistantContextSummary(session, text)
    },
    ...history.slice(-8).map((item) => ({
      role: item.role,
      content: item.content
    }))
  ];
  const result = await groqChatWithUsage(messages, model || session.model, {
    temperature: 0.3,
    maxCompletionTokens: 220
  });
  const envelope = parseAssistantEnvelope(result.text);
  return {
    reply: envelope.reply || "I can help tighten the draft or run one of the workspace commands.",
    command: envelope.command,
    usage: result.usage
  };
}

function extensionForMime(mimeType: string) {
  if (/mpeg/i.test(mimeType)) return ".mp3";
  if (/wav/i.test(mimeType)) return ".wav";
  if (/mp4|m4a/i.test(mimeType)) return ".m4a";
  if (/ogg/i.test(mimeType)) return ".ogg";
  if (/webm/i.test(mimeType)) return ".webm";
  return ".bin";
}

async function transcribeAssistantAudio(base64Audio: string, mimeType: string) {
  const clean = String(base64Audio || "").replace(/^data:[^;]+;base64,/, "");
  if (!clean) throw new Error("Audio payload is empty");
  const tempFile = path.join(
    os.tmpdir(),
    "barz-ui-" + Date.now() + "-" + Math.random().toString(16).slice(2) + extensionForMime(mimeType || "")
  );
  fs.writeFileSync(tempFile, Buffer.from(clean, "base64"));
  try {
    return await groqTranscribeAudio(tempFile);
  } finally {
    if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
  }
}

function buildAppDocument(initial: WorkspaceForm) {
  const initialJson = JSON.stringify(initial).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#0a0f16" />
  <link rel="manifest" href="/manifest.webmanifest" />
  <link rel="icon" href="/icon.svg" type="image/svg+xml" />
  <title>Barz UI</title>
  <link rel="stylesheet" href="/app.css" />
</head>
<body>
  <script>window.__BARZ_INITIAL=${initialJson};</script>
  <div id="app"></div>
  <script src="/app.js"></script>
</body>
</html>`;
}

function buildAppStyles() {
  return `
:root{--bg:#070b10;--panel:#101722;--panel-2:#0d1420;--line:#223246;--text:#f2f6fb;--muted:#99a9bc;--accent:#52e3c2;--accent-2:#7ad7ff;--danger:#ff6b7a;--warning:#ffb25b;--shadow:0 22px 60px rgba(0,0,0,.34);--mono:"Cascadia Code","Consolas",monospace;--display:"Bahnschrift SemiCondensed","Segoe UI",sans-serif}
*{box-sizing:border-box}html,body{margin:0;height:100%;background:
radial-gradient(circle at top left,rgba(82,227,194,.12),transparent 28%),
radial-gradient(circle at top right,rgba(122,215,255,.12),transparent 24%),
linear-gradient(180deg,#0a1119 0,#070b10 60%,#05080c 100%);color:var(--text);font-family:var(--display)}
body{overflow:hidden}button,input,select,textarea{font:inherit}button{transition:transform .18s ease,background .18s ease,border-color .18s ease,box-shadow .18s ease}button:hover{transform:translateY(-1px)}
#app{height:100%}.shell{display:grid;grid-template-columns:420px minmax(0,1fr);height:100%}.sidebar{border-right:1px solid var(--line);background:linear-gradient(180deg,rgba(14,20,31,.98),rgba(10,15,24,.94));padding:18px;overflow:auto}.main{display:grid;grid-template-rows:auto auto minmax(0,1fr);padding:18px;gap:14px;overflow:hidden;position:relative}
.brand h1{margin:0;font-size:34px;letter-spacing:.08em;text-transform:uppercase}.brand p{margin:8px 0 0;color:var(--muted);line-height:1.45}.status{padding:12px 14px;border:1px solid rgba(122,215,255,.16);background:linear-gradient(180deg,rgba(255,255,255,.045),rgba(255,255,255,.02));min-height:46px;color:var(--muted);border-radius:14px}.status.warn{color:#ffd7bf;border-color:rgba(255,123,84,.45);background:rgba(255,123,84,.08)}
.grid{display:grid;gap:12px}.grid.two{grid-template-columns:1fr 1fr}.field{display:grid;gap:6px}.field label{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#b6c6d8}input[type=text],select,textarea{width:100%;background:rgba(255,255,255,.035);color:var(--text);border:1px solid rgba(122,215,255,.12);padding:11px 12px;border-radius:12px;outline:none}input[type=text]:focus,select:focus,textarea:focus{border-color:rgba(82,227,194,.48);box-shadow:0 0 0 1px rgba(82,227,194,.28)}textarea{min-height:78px;resize:vertical}input[type=range]{width:100%}input[type=checkbox]{accent-color:var(--accent)}.toggle{display:flex;gap:8px;align-items:center;color:var(--muted);font-size:14px}
.sliders{display:grid;grid-template-columns:1fr 1fr;gap:10px}.slider label{display:flex;justify-content:space-between}.slider output{color:var(--accent);font-family:var(--mono)}
.actions{display:flex;flex-wrap:wrap;gap:10px}.actions button,.tabbar button,.copybar button,.line-inline-actions button,.line-panel-actions button,.assistant-actions button,.assistant-tools button{border:1px solid rgba(122,215,255,.14);background:rgba(255,255,255,.045);color:var(--text);padding:10px 14px;border-radius:999px;cursor:pointer}
.actions .primary{background:linear-gradient(135deg,#23c6a9,#118ab2);border-color:transparent;box-shadow:0 14px 32px rgba(17,138,178,.25)}.actions .danger{background:linear-gradient(135deg,#ff7b54,#f95738);border-color:transparent}
.summary{display:grid;grid-template-columns:repeat(10,minmax(0,1fr));gap:10px}.chip{border:1px solid rgba(122,215,255,.12);background:linear-gradient(180deg,rgba(255,255,255,.04),rgba(255,255,255,.02));padding:10px 12px;border-radius:14px;min-height:72px;box-shadow:var(--shadow)}.chip .k{display:block;font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.08em}.chip .v{display:block;margin-top:6px;font-size:14px;line-height:1.35}
.workspace{display:grid;grid-template-rows:auto minmax(0,1fr);min-height:0}.tabbar{display:flex;gap:8px;flex-wrap:wrap}.tabbar button.active{background:rgba(82,227,194,.14);border-color:rgba(82,227,194,.45);color:#dffff7}.panes{display:grid;min-height:0}.pane{display:none;min-height:0;border:1px solid rgba(122,215,255,.12);background:linear-gradient(180deg,rgba(15,22,33,.96),rgba(10,15,23,.92));border-radius:20px;overflow:hidden;box-shadow:var(--shadow)}.pane.active{display:grid;grid-template-rows:auto minmax(0,1fr)}
.pane-head{display:flex;justify-content:space-between;align-items:center;padding:14px 16px;border-bottom:1px solid rgba(122,215,255,.12)}.pane-head h2{margin:0;font-size:18px;letter-spacing:.05em;text-transform:uppercase}.pane-body{padding:16px;overflow:auto}.copybar{display:flex;gap:8px;flex-wrap:wrap}
.output-layout{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:16px;min-height:0}.output-main{min-width:0}.legend{margin:0 0 14px;color:var(--muted);font-size:13px;line-height:1.45}
.line-row{display:grid;grid-template-columns:minmax(0,1fr) 250px;gap:14px;padding:10px 12px;border-radius:16px;border:1px solid rgba(255,255,255,.04);margin-bottom:8px;background:rgba(255,255,255,.015)}.line-row.is-selectable{cursor:pointer}.line-row.selected{border-color:rgba(82,227,194,.55);box-shadow:0 0 0 1px rgba(82,227,194,.34),0 20px 40px rgba(0,0,0,.2)}.line-row.is-keep{border-color:rgba(82,227,194,.26);background:rgba(82,227,194,.07)}.line-row.tone-anchor{background:rgba(82,227,194,.07);border-color:rgba(82,227,194,.2)}.line-row.tone-punch{background:rgba(255,123,84,.08);border-color:rgba(255,123,84,.2)}.line-row.tone-scene{background:rgba(80,140,255,.07);border-color:rgba(80,140,255,.18)}.line-row.tone-tighten{background:rgba(255,107,122,.08);border-color:rgba(255,107,122,.26)}.line-row.role-section,.line-row.role-title,.line-row.role-label{grid-template-columns:1fr}.line-row.role-section .line-text,.line-row.role-title .line-text,.line-row.role-label .line-text{font-weight:700;text-transform:uppercase;letter-spacing:.06em}
.line-main{display:grid;gap:8px;min-width:0}.line-text{font-family:var(--mono);white-space:pre-wrap;line-height:1.55;word-break:break-word}.line-note{font-size:13px;color:#d4deea;line-height:1.45}.line-note.empty{display:none}.line-flags{display:flex;flex-wrap:wrap;gap:6px;min-height:20px}.line-flag{font-size:11px;padding:4px 8px;border-radius:999px;background:rgba(255,255,255,.08);color:#f7d7dd}.line-flag.keep-flag{background:rgba(82,227,194,.15);color:#dffff7}.line-gap{height:10px}.line-inline-actions{display:flex;gap:8px;flex-wrap:wrap}.line-inline-actions button{padding:7px 11px;background:rgba(255,255,255,.03)}.rhyme-token{padding:0 1px;border-radius:4px;background:color-mix(in srgb,var(--rhyme) 18%, transparent);box-shadow:0 0 0 1px color-mix(in srgb,var(--rhyme) 55%, transparent);color:var(--rhyme)}
.line-panel{border:1px solid rgba(122,215,255,.12);border-radius:18px;background:linear-gradient(180deg,rgba(255,255,255,.04),rgba(255,255,255,.015));padding:14px;display:grid;grid-template-rows:auto auto 1fr auto;gap:12px;min-height:0}.line-panel h3{margin:0;font-size:15px;letter-spacing:.06em;text-transform:uppercase}.line-panel .muted{color:var(--muted);font-size:13px;line-height:1.45}.line-panel-meta{display:flex;flex-wrap:wrap;gap:8px}.line-panel-meta .pill{padding:5px 9px;border-radius:999px;background:rgba(255,255,255,.06);font-size:11px;letter-spacing:.06em;text-transform:uppercase}.line-panel textarea{min-height:150px;font-family:var(--mono)}.line-panel-actions{display:flex;flex-wrap:wrap;gap:8px}.line-panel-actions .danger{background:rgba(249,87,56,.14);border-color:rgba(249,87,56,.34)}.line-panel-actions .accent{background:rgba(82,227,194,.12);border-color:rgba(82,227,194,.34)}
.assistant-shell{position:fixed;right:22px;bottom:18px;width:min(360px,calc(100vw - 24px));background:linear-gradient(180deg,rgba(12,18,27,.98),rgba(7,11,16,.98));border:1px solid rgba(122,215,255,.16);border-radius:20px;box-shadow:0 30px 80px rgba(0,0,0,.45);display:grid;grid-template-rows:auto minmax(160px,1fr) auto auto auto;gap:10px;padding:14px;z-index:30}.assistant-head{display:flex;justify-content:space-between;align-items:center;gap:12px}.assistant-head h3{margin:0;font-size:15px;letter-spacing:.08em;text-transform:uppercase}.assistant-head label{display:flex;gap:8px;align-items:center;color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.08em}.assistant-log{display:grid;gap:8px;max-height:280px;overflow:auto;padding-right:4px}.assistant-msg{border-radius:16px;padding:10px 12px;line-height:1.45;font-size:14px}.assistant-msg.user{background:rgba(122,215,255,.12)}.assistant-msg.assistant{background:rgba(82,227,194,.1)}.assistant-msg .assistant-command{display:inline-flex;margin-top:8px;padding:4px 8px;border-radius:999px;background:rgba(255,255,255,.08);font-size:11px;letter-spacing:.06em;text-transform:uppercase}.assistant-tools{display:flex;justify-content:space-between;align-items:center;gap:8px;color:var(--muted);font-size:12px}.assistant-tools button.recording{background:rgba(249,87,56,.15);border-color:rgba(249,87,56,.4)}.assistant-input{min-height:76px}.assistant-actions{display:flex;gap:8px}.assistant-actions button.primary{background:linear-gradient(135deg,#23c6a9,#118ab2);border-color:transparent}.assistant-actions button.secondary{background:rgba(255,255,255,.05)}
pre{margin:0;font-family:var(--mono);white-space:pre-wrap;line-height:1.5}.hidden{display:none!important}
@media (max-width:1400px){.summary{grid-template-columns:repeat(5,minmax(0,1fr))}}
@media (max-width:1200px){.shell{grid-template-columns:380px minmax(0,1fr)}.line-row{grid-template-columns:1fr}.output-layout{grid-template-columns:1fr}.assistant-shell{width:min(340px,calc(100vw - 18px));right:12px;bottom:12px}}
@media (max-width:920px){body{overflow:auto}.shell{display:block;height:auto}.sidebar,.main{height:auto;overflow:visible}.summary{grid-template-columns:repeat(2,minmax(0,1fr))}.sliders,.grid.two{grid-template-columns:1fr}.assistant-shell{position:static;width:100%;margin-top:14px}.main{padding-bottom:18px}}
`;
}

function buildManifest() {
  return {
    name: "Barz UI",
    short_name: "Barz",
    start_url: "/",
    display: "standalone",
    background_color: "#070b10",
    theme_color: "#0a0f16",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }]
  };
}

function buildServiceWorker() {
  return `self.addEventListener("install",()=>self.skipWaiting());self.addEventListener("activate",(event)=>event.waitUntil(self.clients.claim()));`;
}

function buildIconSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="96" fill="#09111b"/><path d="M98 124h181c83 0 134 44 134 116 0 46-23 82-63 100l72 84H330l-58-69h-80v69H98V124Zm94 154h84c28 0 44-15 44-38s-16-38-44-38h-84v76Z" fill="#f3f7fb"/><path d="M333 132c24 0 43 18 43 42 0 23-19 42-43 42-23 0-42-19-42-42 0-24 19-42 42-42Z" fill="#52e3c2"/></svg>`;
}

function buildAppScript() {
  return `
(function(){
  const INITIAL = window.__BARZ_INITIAL || {};
  const $ = (id) => document.getElementById(id);
  const app = $("app");
  let currentResult = null;
  let currentModels = [];
  let currentKeepLines = Array.isArray(INITIAL.keepLines) ? INITIAL.keepLines.slice() : [];
  let selectedLineIndex = -1;
  let assistantHistory = [
    { role: "assistant", content: "Ask me to generate, polish, fix diagnostics, save, or load. The mic button records and sends a transcript." }
  ];
  let mediaRecorder = null;
  let mediaStream = null;
  let mediaChunks = [];

  app.innerHTML = [
    '<div class="shell">',
      '<aside class="sidebar">',
        '<div class="brand"><div><h1>Barz UI</h1><p>Diagnostics-safe repairs, line-level controls, token tracking, and a corner assistant that can talk, listen, and run workspace commands.</p></div></div>',
        '<div id="status" class="status">Ready.</div>',
        '<div class="grid" style="margin-top:14px">',
          '<div class="grid two">',
            '<div class="field"><label>Target</label><select id="target"><option value="song">Song</option><option value="hook">Hook</option><option value="punch">Punch</option></select></div>',
            '<div class="field"><label>Lane</label><select id="lane"><option value="hit">Hit</option><option value="underground">Underground</option><option value="battle">Battle</option></select></div>',
          '</div>',
          '<div class="grid two">',
            '<div class="field"><label>Model</label><select id="model"></select></div>',
            '<div class="field"><label>Project</label><input id="projectName" type="text" placeholder="project name" /></div>',
          '</div>',
          '<div class="grid two">',
            '<div class="field"><label>Energy</label><select id="energy"><option>focused</option><option>intense</option><option>smooth</option><option>uplift</option></select></div>',
            '<div class="field"><label>Perspective</label><select id="perspective"><option>first</option><option>second</option><option>third</option><option>introspective</option><option>confessional</option><option>observational</option></select></div>',
          '</div>',
          '<div class="grid two">',
            '<div class="field"><label>Genre</label><input id="genre" type="text" /></div>',
            '<div class="field"><label>Structure</label><select id="structure"><option value="v1-h-v2-h-v3-h">v1-h-v2-h-v3-h</option><option value="v1-v2-h-v3-h">v1-v2-h-v3-h</option><option value="v1-h-v2-bridge-h">v1-h-v2-bridge-h</option><option value="v1-h-v2-h-outro">v1-h-v2-h-outro</option></select></div>',
          '</div>',
          '<div class="field"><label>Prompt</label><textarea id="prompt"></textarea></div>',
          '<div class="grid two">',
            '<div class="field"><label>Rapmap</label><input id="rapMap" type="text" placeholder="12a 12a 12b 12b" /></div>',
            '<div class="field"><label>Originality Threshold</label><input id="originalityThreshold" type="text" /></div>',
          '</div>',
          '<div class="field"><label>Style Anchor</label><textarea id="styleSample"></textarea></div>',
          '<div class="sliders">',
            '<div class="field slider"><label>Rhyme <output id="rhymeDensityValue"></output></label><input id="rhymeDensity" type="range" min="0" max="100" /></div>',
            '<div class="field slider"><label>Internal <output id="internalDensityValue"></output></label><input id="internalDensity" type="range" min="0" max="100" /></div>',
            '<div class="field slider"><label>Wordplay <output id="wordplayDensityValue"></output></label><input id="wordplayDensity" type="range" min="0" max="100" /></div>',
            '<div class="field slider"><label>Imagery <output id="imageryIntensityValue"></output></label><input id="imageryIntensity" type="range" min="0" max="100" /></div>',
            '<div class="field slider"><label>Narrative <output id="narrativeComplexityValue"></output></label><input id="narrativeComplexity" type="range" min="0" max="100" /></div>',
            '<div class="field slider"><label>Polish <output id="polishIntensityValue"></output></label><input id="polishIntensity" type="range" min="0" max="100" /></div>',
            '<div class="field slider"><label>Gangster <output id="gangsterMeterValue"></output></label><input id="gangsterMeter" type="range" min="0" max="100" /></div>',
            '<div class="field slider"><label>Idioms <output id="idiomIntensityValue"></output></label><input id="idiomIntensity" type="range" min="0" max="100" /></div>',
            '<div class="field slider"><label>Homophones <output id="homophoneIntensityValue"></output></label><input id="homophoneIntensity" type="range" min="0" max="100" /></div>',
          '</div>',
          '<div class="grid two">',
            '<div class="field"><label>Hook Theme</label><input id="hookTheme" type="text" /></div>',
            '<div class="field"><label>Hook Keywords</label><input id="hookKeywords" type="text" /></div>',
          '</div>',
          '<div class="grid two">',
            '<div class="field"><label>Hook Mood</label><input id="hookMood" type="text" /></div>',
            '<div class="field"><label>Hook Bars</label><input id="hookBars" type="text" /></div>',
          '</div>',
          '<div class="grid two">',
            '<div class="field"><label>Punch Topic</label><input id="punchTopic" type="text" /></div>',
            '<div class="field"><label>Punch Keywords</label><input id="punchKeywords" type="text" /></div>',
          '</div>',
          '<div class="grid two">',
            '<div class="field"><label>Punch Setup</label><select id="punchSetup"><option>short</option><option>medium</option><option>long</option></select></div>',
            '<div class="field"><label>Punch Count</label><input id="punchCount" type="text" /></div>',
          '</div>',
          '<div class="grid two">',
            '<div class="field"><label>Punch Angle</label><input id="punchAngle" type="text" /></div>',
            '<div class="field"><label>Punch Tone</label><input id="punchTone" type="text" /></div>',
          '</div>',
          '<label class="toggle"><input id="aiFirst" type="checkbox" /> AI first</label>',
          '<label class="toggle"><input id="explicit" type="checkbox" /> Explicit</label>',
          '<label class="toggle"><input id="cornyFilter" type="checkbox" /> Corny filter</label>',
          '<label class="toggle"><input id="originalityGuard" type="checkbox" /> Originality guard</label>',
        '</div>',
      '</aside>',
      '<main class="main">',
        '<div class="actions">',
          '<button id="generate" class="primary">Generate</button>',
          '<button id="fixDiagnostics" class="danger">Fix Diagnostics</button>',
          '<button id="polish">Polish</button>',
          '<button id="idealPass">Closest To 100</button>',
          '<button id="saveProject">Save Project</button>',
          '<button id="loadProject">Load Project</button>',
          '<button id="refreshProjects">Refresh Projects</button>',
        '</div>',
        '<div class="summary">',
          '<div class="chip"><span class="k">Mode</span><span class="v" id="chipMode">waiting</span></div>',
          '<div class="chip"><span class="k">Lane</span><span class="v" id="chipLane">underground</span></div>',
          '<div class="chip"><span class="k">Score</span><span class="v" id="chipScore">0</span></div>',
          '<div class="chip"><span class="k">Bad</span><span class="v" id="chipBad">0</span></div>',
          '<div class="chip"><span class="k">Warn</span><span class="v" id="chipWarn">0</span></div>',
          '<div class="chip"><span class="k">Request</span><span class="v" id="chipRequest">0</span></div>',
          '<div class="chip"><span class="k">Session</span><span class="v" id="chipSession">0</span></div>',
          '<div class="chip"><span class="k">Project</span><span class="v" id="chipProject">0</span></div>',
          '<div class="chip"><span class="k">Cost</span><span class="v" id="chipCost">$0.000000</span></div>',
          '<div class="chip"><span class="k">Budget</span><span class="v" id="chipBudget">0 / 0</span></div>',
        '</div>',
        '<section class="workspace">',
          '<div class="tabbar">',
            '<button data-tab="output" class="active">Output</button>',
            '<button data-tab="diagnostics">Diagnostics</button>',
            '<button data-tab="blueprint">Blueprint</button>',
            '<button data-tab="score">Score</button>',
            '<button data-tab="cli">CLI Mirror</button>',
          '</div>',
          '<div class="panes">',
            '<div id="pane-output" class="pane active"><div class="pane-head"><h2>Output</h2><div class="copybar"><button data-copy="outputHtml">Copy Output</button><button data-copy="all">Copy All</button></div></div><div class="pane-body"><div class="output-layout"><div class="output-main"><p class="legend">Click any bar to lock it, delete it, or rewrite it. Keep lines are protected from fix and polish passes.</p><div id="outputHtml"></div></div><aside class="line-panel"><div><h3>Line Actions</h3><div class="muted" id="lineHint">Select a bar to edit or protect it.</div></div><div class="line-panel-meta" id="lineMeta"></div><textarea id="lineEditor" placeholder="Selected line text appears here."></textarea><div class="line-panel-actions"><button id="lineKeepToggle" class="accent">Keep</button><button id="lineDelete" class="danger">Delete</button><button id="lineApply">Apply Edit</button></div></aside></div></div></div>',
            '<div id="pane-diagnostics" class="pane"><div class="pane-head"><h2>Diagnostics</h2><div class="copybar"><button data-copy="diagnosticsText">Copy Diagnostics</button></div></div><div class="pane-body"><pre id="diagnosticsText"></pre></div></div>',
            '<div id="pane-blueprint" class="pane"><div class="pane-head"><h2>Blueprint</h2><div class="copybar"><button data-copy="blueprintText">Copy Blueprint</button></div></div><div class="pane-body"><pre id="blueprintText"></pre></div></div>',
            '<div id="pane-score" class="pane"><div class="pane-head"><h2>Score</h2><div class="copybar"><button data-copy="scoreText">Copy Score</button></div></div><div class="pane-body"><pre id="scoreText"></pre></div></div>',
            '<div id="pane-cli" class="pane"><div class="pane-head"><h2>CLI Mirror</h2><div class="copybar"><button data-copy="cliText">Copy CLI</button></div></div><div class="pane-body"><pre id="cliText"></pre></div></div>',
          '</div>',
        '</section>',
        '<section class="assistant-shell">',
          '<div class="assistant-head"><h3>Corner Assistant</h3><label><input id="assistantTts" type="checkbox" /> TTS</label></div>',
          '<div id="assistantLog" class="assistant-log"></div>',
          '<div class="assistant-tools"><button id="assistantMic" type="button">Mic</button><span id="assistantMicState">Idle</span></div>',
          '<textarea id="assistantInput" class="assistant-input" placeholder="Ask for a generate, polish, fix, save, or load command."></textarea>',
          '<div class="assistant-actions"><button id="assistantSend" class="primary" type="button">Send</button><button id="assistantClear" class="secondary" type="button">Clear</button></div>',
        '</section>',
      '</main>',
    '</div>'
  ].join("");

  function escapeHtml(value){
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function normalizeKeepLines(lines){
    return Array.from(new Set((Array.isArray(lines) ? lines : []).map((item)=>Number(item)).filter((item)=>Number.isInteger(item) && item >= 0))).sort((a,b)=>a-b);
  }
  function setStatus(text, warn){
    const el = $("status");
    el.textContent = text || "";
    el.className = warn ? "status warn" : "status";
  }
  function syncSlider(id){
    const input = $(id);
    const output = $(id + "Value");
    output.textContent = input.value;
  }
  function formatCost(value){
    const amount = Number(value || 0);
    if (!amount) return "$0.000000";
    if (amount >= 1) return "$" + amount.toFixed(2);
    if (amount >= 0.01) return "$" + amount.toFixed(4);
    return "$" + amount.toFixed(6);
  }
  function renderUsage(usage, usageMeta){
    $("chipRequest").textContent = String((usage && usage.totalTokens) || 0);
    $("chipSession").textContent = String((usageMeta && usageMeta.session && usageMeta.session.totalTokens) || 0);
    $("chipProject").textContent = String((usageMeta && usageMeta.project && usageMeta.project.totalTokens) || 0);
    const requestCost = (usageMeta && usageMeta.lastCostUsd) || (usage && usage.costUsd) || 0;
    const projectCost = (usageMeta && usageMeta.project && usageMeta.project.costUsd) || 0;
    $("chipCost").textContent = formatCost(requestCost) + " req | " + formatCost(projectCost) + " proj";
    if (usageMeta) {
      $("chipBudget").textContent = String((usageMeta.session && usageMeta.session.totalTokens) || 0) + " / " + String(usageMeta.budget || 0) + " | ctx " + String(usageMeta.contextLimit || 0);
    } else {
      $("chipBudget").textContent = "0 / 0";
    }
  }
  function applyForm(form){
    currentKeepLines = normalizeKeepLines(form.keepLines);
    $("target").value = form.target;
    $("lane").value = form.lane;
    $("projectName").value = form.projectName || "";
    $("energy").value = form.energy;
    $("perspective").value = form.perspective;
    $("genre").value = form.genre;
    $("structure").value = form.structure;
    $("prompt").value = form.prompt;
    $("rapMap").value = form.rapMap || "";
    $("originalityThreshold").value = String(form.originalityThreshold);
    $("styleSample").value = form.styleSample || "";
    $("hookTheme").value = form.hook.theme || "";
    $("hookKeywords").value = form.hook.keywords || "";
    $("hookMood").value = form.hook.mood || "";
    $("hookBars").value = String(form.hook.bars || 8);
    $("punchTopic").value = form.punch.topic || "";
    $("punchKeywords").value = form.punch.keywords || "";
    $("punchSetup").value = form.punch.setup || "medium";
    $("punchCount").value = String(form.punch.count || 5);
    $("punchAngle").value = form.punch.angle || "";
    $("punchTone").value = form.punch.tone || "";
    ["rhymeDensity","internalDensity","wordplayDensity","imageryIntensity","narrativeComplexity","polishIntensity","gangsterMeter","idiomIntensity","homophoneIntensity"].forEach((id)=>{ $(id).value = String(form.sliders[id]); syncSlider(id); });
    $("aiFirst").checked = !!form.aiFirst;
    $("explicit").checked = !!form.explicit;
    $("cornyFilter").checked = !!form.cornyFilter;
    $("originalityGuard").checked = !!form.originalityGuard;
    if (currentModels.find((item) => item.id === form.model)) $("model").value = form.model;
    renderLinePanel();
  }
  function collectForm(){
    return {
      target: $("target").value,
      lane: $("lane").value,
      projectName: $("projectName").value.trim(),
      model: $("model").value,
      aiFirst: $("aiFirst").checked,
      prompt: $("prompt").value,
      energy: $("energy").value,
      perspective: $("perspective").value,
      genre: $("genre").value,
      structure: $("structure").value,
      rapMap: $("rapMap").value,
      originalityThreshold: $("originalityThreshold").value,
      styleSample: $("styleSample").value,
      explicit: $("explicit").checked,
      cornyFilter: $("cornyFilter").checked,
      originalityGuard: $("originalityGuard").checked,
      keepLines: normalizeKeepLines(currentKeepLines),
      sliders: {
        rhymeDensity: Number($("rhymeDensity").value),
        internalDensity: Number($("internalDensity").value),
        wordplayDensity: Number($("wordplayDensity").value),
        imageryIntensity: Number($("imageryIntensity").value),
        narrativeComplexity: Number($("narrativeComplexity").value),
        polishIntensity: Number($("polishIntensity").value),
        gangsterMeter: Number($("gangsterMeter").value),
        idiomIntensity: Number($("idiomIntensity").value),
        homophoneIntensity: Number($("homophoneIntensity").value)
      },
      hook: {
        theme: $("hookTheme").value,
        keywords: $("hookKeywords").value,
        mood: $("hookMood").value,
        bars: Number($("hookBars").value),
        callResponse: false
      },
      punch: {
        topic: $("punchTopic").value,
        keywords: $("punchKeywords").value,
        setup: $("punchSetup").value,
        count: Number($("punchCount").value),
        angle: $("punchAngle").value,
        tone: $("punchTone").value
      }
    };
  }
  function lineViewAt(index){
    return currentResult && currentResult.lineViews ? currentResult.lineViews.find((item)=>item.index === index) : null;
  }
  function bindLineInteractions(){
    const container = $("outputHtml");
    container.querySelectorAll(".line-row.is-selectable").forEach((row)=>{
      row.addEventListener("click", (event)=>{
        const button = event.target.closest("button[data-line-action]");
        if (button) event.stopPropagation();
        const index = Number(row.getAttribute("data-line-index"));
        if (Number.isInteger(index)) selectLine(index);
      });
    });
    container.querySelectorAll("button[data-line-action='select']").forEach((button)=>{
      button.addEventListener("click", (event)=>{
        event.preventDefault();
        event.stopPropagation();
        const index = Number(button.getAttribute("data-line-index"));
        if (Number.isInteger(index)) selectLine(index);
      });
    });
  }
  function renderLinePanel(){
    const view = lineViewAt(selectedLineIndex);
    const meta = $("lineMeta");
    const editor = $("lineEditor");
    const hint = $("lineHint");
    const keepBtn = $("lineKeepToggle");
    const deleteBtn = $("lineDelete");
    const applyBtn = $("lineApply");
    document.querySelectorAll(".line-row.selected").forEach((row)=>row.classList.remove("selected"));
    if (Number.isInteger(selectedLineIndex) && selectedLineIndex >= 0) {
      const row = $("outputHtml").querySelector(".line-row[data-line-index='" + selectedLineIndex + "']");
      if (row) row.classList.add("selected");
    }
    if (!view || view.role !== "bar") {
      meta.innerHTML = "";
      editor.value = "";
      editor.disabled = true;
      keepBtn.disabled = true;
      deleteBtn.disabled = true;
      applyBtn.disabled = true;
      hint.textContent = currentResult ? "Select a bar to keep, delete, or rewrite it." : "Generate or load a draft first.";
      return;
    }
    const kept = currentKeepLines.includes(view.index);
    meta.innerHTML = [
      '<span class="pill">Line ' + (view.index + 1) + '</span>',
      '<span class="pill">' + escapeHtml(view.tone) + '</span>',
      '<span class="pill">' + escapeHtml(kept ? "kept" : "editable") + '</span>'
    ].concat((view.flags || []).map((flag)=>'<span class="pill">' + escapeHtml(flag) + '</span>')).join("");
    editor.disabled = false;
    keepBtn.disabled = false;
    deleteBtn.disabled = false;
    applyBtn.disabled = false;
    editor.value = view.text;
    keepBtn.textContent = kept ? "Unkeep" : "Keep";
    hint.textContent = kept
      ? "This line is protected. Fix and polish will skip it until you unkeep it."
      : (view.note || "Direct edit the bar, then preview diagnostics and score.");
  }
  function selectLine(index){
    selectedLineIndex = index;
    renderLinePanel();
  }
  function renderResult(result){
    currentResult = result;
    currentKeepLines = normalizeKeepLines(result.keepLines || currentKeepLines);
    $("outputHtml").innerHTML = result.renderedTextHtml || "";
    $("diagnosticsText").textContent = result.diagnostics.text || "";
    $("blueprintText").textContent = result.blueprintText || "";
    $("scoreText").textContent = result.scoreText || "";
    $("cliText").textContent = result.cliMirror || "";
    $("chipMode").textContent = result.mode;
    $("chipLane").textContent = result.lane;
    $("chipScore").textContent = String(result.score.score);
    $("chipBad").textContent = String(result.diagnostics.summary.bad);
    $("chipWarn").textContent = String(result.diagnostics.summary.warn);
    renderUsage(result.usage, result.usageMeta);
    if (selectedLineIndex >= result.lineViews.length) selectedLineIndex = result.lineViews.length - 1;
    bindLineInteractions();
    renderLinePanel();
    setStatus(result.warning ? result.warning : "Ready.", !!result.warning);
  }
  function currentText(){
    return currentResult ? currentResult.text : "";
  }
  function replaceLine(text, index, nextLine){
    const lines = String(text || "").split(/\\r?\\n/);
    lines[index] = nextLine;
    return lines.join("\\n");
  }
  function removeLine(text, index){
    const lines = String(text || "").split(/\\r?\\n/);
    lines.splice(index, 1);
    return lines.join("\\n");
  }
  function reindexKeepLinesAfterDelete(index){
    currentKeepLines = normalizeKeepLines(currentKeepLines.filter((item)=>item !== index).map((item)=>item > index ? item - 1 : item));
  }
  async function post(url, body){
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Request failed");
    return data;
  }
  async function previewText(nextText, pending){
    setStatus(pending, false);
    try {
      const form = collectForm();
      const result = await post("/api/preview", { form: form, text: nextText });
      if (result.form) applyForm(result.form);
      if (result.result) renderResult(result.result);
      else renderResult(result);
    } catch (error) {
      setStatus(String(error && error.message ? error.message : error), true);
    }
  }
  async function run(endpoint, pending, overrideText){
    setStatus(pending, false);
    try {
      const payload = collectForm();
      const body = { form: payload, text: typeof overrideText === "string" ? overrideText : currentText() };
      const result = await post(endpoint, body);
      if (result.form) applyForm(result.form);
      if (result.result) renderResult(result.result);
      else if (result.text || result.renderedTextHtml) renderResult(result);
      if (result.projects) await refreshProjects(true);
      return result;
    } catch (error) {
      setStatus(String(error && error.message ? error.message : error), true);
      throw error;
    }
  }
  async function refreshModels(){
    const res = await fetch("/api/models");
    const data = await res.json();
    currentModels = data.models || [];
    const select = $("model");
    select.innerHTML = currentModels.map((item)=>'<option value="' + item.id + '">' + item.id + '</option>').join("");
    const desired = (INITIAL.model || data.selected || "").trim();
    if (desired) select.value = desired;
  }
  async function refreshProjects(silent){
    try {
      const res = await fetch("/api/projects");
      const data = await res.json();
      if (!silent) setStatus("Projects: " + ((data.projects || []).join(", ") || "none yet"), false);
    } catch {
      if (!silent) setStatus("Project list unavailable.", true);
    }
  }
  async function saveProject(){
    const form = collectForm();
    const name = form.projectName || "barz-ui";
    $("projectName").value = name;
    await run("/api/project/save", "Saving project...");
  }
  async function loadProject(){
    const name = $("projectName").value.trim();
    if (!name) return setStatus("Enter a project name first.", true);
    try {
      const data = await post("/api/project/load", { name: name, target: $("target").value });
      applyForm(data.form);
      if (data.result) renderResult(data.result);
      setStatus("Project loaded: " + name, false);
    } catch (error) {
      setStatus(String(error && error.message ? error.message : error), true);
    }
  }
  async function copyNamed(kind){
    let text = "";
    if (kind === "outputHtml") text = currentResult ? currentResult.text : "";
    if (kind === "diagnosticsText") text = $("diagnosticsText").textContent || "";
    if (kind === "blueprintText") text = $("blueprintText").textContent || "";
    if (kind === "scoreText") text = $("scoreText").textContent || "";
    if (kind === "cliText") text = $("cliText").textContent || "";
    if (kind === "all" && currentResult) {
      text = [
        currentResult.text,
        "",
        "[Diagnostics]",
        $("diagnosticsText").textContent || "",
        "",
        "[Blueprint]",
        $("blueprintText").textContent || "",
        "",
        "[Score]",
        $("scoreText").textContent || "",
        "",
        "[CLI Mirror]",
        $("cliText").textContent || ""
      ].join("\\n");
    }
    if (!text.trim()) return setStatus("Nothing to copy yet.", true);
    try {
      await navigator.clipboard.writeText(text);
      setStatus("Copied.", false);
    } catch {
      setStatus("Clipboard copy failed.", true);
    }
  }
  async function toggleKeepSelectedLine(){
    if (!currentResult || selectedLineIndex < 0) return setStatus("Select a line first.", true);
    const exists = currentKeepLines.includes(selectedLineIndex);
    currentKeepLines = exists
      ? currentKeepLines.filter((item)=>item !== selectedLineIndex)
      : currentKeepLines.concat(selectedLineIndex);
    currentKeepLines = normalizeKeepLines(currentKeepLines);
    await previewText(currentText(), exists ? "Line unlocked." : "Line locked from fix and polish.");
  }
  async function applyLineEdit(){
    if (!currentResult || selectedLineIndex < 0) return setStatus("Select a line first.", true);
    const nextText = replaceLine(currentText(), selectedLineIndex, $("lineEditor").value);
    await previewText(nextText, "Previewing edited line...");
  }
  async function deleteSelectedLine(){
    if (!currentResult || selectedLineIndex < 0) return setStatus("Select a line first.", true);
    const nextText = removeLine(currentText(), selectedLineIndex);
    reindexKeepLinesAfterDelete(selectedLineIndex);
    selectedLineIndex = Math.max(0, selectedLineIndex - 1);
    await previewText(nextText, "Removing line...");
  }
  function renderAssistantLog(){
    $("assistantLog").innerHTML = assistantHistory.map((item)=>{
      const command = item.command ? '<span class="assistant-command">' + escapeHtml(item.command) + '</span>' : '';
      return '<div class="assistant-msg ' + item.role + '"><div>' + escapeHtml(item.content) + '</div>' + command + '</div>';
    }).join("");
    $("assistantLog").scrollTop = $("assistantLog").scrollHeight;
  }
  function speakAssistant(text){
    if (!$("assistantTts").checked || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(String(text || ""));
    utter.rate = 1;
    utter.pitch = 1;
    window.speechSynthesis.speak(utter);
  }
  function syncAssistantUsage(data){
    if (currentResult) {
      currentResult.usage = data.usage || currentResult.usage;
      currentResult.usageMeta = data.usageMeta || currentResult.usageMeta;
    }
    renderUsage(data.usage || (currentResult && currentResult.usage), data.usageMeta || (currentResult && currentResult.usageMeta));
  }
  async function runAssistantCommand(command){
    if (command === "generate") return run("/api/generate", "Assistant generating...");
    if (command === "polish") return run("/api/polish", "Assistant polishing...");
    if (command === "fix") return run("/api/fix-diagnostics", "Assistant fixing diagnostics...");
    if (command === "ideal") return run("/api/ideal-pass", "Assistant finding the strongest pass...");
    if (command === "save") return saveProject();
    if (command === "load") return loadProject();
  }
  async function sendAssistant(prefill){
    const input = $("assistantInput");
    const content = String(prefill || input.value || "").trim();
    if (!content) return;
    assistantHistory.push({ role: "user", content: content });
    renderAssistantLog();
    input.value = "";
    setStatus("Assistant thinking...", false);
    try {
      const data = await post("/api/assistant/chat", {
        form: collectForm(),
        text: currentText(),
        history: assistantHistory.map((item)=>({ role: item.role, content: item.content }))
      });
      assistantHistory.push({ role: "assistant", content: data.reply || "", command: data.command || null });
      renderAssistantLog();
      syncAssistantUsage(data);
      speakAssistant(data.reply || "");
      if (data.command) {
        setStatus("Assistant triggered " + data.command + ".", false);
        await runAssistantCommand(data.command);
      } else {
        setStatus("Assistant ready.", false);
      }
    } catch (error) {
      setStatus(String(error && error.message ? error.message : error), true);
    }
  }
  function blobToDataUrl(blob){
    return new Promise((resolve, reject)=>{
      const reader = new FileReader();
      reader.onload = ()=>resolve(String(reader.result || ""));
      reader.onerror = ()=>reject(reader.error || new Error("FileReader failed"));
      reader.readAsDataURL(blob);
    });
  }
  async function stopMicAndSend(){
    const blob = new Blob(mediaChunks, { type: (mediaRecorder && mediaRecorder.mimeType) || "audio/webm" });
    mediaChunks = [];
    if (mediaStream) mediaStream.getTracks().forEach((track)=>track.stop());
    mediaStream = null;
    $("assistantMic").classList.remove("recording");
    $("assistantMicState").textContent = "Transcribing...";
    try {
      const audioBase64 = await blobToDataUrl(blob);
      const data = await post("/api/assistant/transcribe", {
        audioBase64: audioBase64,
        mimeType: blob.type || "audio/webm"
      });
      $("assistantMicState").textContent = "Transcribed";
      $("assistantInput").value = data.text || "";
      if ((data.text || "").trim()) await sendAssistant(data.text);
    } catch (error) {
      $("assistantMicState").textContent = "Mic failed";
      setStatus(String(error && error.message ? error.message : error), true);
    }
  }
  async function toggleMic(){
    if (mediaRecorder && mediaRecorder.state === "recording") {
      mediaRecorder.stop();
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return setStatus("Browser audio capture is unavailable here.", true);
    }
    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaChunks = [];
      mediaRecorder = new MediaRecorder(mediaStream);
      mediaRecorder.addEventListener("dataavailable", (event)=>{
        if (event.data && event.data.size) mediaChunks.push(event.data);
      });
      mediaRecorder.addEventListener("stop", stopMicAndSend);
      mediaRecorder.start();
      $("assistantMic").classList.add("recording");
      $("assistantMicState").textContent = "Recording...";
      setStatus("Recording assistant input...", false);
    } catch (error) {
      setStatus(String(error && error.message ? error.message : error), true);
    }
  }

  document.querySelectorAll(".tabbar button").forEach((btn)=>{
    btn.addEventListener("click", ()=>{
      const activeTab = btn.getAttribute("data-tab");
      document.querySelectorAll(".tabbar button").forEach((item)=>item.classList.remove("active"));
      document.querySelectorAll(".pane").forEach((pane)=>pane.classList.remove("active"));
      btn.classList.add("active");
      $("pane-" + activeTab).classList.add("active");
    });
  });
  document.querySelectorAll(".copybar button").forEach((btn)=>{
    btn.addEventListener("click", ()=>copyNamed(btn.getAttribute("data-copy")));
  });
  ["rhymeDensity","internalDensity","wordplayDensity","imageryIntensity","narrativeComplexity","polishIntensity","gangsterMeter","idiomIntensity","homophoneIntensity"].forEach((id)=>{
    $(id).addEventListener("input", ()=>syncSlider(id));
  });

  $("generate").addEventListener("click", ()=>run("/api/generate", "Generating..."));
  $("fixDiagnostics").addEventListener("click", ()=>run("/api/fix-diagnostics", "Fixing diagnostics..."));
  $("polish").addEventListener("click", ()=>run("/api/polish", "Polishing..."));
  $("idealPass").addEventListener("click", ()=>run("/api/ideal-pass", "Finding closest-to-100 pass..."));
  $("saveProject").addEventListener("click", saveProject);
  $("loadProject").addEventListener("click", loadProject);
  $("refreshProjects").addEventListener("click", ()=>refreshProjects(false));
  $("lineKeepToggle").addEventListener("click", toggleKeepSelectedLine);
  $("lineDelete").addEventListener("click", deleteSelectedLine);
  $("lineApply").addEventListener("click", applyLineEdit);
  $("assistantSend").addEventListener("click", ()=>sendAssistant());
  $("assistantClear").addEventListener("click", ()=>{
    assistantHistory = assistantHistory.slice(0, 1);
    renderAssistantLog();
    $("assistantInput").value = "";
  });
  $("assistantMic").addEventListener("click", toggleMic);
  $("assistantInput").addEventListener("keydown", (event)=>{
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendAssistant();
    }
  });

  renderAssistantLog();
  refreshModels()
    .then(()=>applyForm(INITIAL))
    .then(()=>refreshProjects(true))
    .then(()=>renderLinePanel())
    .catch((error)=>setStatus(String(error && error.message ? error.message : error), true));
})();`;
}

export async function startBarzUi(options: BarzUiOptions = {}) {
  const host = options.host || "127.0.0.1";
  const port = typeof options.port === "number" ? options.port : 3218;
  const defaultModel = options.model || DEFAULT_MODEL;
  const initial = buildDefaultForm(defaultModel);
  const sessionUsage = EMPTY_USAGE();
  const sessionProjectUsage = new Map<string, TokenUsage>();
  const usageKey = (projectName: string) => compactWhitespace(projectName) || "__untitled__";
  const activeProjectUsage = (projectName: string) => {
    const name = compactWhitespace(projectName);
    if (name) return projectUsageForName(name);
    return cloneUsage(sessionProjectUsage.get(usageKey(projectName)));
  };
  const recordUsage = (projectName: string, usage: TokenUsage) => {
    const clean = cloneUsage(usage);
    if (!clean.totalTokens && !clean.costUsd) return activeProjectUsage(projectName);
    mergeUsage(sessionUsage, clean);
    const key = usageKey(projectName);
    const projectSessionUsage = sessionProjectUsage.get(key) || EMPTY_USAGE();
    mergeUsage(projectSessionUsage, clean);
    sessionProjectUsage.set(key, projectSessionUsage);
    if (compactWhitespace(projectName)) {
      return mergeUsageIntoProject(projectName, clean);
    }
    return cloneUsage(projectSessionUsage);
  };
  const workspaceResult = (
    text: string,
    session: WorkspaceSession,
    meta: { mode: WorkspaceResult["mode"]; usage: TokenUsage; warning?: string }
  ) => buildWorkspaceResultFromText(text, session, {
    ...meta,
    sessionUsage,
    projectUsage: activeProjectUsage(session.projectName)
  });
  const server = http.createServer(async (req, res) => {
    try {
      const method = req.method || "GET";
      const url = req.url || "/";
      if (method === "GET" && url === "/") return html(res, buildAppDocument(initial));
      if (method === "GET" && url === "/app.css") return textResponse(res, 200, buildAppStyles(), "text/css");
      if (method === "GET" && url === "/app.js") return textResponse(res, 200, buildAppScript(), "application/javascript");
      if (method === "GET" && url === "/manifest.webmanifest") return json(res, 200, buildManifest());
      if (method === "GET" && url === "/sw.js") return textResponse(res, 200, buildServiceWorker(), "application/javascript");
      if (method === "GET" && url === "/icon.svg") return textResponse(res, 200, buildIconSvg(), "image/svg+xml");
      if (method === "GET" && url === "/health") return json(res, 200, { ok: true, app: "barz-ui" });
      if (method === "GET" && url === "/api/models") return json(res, 200, { models: await loadModelCatalog(defaultModel), selected: defaultModel });
      if (method === "GET" && url === "/api/projects") return json(res, 200, { projects: listProjects() });

      if (method === "POST" && url === "/api/generate") {
        const body = await readJsonBody(req);
        const form = parseForm(body.form || body, defaultModel);
        const session = formToSession(form);
        const generated = await generateTarget(session);
        recordUsage(session.projectName, generated.usage);
        return json(res, 200, workspaceResult(generated.text, session, generated));
      }

      if (method === "POST" && url === "/api/preview") {
        const body = await readJsonBody(req);
        const form = parseForm(body.form || body, defaultModel);
        const session = formToSession(form);
        return json(res, 200, workspaceResult(String(body.text || ""), session, {
          mode: "loaded",
          usage: EMPTY_USAGE()
        }));
      }

      if (method === "POST" && url === "/api/fix-diagnostics") {
        const body = await readJsonBody(req);
        const form = parseForm(body.form || body, defaultModel);
        const session = formToSession(form);
        const sourceText = String(body.text || "").trim();
        let fallback = sourceText;
        const seedUsage = EMPTY_USAGE();
        if (!fallback) {
          const generated = await generateTarget(session);
          fallback = generated.text;
          mergeUsage(seedUsage, generated.usage);
        }
        const result = await runFixDiagnostics(session, fallback, session.model);
        mergeUsage(result.usage, seedUsage);
        recordUsage(session.projectName, result.usage);
        return json(res, 200, workspaceResult(result.text, session, {
          mode: result.mode,
          usage: result.usage,
          warning: result.warning
        }));
      }

      if (method === "POST" && url === "/api/polish") {
        const body = await readJsonBody(req);
        const form = parseForm(body.form || body, defaultModel);
        const session = formToSession(form);
        const sourceText = String(body.text || "").trim();
        let fallback = sourceText;
        const seedUsage = EMPTY_USAGE();
        if (!fallback) {
          const generated = await generateTarget(session);
          fallback = generated.text;
          mergeUsage(seedUsage, generated.usage);
        }
        const polished = await polishText(session, fallback, session.model);
        mergeUsage(polished.usage, seedUsage);
        recordUsage(session.projectName, polished.usage);
        return json(res, 200, workspaceResult(polished.text, session, {
          mode: "polished",
          usage: polished.usage
        }));
      }

      if (method === "POST" && url === "/api/ideal-pass") {
        const body = await readJsonBody(req);
        const form = parseForm(body.form || body, defaultModel);
        const session = formToSession(form);
        const sourceText = String(body.text || "").trim();
        let fallback = sourceText;
        const seedUsage = EMPTY_USAGE();
        if (!fallback) {
          const generated = await generateTarget(session);
          fallback = generated.text;
          mergeUsage(seedUsage, generated.usage);
        }
        const result = await runIdealPass(session, fallback, session.model);
        mergeUsage(result.usage, seedUsage);
        recordUsage(session.projectName, result.usage);
        return json(res, 200, workspaceResult(result.text, session, {
          mode: result.mode,
          usage: result.usage,
          warning: result.warning
        }));
      }

      if (method === "POST" && url === "/api/assistant/chat") {
        const body = await readJsonBody(req);
        const form = parseForm(body.form || body, defaultModel);
        const session = formToSession(form);
        const history = Array.isArray(body.history)
          ? body.history
              .map((item: any) => ({
                role: item?.role === "assistant" ? "assistant" : "user",
                content: String(item?.content || "")
              }))
              .filter((item: AssistantMessage) => item.content.trim())
          : [];
        const text = String(body.text || "");
        const reply = await runAssistantChat(session, text, history, session.model);
        recordUsage(session.projectName, reply.usage);
        return json(res, 200, {
          reply: reply.reply,
          command: reply.command,
          usage: cloneUsage(reply.usage),
          usageMeta: workspaceResult(text, session, { mode: "loaded", usage: EMPTY_USAGE() }).usageMeta
        });
      }

      if (method === "POST" && url === "/api/assistant/transcribe") {
        const body = await readJsonBody(req);
        const text = await transcribeAssistantAudio(String(body?.audioBase64 || ""), String(body?.mimeType || ""));
        return json(res, 200, { text });
      }

      if (method === "POST" && url === "/api/project/save") {
        const body = await readJsonBody(req);
        const form = parseForm(body.form || body, defaultModel);
        const name = compactWhitespace(form.projectName || body.name || "barz-ui");
        const untitledUsage = sessionProjectUsage.get("__untitled__");
        if (untitledUsage && name) {
          const currentNamedUsage = sessionProjectUsage.get(name) || EMPTY_USAGE();
          mergeUsage(currentNamedUsage, cloneUsage(untitledUsage));
          sessionProjectUsage.set(name, currentNamedUsage);
          mergeUsageIntoProject(name, cloneUsage(untitledUsage));
          sessionProjectUsage.delete("__untitled__");
        }
        const savedTo = persistProject(name, { ...form, projectName: name }, String(body.text || ""));
        return json(res, 200, { ok: true, name, savedTo, projects: listProjects() });
      }

      if (method === "POST" && url === "/api/project/load") {
        const body = await readJsonBody(req);
        const name = compactWhitespace(body?.name || "");
        if (!name) return json(res, 400, { error: "Project name is required" });
        const project = loadProject(name);
        if (!project) return json(res, 404, { error: "Project not found" });
        const target: WorkspaceTarget = body?.target === "hook" || body?.target === "punch" ? body.target : "song";
        const form = projectToForm(project, defaultModel, target);
        const session = formToSession(form);
        const text = target === "hook" ? project.lastHook : target === "punch" ? project.lastPunch : project.lastOutput;
        const result = text
          ? workspaceResult(text, session, {
              mode: "loaded",
              usage: EMPTY_USAGE()
            })
          : null;
        return json(res, 200, { form, result });
      }

      return json(res, 404, { error: "Not found" });
    } catch (err) {
      return json(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });

  const address = server.address() as AddressInfo | null;
  const actualHost = address?.address && address.address !== "::" ? address.address : host;
  const url = "http://" + actualHost + ":" + String(address?.port || port);
  console.log("Barz UI ready at " + url);
  if (options.open !== false) tryOpenBrowser(url);
  return { server, url };
}
