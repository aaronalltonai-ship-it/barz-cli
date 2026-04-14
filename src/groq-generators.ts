import { Config, HookContext, PunchContext } from "./types";
import { groqChatWithUsage, GroqUsage, GroqRequestOptions } from "./groq";
import { buildSongBlueprint, LANE_DEFAULT_MULTI_PASS, SongBlueprint } from "./lanes";
import {
  buildStructure,
  buildSectionPrompt,
  sanitizeSectionText,
  generateSectionLocal,
  ensureLineCount,
  chooseBestSectionLinesWithContext,
  scoreSectionLinesWithContext,
  enforceVerseSyllableGroups,
  enforceRapMapSyllables,
  hasPlaceholderToken,
  isIncompleteBar,
  sanitizeGeneratedLinesArray,
  sanitizeGeneratedLine,
  hashString,
  mulberry32,
  buildHookPrompt,
  buildPunchPrompt,
  sanitizeGeneratedText,
  styleAnchorText
} from "./engine";
import { computeLaneScore } from "./score";

function buildTitle(prompt: string): string {
  if (!prompt) return "Untitled Draft";
  return prompt.split(/\s+/).slice(0, 6).join(" ");
}

const GPT_OSS_MODELS = new Set(["openai/gpt-oss-20b", "openai/gpt-oss-120b"]);
const QWEN_MODELS = new Set(["qwen/qwen3-32b"]);
const MULTI_PASS_DEFAULT = 5;
const MULTI_PASS_MIN = 1;
const MULTI_PASS_MAX = 7;
type WriterTarget = "section" | "hook" | "punch" | "line";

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

function buildGroqOptions(
  ctx: Config,
  model: string,
  temperature: number,
  maxCompletionTokens?: number
): GroqRequestOptions {
  const reasoning = ctx.reasoning || {};
  const options: GroqRequestOptions = { temperature };
  if (typeof maxCompletionTokens === "number") options.maxCompletionTokens = maxCompletionTokens;
  if (reasoning.format) options.reasoningFormat = reasoning.format;
  if (typeof reasoning.include === "boolean") options.includeReasoning = reasoning.include;
  if (reasoning.effort) {
    const normalized = normalizeReasoningEffort(model, reasoning.effort);
    if (normalized) options.reasoningEffort = normalized;
  }
  return options;
}

function candidateCount(ctx: Config): number {
  const raw = process.env.BARZ_MULTI_PASS || process.env.ACLI_MULTI_PASS || "";
  const num = Number(raw);
  if (Number.isFinite(num)) {
    return Math.max(MULTI_PASS_MIN, Math.min(MULTI_PASS_MAX, Math.round(num)));
  }
  return LANE_DEFAULT_MULTI_PASS[ctx.lane] || MULTI_PASS_DEFAULT;
}

function sectionTokenBudget(lineCount: number): number {
  return Math.max(180, Math.min(640, lineCount * 30 + 90));
}

function hookTokenBudget(lineCount: number): number {
  return Math.max(140, Math.min(320, lineCount * 26 + 60));
}

function punchTokenBudget(punchCtx: PunchContext): number {
  const setupLines = punchCtx.setup === "short" ? 1 : punchCtx.setup === "long" ? 3 : 2;
  const totalBars = punchCtx.count * (setupLines + 1);
  return Math.max(180, Math.min(520, totalBars * 28 + 90));
}

function explicitRule(ctx: Config): string {
  return ctx.explicit
    ? "Profanity is allowed if it sharpens the bar, but never use slurs and never output placeholder tags."
    : "Keep the language clean and radio-safe.";
}

function laneQualityRule(ctx: Config): string {
  if (ctx.lane === "hit") {
    return "Prioritize a sticky anchor, simple phrasing, quotable openers and closers, and controlled repetition.";
  }
  if (ctx.lane === "battle") {
    return "Prioritize direct address, angle stacking, sharp setups and payoffs, crowd-response energy, and aggressive wit without threats.";
  }
  return "Prioritize concrete detail, internal rhyme, scene-building, originality, and rough texture over slogans.";
}

function laneTargetExample(target: WriterTarget, lane: Config["lane"]): string {
  if (target === "hook" && lane === "hit") {
    return [
      "Clocked in when the pressure hit, I never lose the frame",
      "Whole room lean when I say it, every word in place",
      "Cold nerve, clean hands, I make the timing bend",
      "Pressure and precision, that's how winners live"
    ].join("\n");
  }
  if (target === "section" && lane === "underground") {
    return [
      "Bus pass bent in my wallet, stairwell stink on the coat",
      "Receipt paper in my fist, every missed meal leave a note",
      "I learned to keep my jaw locked when the rent came close",
      "Clarity ain't a halo, it's a blade when the pressure choke"
    ].join("\n");
  }
  if (target === "punch" && lane === "battle") {
    return [
      "Setup:",
      "You sell confidence loud, but the seams show every round",
      "One good slogan can't hide how your angles break down",
      "Punch:",
      "The lights get bright and all that borrowed bravado burns out"
    ].join("\n");
  }
  return "";
}

