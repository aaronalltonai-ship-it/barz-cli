import { exec } from "child_process";
import http from "http";
import { AddressInfo } from "net";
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
import { generateHookGroq, generatePunchGroq, generateSongGroq, polishLineGroq } from "./groq-generators";
import { GroqModelInfo, groqListModels } from "./groq-models";
import { applyLanePreset, buildSongBlueprint, detectLaneCue, normalizeLane, SongBlueprint } from "./lanes";
import { ProjectState, createProject, listProjects, loadProject, saveProject } from "./project-store";
import { splitRhymeParts } from "./rhyme";
import { computeLaneScore, LaneScore } from "./score";
import { mergeUsage, TokenUsage } from "./token-meter";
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
};

type LineDiagnostic = { type: "bad" | "warn" | "ok"; label: string };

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
    punch: cloneJson(DEFAULT_PUNCH)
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
    punch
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
    blueprint: buildSongBlueprint(cfg, sections)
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
  const rows = report.lines.map((line) => "Line " + (line.index + 1) + ": " + line.labels.join(", ") + "\n" + line.text);
  return [
    "Bad: " + report.summary.bad,
    "Warn: " + report.summary.warn,
    "Total flagged lines: " + report.lines.length,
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

function renderAnnotatedHtml(lines: string[], views: LineView[]) {
  const rhymeMap = buildRhymeMap(lines);
  return views.map((view) => {
    if (view.role === "gap") return `<div class="line-gap"></div>`;
    const text = renderLineHtml(view.text, rhymeMap);
    const pills = view.flags.length
      ? `<div class="line-flags">${view.flags.map((flag) => `<span class="line-flag">${escapeHtml(flag)}</span>`).join("")}</div>`
      : "";
    const note = view.note ? `<div class="line-note">${escapeHtml(view.note)}</div>` : `<div class="line-note empty"></div>`;
    const roleClass = "role-" + view.role;
    const toneClass = "tone-" + view.tone;
    return `<div class="line-row ${roleClass} ${toneClass}"><div class="line-main">${pills}<div class="line-text">${text}</div></div>${note}</div>`;
  }).join("");
}

function buildWorkspaceResultFromText(
  text: string,
  session: WorkspaceSession,
  meta: { mode: WorkspaceResult["mode"]; usage: TokenUsage; warning?: string }
): WorkspaceResult {
  const lines = String(text || "").split(/\r?\n/);
  const duplicates = buildDuplicates(lines);
  const syllableInfo = buildSyllableInfo(lines, session.config);
  const lineViews: LineView[] = [];
  let bad = 0;
  let warn = 0;
  let ok = 0;
  const flagged: DiagnosticsReport["lines"] = [];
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
  const diagnostics: DiagnosticsReport = {
    summary: { bad, warn, ok, total: bad + warn + ok },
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
  return {
    text,
    renderedTextHtml: renderAnnotatedHtml(lines, lineViews),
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
    usage: meta.usage,
    warning: meta.warning,
    lineViews
  };
}

function countIssues(result: WorkspaceResult) {
  return result.diagnostics.summary.bad * 10 + result.diagnostics.summary.warn;
}

function isBetterResult(next: WorkspaceResult, current: WorkspaceResult) {
  const nextIssues = countIssues(next);
  const currentIssues = countIssues(current);
  if (nextIssues !== currentIssues) return nextIssues < currentIssues;
  if (next.score.score !== current.score.score) return next.score.score > current.score.score;
  return next.text.length >= current.text.length;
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
    punch: cloneJson(project.punch)
  };
}

function persistProject(name: string, form: WorkspaceForm, text: string) {
  const session = formToSession(form);
  const project = loadProject(name) || createProject(name);
  project.config = cloneJson(session.config);
  project.hook = cloneJson(session.hook);
  project.punch = cloneJson(session.punch);
  project.lastOutput = text;
  if (form.target === "song") project.songLines = text.split(/\r?\n/);
  if (form.target === "hook") project.lastHook = text;
  if (form.target === "punch") project.lastPunch = text;
  return saveProject(project, name);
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

async function repairLine(lines: string[], index: number, session: WorkspaceSession, model: string) {
  const original = lines[index];
  const otherLines = uniqueOtherLines(lines, index);
  const candidates: string[] = [original];
  if (session.aiFirst) {
    try {
      const ai = await polishLineGroq(original, session.config, session.target === "hook" ? 2 : 3, model);
      if (ai && ai.trim()) candidates.push(sanitizeGeneratedLine(ai, session.config));
    } catch {
      // keep local fallback
    }
  }
  candidates.push(buildLocalRepairLine(lines, index, session));
  return candidates
    .filter((line, idx, arr) => arr.findIndex((item) => normalizeLine(item) === normalizeLine(line)) === idx)
    .sort((a, b) => lineCandidateScore(b, session, otherLines) - lineCandidateScore(a, session, otherLines))[0] || original;
}

async function applyDiagnosticPass(session: WorkspaceSession, current: string, model: string) {
  const lines = current.split(/\r?\n/);
  const pre = buildWorkspaceResultFromText(current, session, { mode: "fixed", usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } });
  const targets = pre.diagnostics.lines.map((item) => item.index);
  for (const index of targets) {
    if (!lines[index] || /^(title:|setup:|punch:|\[)/i.test(lines[index].trim())) continue;
    lines[index] = await repairLine(lines, index, session, model);
  }
  const stitched = lines.join("\n");
  return session.target === "song" ? postProcessSong(stitched) : sanitizeGeneratedText(stitched, session.config);
}

async function polishText(session: WorkspaceSession, text: string, model: string) {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim() || /^(title:|setup:|punch:|\[)/i.test(line.trim())) continue;
    lines[i] = await repairLine(lines, i, session, model);
  }
  const stitched = lines.join("\n");
  return session.target === "song" ? postProcessSong(stitched) : sanitizeGeneratedText(stitched, session.config);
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
  let best = buildWorkspaceResultFromText(text, effectiveSession, {
    mode: "fixed",
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
  });
  let current = best.text;
  let lastNormalized = normalizeLine(current);
  const warnings: string[] = [];
  for (let pass = 0; pass < maxPasses; pass += 1) {
    if (!best.diagnostics.summary.bad && !best.diagnostics.summary.warn) break;
    const repaired = await applyDiagnosticPass(effectiveSession, current, model);
    const normalized = normalizeLine(repaired);
    if (!normalized || normalized === lastNormalized) break;
    lastNormalized = normalized;
    const next = buildWorkspaceResultFromText(repaired, effectiveSession, {
      mode: "fixed",
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
    });
    if (isBetterResult(next, best)) {
      best = next;
      current = next.text;
    }
    if (!best.diagnostics.summary.bad && !best.diagnostics.summary.warn) break;
    if (allowRegenerate && pass === 1) {
      const regenerated = await regenerateCandidate(effectiveSession, model);
      if (isBetterResult(regenerated, best)) {
        best = { ...regenerated, mode: "fixed" };
        current = best.text;
      }
    }
  }
  if (best.diagnostics.summary.bad || best.diagnostics.summary.warn) {
    warnings.push(
      "Diagnostics improved, but " +
      (best.diagnostics.summary.bad + best.diagnostics.summary.warn) +
      " issue(s) still remain after the safe pass limit."
    );
  }
  return { ...best, warning: warnings.join(" ").trim() || best.warning };
}

async function runIdealPass(session: WorkspaceSession, text: string, model: string) {
  const base = buildWorkspaceResultFromText(text, session, {
    mode: "ideal-pass",
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
  });
  const fastFixed = await runFixDiagnostics(session, text, model, { allowAi: false, maxPasses: 2, allowRegenerate: false });
  const regenerated = await regenerateCandidate(session, model);
  const best = [base, fastFixed, regenerated].sort((a, b) => {
    const aIssues = countIssues(a);
    const bIssues = countIssues(b);
    if (aIssues !== bIssues) return aIssues - bIssues;
    return b.score.score - a.score.score;
  })[0];
  return {
    ...best,
    mode: "ideal-pass" as const,
    warning: best.warning || "Fast pass chosen by fewest diagnostics issues, then highest lane score."
  };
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
:root{--bg:#070b10;--panel:#101722;--line:#223246;--text:#f2f6fb;--muted:#99a9bc;--accent:#52e3c2;--danger:#ff6b7a;--mono:"Cascadia Code","Consolas",monospace;--display:"Bahnschrift SemiCondensed","Segoe UI",sans-serif}
*{box-sizing:border-box}html,body{margin:0;height:100%;background:radial-gradient(circle at top,#122033 0,#070b10 52%);color:var(--text);font-family:var(--display)}body{overflow:hidden}
#app{height:100%}.shell{display:grid;grid-template-columns:420px minmax(0,1fr);height:100%}.sidebar{border-right:1px solid var(--line);background:rgba(12,18,27,.94);padding:18px;overflow:auto}.main{display:grid;grid-template-rows:auto auto minmax(0,1fr);padding:18px;gap:14px;overflow:hidden}
.brand h1{margin:0;font-size:34px;letter-spacing:.06em;text-transform:uppercase}.brand p{margin:8px 0 0;color:var(--muted);line-height:1.4}.status{padding:10px 12px;border:1px solid var(--line);background:rgba(255,255,255,.03);min-height:42px;color:var(--muted)}.status.warn{color:#ffd7bf;border-color:rgba(255,123,84,.45)}
.grid{display:grid;gap:12px}.grid.two{grid-template-columns:1fr 1fr}.field{display:grid;gap:6px}.field label{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#b6c6d8}input,select,textarea,button{font:inherit}input[type=text],select,textarea{width:100%;background:rgba(255,255,255,.03);color:var(--text);border:1px solid var(--line);padding:11px 12px;border-radius:10px}textarea{min-height:78px;resize:vertical}input[type=range]{width:100%}input[type=checkbox]{accent-color:var(--accent)}.toggle{display:flex;gap:8px;align-items:center;color:var(--muted);font-size:14px}
.sliders{display:grid;grid-template-columns:1fr 1fr;gap:10px}.slider label{display:flex;justify-content:space-between}.slider output{color:var(--accent);font-family:var(--mono)}
.actions{display:flex;flex-wrap:wrap;gap:10px}.actions button,.tabbar button,.copybar button{border:1px solid var(--line);background:rgba(255,255,255,.04);color:var(--text);padding:10px 14px;border-radius:999px;cursor:pointer}.actions .primary{background:linear-gradient(135deg,#23c6a9,#118ab2);border-color:transparent}.actions .danger{background:linear-gradient(135deg,#ff7b54,#f95738);border-color:transparent}
.summary{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:10px}.chip{border:1px solid var(--line);background:rgba(255,255,255,.03);padding:10px 12px;border-radius:12px}.chip .k{display:block;font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.08em}.chip .v{display:block;margin-top:5px;font-size:14px}
.workspace{display:grid;grid-template-rows:auto minmax(0,1fr);min-height:0}.tabbar{display:flex;gap:8px;flex-wrap:wrap}.tabbar button.active{background:rgba(82,227,194,.14);border-color:rgba(82,227,194,.45);color:#dffff7}.panes{display:grid;min-height:0}.pane{display:none;min-height:0;border:1px solid var(--line);background:rgba(15,22,33,.92);border-radius:18px;overflow:hidden}.pane.active{display:grid;grid-template-rows:auto minmax(0,1fr)}
.pane-head{display:flex;justify-content:space-between;align-items:center;padding:14px 16px;border-bottom:1px solid var(--line)}.pane-head h2{margin:0;font-size:18px;letter-spacing:.05em;text-transform:uppercase}.pane-body{padding:16px;overflow:auto}.copybar{display:flex;gap:8px;flex-wrap:wrap}
.legend{margin:0 0 14px;color:var(--muted);font-size:13px;line-height:1.4}.line-row{display:grid;grid-template-columns:minmax(0,1fr) 260px;gap:14px;padding:10px 12px;border-radius:14px;border:1px solid rgba(255,255,255,.04);margin-bottom:8px}.line-row.tone-anchor{background:rgba(82,227,194,.07);border-color:rgba(82,227,194,.2)}.line-row.tone-punch{background:rgba(255,123,84,.08);border-color:rgba(255,123,84,.2)}.line-row.tone-scene{background:rgba(80,140,255,.07);border-color:rgba(80,140,255,.18)}.line-row.tone-tighten{background:rgba(255,107,122,.08);border-color:rgba(255,107,122,.26)}.line-row.role-section,.line-row.role-title,.line-row.role-label{grid-template-columns:1fr}.line-row.role-section .line-text,.line-row.role-title .line-text,.line-row.role-label .line-text{font-weight:700;text-transform:uppercase;letter-spacing:.06em}
.line-main{display:grid;gap:8px;min-width:0}.line-text{font-family:var(--mono);white-space:pre-wrap;line-height:1.55;word-break:break-word}.line-note{font-size:13px;color:#d4deea;line-height:1.45}.line-note.empty{display:none}.line-flags{display:flex;flex-wrap:wrap;gap:6px}.line-flag{font-size:11px;padding:4px 8px;border-radius:999px;background:rgba(255,255,255,.08);color:#f7d7dd}.line-gap{height:10px}.rhyme-token{padding:0 1px;border-radius:4px;background:color-mix(in srgb,var(--rhyme) 18%, transparent);box-shadow:0 0 0 1px color-mix(in srgb,var(--rhyme) 55%, transparent);color:var(--rhyme)}
pre{margin:0;font-family:var(--mono);white-space:pre-wrap;line-height:1.5}.hidden{display:none!important}
@media (max-width:1200px){.shell{grid-template-columns:380px minmax(0,1fr)}.summary{grid-template-columns:repeat(3,minmax(0,1fr))}.line-row{grid-template-columns:1fr}}
@media (max-width:920px){body{overflow:auto}.shell{display:block;height:auto}.sidebar,.main{height:auto;overflow:visible}.summary{grid-template-columns:repeat(2,minmax(0,1fr))}.sliders,.grid.two{grid-template-columns:1fr}}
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
  app.innerHTML = [
    '<div class="shell">',
      '<aside class="sidebar">',
        '<div class="brand"><div><h1>Barz UI</h1><p>Full selector surface, annotated rhyme view, punch notes, and a diagnostics fixer that keeps pushing until the draft clears or hits a safe cap.</p></div></div>',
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
          '<div class="chip"><span class="k">Tokens</span><span class="v" id="chipTokens">0</span></div>',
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
            '<div id="pane-output" class="pane active"><div class="pane-head"><h2>Output</h2><div class="copybar"><button data-copy="outputHtml">Copy Output</button><button data-copy="all">Copy All</button></div></div><div class="pane-body"><p class="legend">Rhyme colors show recurring families. Side notes call out anchor lines, punches, scene detail, and any bars that still need tightening.</p><div id="outputHtml"></div></div></div>',
            '<div id="pane-diagnostics" class="pane"><div class="pane-head"><h2>Diagnostics</h2><div class="copybar"><button data-copy="diagnosticsText">Copy Diagnostics</button></div></div><div class="pane-body"><pre id="diagnosticsText"></pre></div></div>',
            '<div id="pane-blueprint" class="pane"><div class="pane-head"><h2>Blueprint</h2><div class="copybar"><button data-copy="blueprintText">Copy Blueprint</button></div></div><div class="pane-body"><pre id="blueprintText"></pre></div></div>',
            '<div id="pane-score" class="pane"><div class="pane-head"><h2>Score</h2><div class="copybar"><button data-copy="scoreText">Copy Score</button></div></div><div class="pane-body"><pre id="scoreText"></pre></div></div>',
            '<div id="pane-cli" class="pane"><div class="pane-head"><h2>CLI Mirror</h2><div class="copybar"><button data-copy="cliText">Copy CLI</button></div></div><div class="pane-body"><pre id="cliText"></pre></div></div>',
          '</div>',
        '</section>',
      '</main>',
    '</div>'
  ].join("");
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
  function applyForm(form){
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
  function renderResult(result){
    currentResult = result;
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
    $("chipTokens").textContent = String((result.usage && result.usage.totalTokens) || 0);
    setStatus(result.warning ? result.warning : "Ready.", !!result.warning);
  }
  function currentText(){
    return currentResult ? currentResult.text : "";
  }
  async function post(url, body){
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Request failed");
    return data;
  }
  async function run(endpoint, pending){
    setStatus(pending, false);
    try {
      const payload = collectForm();
      const body = { form: payload, text: currentText() };
      const result = await post(endpoint, body);
      if (result.form) applyForm(result.form);
      if (result.result) renderResult(result.result);
      else if (result.text || result.renderedTextHtml) renderResult(result);
      if (result.projects) await refreshProjects();
    } catch (error) {
      setStatus(String(error && error.message ? error.message : error), true);
    }
  }
  async function refreshModels(){
    const res = await fetch("/api/models");
    const data = await res.json();
    currentModels = data.models || [];
    const select = $("model");
    select.innerHTML = currentModels.map((item)=>'<option value="'+item.id+'">'+item.id+'</option>').join("");
    const desired = (INITIAL.model || data.selected || "").trim();
    if (desired) select.value = desired;
  }
  async function refreshProjects(){
    try {
      const res = await fetch("/api/projects");
      const data = await res.json();
      setStatus("Projects: " + ((data.projects || []).join(", ") || "none yet"), false);
    } catch {
      setStatus("Project list unavailable.", true);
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
  $("refreshProjects").addEventListener("click", refreshProjects);
  refreshModels().then(()=>applyForm(INITIAL)).then(refreshProjects);
})();`;
}

export async function startBarzUi(options: BarzUiOptions = {}) {
  const host = options.host || "127.0.0.1";
  const port = typeof options.port === "number" ? options.port : 3218;
  const defaultModel = options.model || DEFAULT_MODEL;
  const initial = buildDefaultForm(defaultModel);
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
        return json(res, 200, buildWorkspaceResultFromText(generated.text, session, generated));
      }

      if (method === "POST" && url === "/api/fix-diagnostics") {
        const body = await readJsonBody(req);
        const form = parseForm(body.form || body, defaultModel);
        const session = formToSession(form);
        const sourceText = String(body.text || "").trim();
        const fallback = sourceText ? sourceText : (await generateTarget(session)).text;
        return json(res, 200, await runFixDiagnostics(session, fallback, session.model));
      }

      if (method === "POST" && url === "/api/polish") {
        const body = await readJsonBody(req);
        const form = parseForm(body.form || body, defaultModel);
        const session = formToSession(form);
        const sourceText = String(body.text || "").trim();
        const fallback = sourceText ? sourceText : (await generateTarget(session)).text;
        const text = await polishText(session, fallback, session.model);
        return json(res, 200, buildWorkspaceResultFromText(text, session, {
          mode: "polished",
          usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
        }));
      }

      if (method === "POST" && url === "/api/ideal-pass") {
        const body = await readJsonBody(req);
        const form = parseForm(body.form || body, defaultModel);
        const session = formToSession(form);
        const sourceText = String(body.text || "").trim();
        const fallback = sourceText ? sourceText : (await generateTarget(session)).text;
        return json(res, 200, await runIdealPass(session, fallback, session.model));
      }

      if (method === "POST" && url === "/api/project/save") {
        const body = await readJsonBody(req);
        const form = parseForm(body.form || body, defaultModel);
        const name = compactWhitespace(form.projectName || body.name || "barz-ui");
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
          ? buildWorkspaceResultFromText(text, session, {
              mode: "loaded",
              usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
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
