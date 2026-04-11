import { Config, HookContext, PunchContext } from "./types";
import { groqChatWithUsage, GroqUsage, GroqRequestOptions } from "./groq";
import {
  buildStructure,
  buildSectionPrompt,
  sanitizeSectionText,
  generateSectionLocal,
  ensureLineCount,
  chooseBestSectionLinesWithContext,
  scoreSectionLinesWithContext,
  enforceVerseSyllableGroups,
  sanitizeGeneratedLinesArray,
  hashString,
  mulberry32,
  buildHookPrompt,
  buildPunchPrompt,
  sanitizeGeneratedText,
  styleAnchorText
} from "./engine";
import { computeRapbotsScore } from "./score";

function buildTitle(prompt: string): string {
  if (!prompt) return "Untitled Draft";
  return prompt.split(/\s+/).slice(0, 6).join(" ");
}

const GPT_OSS_MODELS = new Set(["openai/gpt-oss-20b", "openai/gpt-oss-120b"]);
const QWEN_MODELS = new Set(["qwen/qwen3-32b"]);
const MULTI_PASS_DEFAULT = 3;
const MULTI_PASS_MIN = 1;
const MULTI_PASS_MAX = 5;

function normalizeReasoningEffort(model: string, effort?: GroqRequestOptions["reasoningEffort"]) {
  if (!effort) return undefined;
  const key = String(model || "").toLowerCase();
  if (GPT_OSS_MODELS.has(key)) {
    if (effort === "low" || effort === "medium" || effort === "high") return effort;
    return undefined;
  }
  if (QWEN_MODELS.has(key)) {
    if (effort === "none" || effort === "default") return effort;
    return undefined;
  }
  return undefined;
}

function buildGroqOptions(ctx: Config, model: string, temperature: number): GroqRequestOptions {
  const reasoning = ctx.reasoning || {};
  const options: GroqRequestOptions = { temperature };
  if (reasoning.format) options.reasoningFormat = reasoning.format;
  if (typeof reasoning.include === "boolean") options.includeReasoning = reasoning.include;
  if (reasoning.effort) {
    const normalized = normalizeReasoningEffort(model, reasoning.effort);
    if (normalized) options.reasoningEffort = normalized;
  }
  return options;
}

function candidateCount(): number {
  const raw = process.env.BARZ_MULTI_PASS || process.env.ACLI_MULTI_PASS || "";
  const num = Number(raw);
  if (Number.isFinite(num)) {
    return Math.max(MULTI_PASS_MIN, Math.min(MULTI_PASS_MAX, Math.round(num)));
  }
  return MULTI_PASS_DEFAULT;
}

function extractMeaningfulLines(text: string): string[] {
  return String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !/^\[.*\]$/.test(line))
    .filter((line) => !/^(setup:|punch:)/i.test(line));
}

function scoreCandidateLines(lines: string[], ctx: Config): number {
  const base = scoreSectionLinesWithContext(lines, ctx);
  if (ctx.engine !== "rapbots") return base;
  const rap = computeRapbotsScore(lines);
  return base + rap.score / 4;
}