function targetFormatRule(target: WriterTarget, sectionName?: string, lineCount?: number, punchCtx?: PunchContext): string {
  if (target === "hook") {
    return "Return exactly " + (lineCount || 4) + " hook bars, one per line, with no labels or commentary.";
  }
  if (target === "punch") {
    const setupLines = punchCtx?.setup === "short" ? 1 : punchCtx?.setup === "long" ? 3 : 2;
    return "Return exactly " + (punchCtx?.count || 1) + " setup/punch pairs using the labels 'Setup:' and 'Punch:'. Each setup is " +
      setupLines + " bars and each punch is 1 bar.";
  }
  if (target === "line") {
    return "Return exactly one rewritten rap line and nothing else.";
  }
  return "Return exactly " + (lineCount || 4) + " finished bars for [" + (sectionName || "Section") + "], one per line, with no labels or commentary.";
}

function buildWriterSystemPrompt(
  target: WriterTarget,
  ctx: Config,
  options: { sectionName?: string; lineCount?: number; punchCtx?: PunchContext } = {}
): string {
  const lines = [
    "You are Barz, an elite original rap writer.",
    "Write performance-ready bars, not notes, placeholders, or explanations.",
    "Every line must feel finished and natural. Never end on dangling words like 'the', 'my', 'with', or 'because'.",
    "Translate abstract theme words into scenes, actions, details, and pressure points.",
    "Avoid generic filler, motivational slogans, and prompt echo.",
    "Avoid stock filler like 'all eyes on us', 'shine bright', 'crowd goes wild', 'clean rebuttal', 'sharp angle', or 'king of the game'.",
    "Never quote or closely paraphrase existing lyrics or imitate a named artist.",
    "Never output placeholder tags or bracketed substitutes like [SLUR], [CENSORED], or [HOOK].",
    explicitRule(ctx),
    laneQualityRule(ctx),
    targetFormatRule(target, options.sectionName, options.lineCount, options.punchCtx)
  ];
  const example = laneTargetExample(target, ctx.lane);
  if (example) lines.push("Quality example:\n" + example);
  if (target === "hook") {
    lines.push("Keep the anchor memorable without spamming it. One or two anchor uses is enough.");
    lines.push("Keep each hook bar concise, ideally 6 to 10 words, and land one clear idea per line.");
  }
  if (target === "punch") {
    lines.push("Each setup should build a specific angle. Each punch should land a fresh payoff, not a generic brag.");
    lines.push("Keep setup bars tight and make the punch the shortest, cleanest line in the pair.");
  }
  return lines.join(" ");
}

function buildRepairPrompt(
  draft: string,
  brief: string,
  target: WriterTarget,
  options: { sectionName?: string; lineCount?: number; punchCtx?: PunchContext } = {}
): string {
  const instructions = [
    "Rewrite the draft into stronger final bars.",
    "Fix fragments, placeholder tags, prompt echo, generic filler, duplicate openings, weak slogans, and stock phrases.",
    "Make every line complete and performance-ready.",
    targetFormatRule(target, options.sectionName, options.lineCount, options.punchCtx)
  ];
  if (target === "hook") {
    instructions.push("Keep the strongest anchor if it helps, but do not let repetition dominate the hook.");
    instructions.push("Replace arena-pop slogans with concrete flex, cleaner cadence, and tighter repetition.");
    instructions.push("Shorten bloated lines until each bar lands one clean idea.");
  }
  if (target === "punch") {
    instructions.push("Sharpen the angle and make each punch payoff feel specific.");
    instructions.push("Avoid stock battle filler like 'all talk', 'king of the game', or 'one-hit wonder'.");
    instructions.push("Cut rambling setup lines down and make each punch the cleanest, shortest bar in the pair.");
  }
  return instructions.join(" ") + "\n\nOriginal brief:\n" + brief + "\n\nDraft:\n" + draft;
}

async function repairTextCandidate(
  draft: string,
  brief: string,
  ctx: Config,
  model: string,
  target: WriterTarget,
  trackUsage?: (usage: GroqUsage) => void,
  options: { sectionName?: string; lineCount?: number; punchCtx?: PunchContext } = {}
): Promise<string> {
  if (!String(draft || "").trim()) return "";
  try {
    const result = await groqChatWithUsage(
      [
        { role: "system", content: buildWriterSystemPrompt(target, ctx, options) },
        { role: "user", content: buildRepairPrompt(draft, brief, target, options) }
      ],
      model,
      buildGroqOptions(
        ctx,
        model,
        0.24,
        target === "punch"
          ? punchTokenBudget(options.punchCtx || { topic: "", keywords: "", setup: "medium", count: 1, angle: "", tone: "" })
          : target === "hook"
            ? hookTokenBudget(options.lineCount || 4)
            : target === "line"
              ? 96
              : sectionTokenBudget(options.lineCount || 4)
      )
    );
    if (trackUsage) trackUsage(result.usage);
    return result.text || "";
  } catch {
    return "";
  }
}

function extractMeaningfulLines(text: string): string[] {
  return String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !/^\[.*\]$/.test(line))
    .filter((line) => !/^(setup:|punch:)/i.test(line));
}

function scoreCandidateLines(lines: string[], ctx: Config, blueprint?: SongBlueprint, sectionName?: string): number {
  const lane = computeLaneScore(lines, ctx, blueprint, sectionName);
  const base = scoreSectionLinesWithContext(lines, ctx);
  return lane.score + base / 4;
}

function healBrokenLinesWithFallback(lines: string[], fallbackLines: string[], ctx: Config): string[] {
  return lines.map((line, index) => {
    const cleaned = sanitizeGeneratedLine(line, ctx);
    if (!isIncompleteBar(cleaned) && !hasPlaceholderToken(cleaned)) return cleaned;
    const fallback = sanitizeGeneratedLine(fallbackLines[index] || "", ctx);
    if (fallback && !isIncompleteBar(fallback) && !hasPlaceholderToken(fallback)) return fallback;
    return cleaned;
  });
}