function pickBestTextCandidate(candidates: string[], ctx: Config): string {
  let best = "";
  let bestScore = -9999;
  for (const candidate of candidates) {
    const lines = extractMeaningfulLines(candidate);
    if (!lines.length) continue;
    const score = scoreCandidateLines(lines, ctx);
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return best;
}

function chooseBestSectionLinesEngine(
  candidates: string[][],
  fallbackLines: string[],
  ctx: Config
): string[] {
  if (!candidates.length) return fallbackLines;
  let best = candidates[0];
  let bestScore = scoreCandidateLines(best, ctx);
  candidates.slice(1).forEach((lines) => {
    const score = scoreCandidateLines(lines, ctx);
    if (score > bestScore) {
      bestScore = score;
      best = lines;
    }
  });
  return best;
}

export async function generateSongGroq(ctx: Config, model: string, trackUsage?: (usage: GroqUsage) => void): Promise<string> {
  const sections = buildStructure(ctx.structure);
  const seed = hashString(ctx.prompt + Date.now());
  const rng = mulberry32(seed);
  const passes = candidateCount();
  const output: string[] = [];
  output.push("Title: " + buildTitle(ctx.prompt));
  output.push("");
  for (const section of sections) {
    output.push("[" + section.name + "]");
    const prompt = buildSectionPrompt(section, ctx);
    const candidates: string[][] = [];
    for (let i = 0; i < passes; i += 1) {
      try {
        const temperature = 0.65 + rng() * 0.2;
        const result = await groqChatWithUsage(
          [{ role: "user", content: prompt }],
          model,
          buildGroqOptions(ctx, model, temperature)
        );
        if (trackUsage) trackUsage(result.usage);
        if (result.text) {
          candidates.push(sanitizeSectionText(result.text, section.lines));
        }
      } catch {
        // keep going
      }
    }
    const fallback = generateSectionLocal(section, ctx, rng);
    let picked = ctx.engine === "rapbots"
      ? chooseBestSectionLinesEngine(candidates, fallback, ctx)
      : chooseBestSectionLinesWithContext(candidates, fallback, ctx);
    picked = ensureLineCount(picked, section.lines, fallback);
    if (/^verse/i.test(section.name) && ctx.syllableTarget.enabled) {
      picked = enforceVerseSyllableGroups(picked, ctx, rng);
    }
    picked = sanitizeGeneratedLinesArray(picked, ctx);
    output.push(...picked);
    output.push("");
  }
  return output.join("\n").trim();
}

export async function generateHookGroq(
  hookCtx: HookContext,
  ctx: Config,
  model: string,
  trackUsage?: (usage: GroqUsage) => void
): Promise<string> {
  const prompt = buildHookPrompt(hookCtx, ctx);
  try {
    const seed = hashString((hookCtx.theme || "") + Date.now());
    const rng = mulberry32(seed);
    const passes = candidateCount();
    const candidates: string[] = [];
    for (let i = 0; i < passes; i += 1) {
      const result = await groqChatWithUsage(
        [{ role: "user", content: prompt }],
        model,
        buildGroqOptions(ctx, model, 0.6 + rng() * 0.2)
      );
      if (trackUsage) trackUsage(result.usage);
      if (result.text) candidates.push(result.text);
    }
    const best = pickBestTextCandidate(candidates, ctx);
    return best ? sanitizeGeneratedText(best, ctx) : "";
  } catch {
    return "";
  }
}

export async function generatePunchGroq(
  punchCtx: PunchContext,
  ctx: Config,
  model: string,
  trackUsage?: (usage: GroqUsage) => void
): Promise<string> {
  const prompt = buildPunchPrompt(punchCtx, ctx);
  try {
    const seed = hashString((punchCtx.topic || "") + Date.now());
    const rng = mulberry32(seed);
    const passes = candidateCount();
    const candidates: string[] = [];
    for (let i = 0; i < passes; i += 1) {
      const result = await groqChatWithUsage(
        [{ role: "user", content: prompt }],
        model,
        buildGroqOptions(ctx, model, 0.65 + rng() * 0.2)
      );
      if (trackUsage) trackUsage(result.usage);
      if (result.text) candidates.push(result.text);
    }
    const best = pickBestTextCandidate(candidates, ctx);
    return best ? sanitizeGeneratedText(best, ctx) : "";
  } catch {
    return "";
  }
}

export async function polishLineGroq(
  line: string,
  ctx: Config,
  rhymeCount: number,
  model: string,
  trackUsage?: (usage: GroqUsage) => void
): Promise<string> {
  const style = styleAnchorText(ctx);
  const styleClause = style ? "Style anchor: " + style + ". Match cadence and phrasing, do not copy lines. " : "";
  const prompt = "Rewrite this rap line to be grounded and human. Keep meaning and length. " +
    "Aim for about " + rhymeCount + " rhymes, but do not force rhymes if they hurt meaning. " +
    "Only use rhymes that feel natural and make sense in context. " +
    styleClause +
    (ctx.explicit ? "Explicit language allowed, replace slurs with [SLUR]. " : "Keep language clean. ") +
    "Return only the line.\nLine: " + line;
  const result = await groqChatWithUsage(
    [{ role: "user", content: prompt }],
    model,
    buildGroqOptions(ctx, model, 0.6)
  );
  if (trackUsage) trackUsage(result.usage);
  return sanitizeGeneratedText(result.text, ctx);
}