function pickBestTextCandidate(candidates: string[], ctx: Config, blueprint?: SongBlueprint, sectionName?: string): string {
  let best = "";
  let bestScore = -9999;
  for (const candidate of candidates) {
    const lines = extractMeaningfulLines(candidate);
    if (!lines.length) continue;
    const score = scoreCandidateLines(lines, ctx, blueprint, sectionName);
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
  ctx: Config,
  blueprint?: SongBlueprint,
  sectionName?: string
): string[] {
  if (!candidates.length) return fallbackLines;
  let best = candidates[0];
  let bestScore = scoreCandidateLines(best, ctx, blueprint, sectionName);
  candidates.slice(1).forEach((lines) => {
    const score = scoreCandidateLines(lines, ctx, blueprint, sectionName);
    if (score > bestScore) {
      bestScore = score;
      best = lines;
    }
  });
  return best;
}

export async function generateSongGroq(ctx: Config, model: string, trackUsage?: (usage: GroqUsage) => void): Promise<string> {
  const sections = buildStructure(ctx.structure);
  const blueprint = buildSongBlueprint(ctx, sections);
  const seed = hashString(ctx.prompt + Date.now());
  const rng = mulberry32(seed);
  const passes = candidateCount(ctx);
  const output: string[] = [];
  output.push("Title: " + (blueprint.titleConcept || buildTitle(ctx.prompt)));
  output.push("");
  for (const section of sections) {
    output.push("[" + section.name + "]");
    const prompt = buildSectionPrompt(section, ctx, blueprint);
    const candidates: string[][] = [];
    for (let i = 0; i < passes; i += 1) {
      try {
        const temperature = 0.48 + rng() * 0.12;
        const result = await groqChatWithUsage(
          [
            { role: "system", content: buildWriterSystemPrompt("section", ctx, { sectionName: section.name, lineCount: section.lines }) },
            { role: "user", content: prompt }
          ],
          model,
          buildGroqOptions(ctx, model, temperature, sectionTokenBudget(section.lines))
        );
        if (trackUsage) trackUsage(result.usage);
        if (result.text) {
          candidates.push(sanitizeSectionText(result.text, section.lines));
        }
      } catch {
        // keep going
      }
    }
    const fallback = generateSectionLocal(section, ctx, rng, blueprint);
    let candidateLineSets = candidates.length ? candidates.slice() : [fallback];
    const rawBest = ctx.engine === "rapbots"
      ? chooseBestSectionLinesEngine(candidateLineSets, fallback, ctx, blueprint, section.name)
      : chooseBestSectionLinesWithContext(candidateLineSets, fallback, ctx);
    const repairedText = await repairTextCandidate(
      rawBest.join("\n"),
      prompt,
      ctx,
      model,
      "section",
      trackUsage,
      { sectionName: section.name, lineCount: section.lines }
    );
    if (repairedText) {
      candidateLineSets = candidateLineSets.concat([sanitizeSectionText(repairedText, section.lines)]);
    }
    const processedCandidates = candidateLineSets.map((candidate) => {
      let processed = ensureLineCount(candidate, section.lines, fallback);
      if (/^verse/i.test(section.name)) {
        if (ctx.rapMap) {
          processed = enforceRapMapSyllables(processed, ctx, rng);
        } else if (ctx.syllableTarget.enabled) {
          processed = enforceVerseSyllableGroups(processed, ctx, rng);
        }
      }
      processed = sanitizeGeneratedLinesArray(processed, ctx);
      return healBrokenLinesWithFallback(processed, fallback, ctx);
    });
    const picked = ctx.engine === "rapbots"
      ? chooseBestSectionLinesEngine(processedCandidates, fallback, ctx, blueprint, section.name)
      : chooseBestSectionLinesWithContext(processedCandidates, fallback, ctx);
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
  const hookCfg: Config = { ...ctx, prompt: hookCtx.theme || ctx.prompt };
  const blueprint = buildSongBlueprint(hookCfg, [{ name: "Hook", lines: hookCtx.bars }]);
  const prompt = buildHookPrompt(hookCtx, hookCfg, blueprint);
  try {
    const seed = hashString((hookCtx.theme || "") + Date.now());
    const rng = mulberry32(seed);
    const passes = candidateCount(hookCfg);
    const candidates: string[] = [];
    for (let i = 0; i < passes; i += 1) {
      const result = await groqChatWithUsage(
        [
          { role: "system", content: buildWriterSystemPrompt("hook", hookCfg, { lineCount: hookCtx.bars }) },
          { role: "user", content: prompt }
        ],
        model,
        buildGroqOptions(hookCfg, model, 0.45 + rng() * 0.12, hookTokenBudget(hookCtx.bars))
      );
      if (trackUsage) trackUsage(result.usage);
      if (result.text) candidates.push(result.text);
    }
    const best = pickBestTextCandidate(candidates, hookCfg, blueprint, "Hook");
    if (!best) return "";
    const repaired = await repairTextCandidate(
      best,
      prompt,
      hookCfg,
      model,
      "hook",
      trackUsage,
      { lineCount: hookCtx.bars }
    );
    const finalText = pickBestTextCandidate([best, repaired].filter(Boolean), hookCfg, blueprint, "Hook");
    return finalText ? sanitizeGeneratedText(finalText, hookCfg) : "";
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
  const punchCfg: Config = { ...ctx, prompt: punchCtx.topic || ctx.prompt };
  const blueprint = buildSongBlueprint(punchCfg, [{ name: "Verse 1", lines: punchCtx.count + 1 }]);
  const prompt = buildPunchPrompt(punchCtx, punchCfg, blueprint);
  try {
    const seed = hashString((punchCtx.topic || "") + Date.now());
    const rng = mulberry32(seed);
    const passes = candidateCount(punchCfg);
    const candidates: string[] = [];
    for (let i = 0; i < passes; i += 1) {
      const result = await groqChatWithUsage(
        [
          { role: "system", content: buildWriterSystemPrompt("punch", punchCfg, { punchCtx }) },
          { role: "user", content: prompt }
        ],
        model,
        buildGroqOptions(punchCfg, model, 0.5 + rng() * 0.12, punchTokenBudget(punchCtx))
      );
      if (trackUsage) trackUsage(result.usage);
      if (result.text) candidates.push(result.text);
    }
    const best = pickBestTextCandidate(candidates, punchCfg, blueprint, "Punch");
    if (!best) return "";
    const repaired = await repairTextCandidate(
      best,
      prompt,
      punchCfg,
      model,
      "punch",
      trackUsage,
      { punchCtx }
    );
    const finalText = pickBestTextCandidate([best, repaired].filter(Boolean), punchCfg, blueprint, "Punch");
    return finalText ? sanitizeGeneratedText(finalText, punchCfg) : "";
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
    explicitRule(ctx) + " " +
    "Return only the line.\nLine: " + line;
  const result = await groqChatWithUsage(
    [
      { role: "system", content: buildWriterSystemPrompt("line", ctx) },
      { role: "user", content: prompt }
    ],
    model,
    buildGroqOptions(ctx, model, 0.6, 96)
  );
  if (trackUsage) trackUsage(result.usage);
  return sanitizeGeneratedText(result.text, ctx);
}
