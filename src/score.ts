import { SongBlueprint } from "./lanes";
import { splitRhymeParts } from "./rhyme";
import { Config, Lane } from "./types";
import {
  estimateLineSyllables,
  hasPlaceholderToken,
  isCorny,
  isAIClicheLine,
  isIncompleteBar,
  isGenericLine,
  isPromptEchoLine,
  isRhymeStackLine,
  lineHasGroundedDetail,
  normalizeLine
} from "./engine";

export type RapScore = {
  totalLines: number;
  rhymeDensity: number;
  nearRhymeDensity: number;
  flowQuality: number;
  creativity: number;
  duplicateRatio: number;
  rhymeStacks: number;
  corny: number;
  cliche: number;
  generic: number;
  score: number;
};

export type LaneScore = RapScore & {
  lane: Lane;
  internalRhymeDensity: number;
  specificity: number;
  memorability: number;
  cohesion: number;
  directAddress: number;
  punchiness: number;
  escalation: number;
  anchorRecall: number;
  brokenBars: number;
  safetyFlags: number;
};

function clamp(value: number, min = 0, max = 100) {
  return Math.max(min, Math.min(max, value));
}

function extractContentLines(lines: string[]): string[] {
  return lines
    .map((line) => String(line || "").trim())
    .filter(Boolean)
    .filter((line) => !/^\[.*\]$/.test(line))
    .filter((line) => !/^title:/i.test(line))
    .filter((line) => !/^(setup:|punch:)/i.test(line));
}

function lastWord(line: string): string {
  const cleaned = line.replace(/[^a-z0-9'\s-]/gi, " ").trim();
  if (!cleaned) return "";
  const parts = cleaned.split(/\s+/);
  return parts[parts.length - 1] || "";
}

function computeDuplicateRatio(lines: string[]): number {
  const normalized = lines.map((line) => normalizeLine(line)).filter(Boolean);
  if (!normalized.length) return 0;
  const unique = new Set(normalized);
  const duplicates = normalized.length - unique.size;
  return duplicates / normalized.length;
}

function computeFlowQuality(lines: string[]): number {
  if (!lines.length) return 0;
  let totalDiff = 0;
  let totalCount = 0;
  for (let i = 0; i < lines.length; i += 4) {
    const group = lines.slice(i, i + 4);
    if (!group.length) continue;
    const target = estimateLineSyllables(group[0] || "") || 0;
    group.forEach((line) => {
      const count = estimateLineSyllables(line || "");
      totalDiff += Math.abs(count - target);
      totalCount += 1;
    });
  }
  const avgDiff = totalCount ? totalDiff / totalCount : 0;
  return clamp(100 - avgDiff * 12);
}

function countContentWords(line: string): number {
  return normalizeLine(line).split(/\s+/).filter(Boolean).length;
}

function computeInternalRhymeDensity(lines: string[]): number {
  if (!lines.length) return 0;
  let hits = 0;
  lines.forEach((line) => {
    const words = normalizeLine(line).split(/\s+/).filter((word) => word.length >= 3);
    if (words.length < 4) return;
    const counts: Record<string, number> = {};
    words.forEach((word) => {
      const parts = splitRhymeParts(word);
      const key = parts?.nearKey || parts?.exactKey || "";
      if (!key) return;
      counts[key] = (counts[key] || 0) + 1;
    });
    const max = Object.values(counts).reduce((best, count) => Math.max(best, count), 0);
    if (max >= 2) hits += 1;
  });
  return clamp((hits / lines.length) * 100);
}

function computeSpecificity(lines: string[]): number {
  if (!lines.length) return 0;
  const grounded = lines.filter((line) => lineHasGroundedDetail(line)).length;
  const avgContentWords = lines.reduce((sum, line) => sum + countContentWords(line), 0) / lines.length;
  return clamp((grounded / lines.length) * 65 + Math.min(35, avgContentWords * 4));
}

function normalizePhrase(text: string): string {
  return normalizeLine(text).replace(/\s+/g, " ").trim();
}

function buildAnchorTokenSet(blueprint?: SongBlueprint): string[] {
  const bank = new Set<string>();
  const addWords = (text: string) => {
    normalizePhrase(text)
      .split(/\s+/)
      .filter((word) => word.length >= 3)
      .forEach((word) => bank.add(word));
  };
  if (blueprint?.hookAnchor) addWords(blueprint.hookAnchor);
  (blueprint?.phraseBank || []).forEach(addWords);
  return Array.from(bank);
}

function computeAnchorRecall(lines: string[], blueprint?: SongBlueprint): number {
  const anchorTokens = normalizePhrase(blueprint?.hookAnchor || "").split(/\s+/).filter((word) => word.length >= 3);
  if (!lines.length || !anchorTokens.length) return 0;
  let hits = 0;
  lines.forEach((line) => {
    const normalized = normalizePhrase(line);
    const matches = anchorTokens.filter((word) => normalized.includes(word)).length;
    if (matches >= Math.max(1, Math.ceil(anchorTokens.length / 2))) hits += 1;
  });
  return clamp((hits / lines.length) * 100);
}

function computeCohesion(lines: string[], blueprint?: SongBlueprint): number {
  const bank = buildAnchorTokenSet(blueprint);
  if (!lines.length || !bank.length) return 0;
  let hits = 0;
  lines.forEach((line) => {
    const normalized = normalizePhrase(line);
    if (bank.some((word) => normalized.includes(word))) hits += 1;
  });
  return clamp((hits / lines.length) * 100);
}

function computePhraseSpam(lines: string[]): number {
  if (!lines.length) return 0;
  const counts: Record<string, number> = {};
  const lineNgrams: string[][] = [];
  lines.forEach((line) => {
    const words = normalizePhrase(line).split(/\s+/).filter((word) => word.length >= 2);
    const seen = new Set<string>();
    for (let i = 0; i <= words.length - 3; i += 1) {
      const gram = words.slice(i, i + 3).join(" ");
      if (!gram || seen.has(gram)) continue;
      seen.add(gram);
      counts[gram] = (counts[gram] || 0) + 1;
    }
    lineNgrams.push(Array.from(seen));
  });
  const hits = lineNgrams.filter((grams) => grams.some((gram) => counts[gram] >= 3)).length;
  return clamp((hits / lines.length) * 100);
}

function computePromptEcho(lines: string[], cfg: Config, blueprint?: SongBlueprint): number {
  if (!lines.length) return 0;
  const prompts = [cfg.prompt, blueprint?.hookAnchor].filter(Boolean) as string[];
  if (!prompts.length) return 0;
  const hits = lines.filter((line) => prompts.some((prompt) => isPromptEchoLine(line, prompt))).length;
  return clamp((hits / lines.length) * 100);
}

function computeMemorability(lines: string[], blueprint?: SongBlueprint, sectionName?: string): number {
  if (!lines.length) return 0;
  const leads: Record<string, number> = {};
  lines.forEach((line) => {
    const words = normalizePhrase(line).split(/\s+/).filter(Boolean);
    const lead = words.slice(0, Math.min(4, words.length)).join(" ");
    if (!lead) return;
    leads[lead] = (leads[lead] || 0) + 1;
  });
  const hookSection = /^hook/i.test(sectionName || "");
  const bestLead = Object.values(leads).reduce((best, count) => Math.max(best, count), 0);
  const repeatRatio = bestLead / lines.length;
  const repeatScore = hookSection
    ? clamp(100 - Math.abs(repeatRatio - 0.35) * 220)
    : clamp((Object.keys(leads).length / lines.length) * 100);
  const anchorRecall = computeAnchorRecall(lines, blueprint);
  const freshness = clamp(100 - computeDuplicateRatio(lines) * 100 - computePhraseSpam(lines) * 0.4);
  return clamp(anchorRecall * 0.35 + repeatScore * 0.35 + freshness * 0.3);
}

function computeDirectAddress(lines: string[]): number {
  if (!lines.length) return 0;
  const hits = lines.filter((line) => /\b(you|your|yours|yourself)\b/i.test(line)).length;
  return clamp((hits / lines.length) * 100);
}

function computePunchiness(lines: string[]): number {
  if (!lines.length) return 0;
  const impact = /\b(cut|press|drop|break|stand|fold|check|watch|claim|prove|snap|shift|bury|finish|wash|outclass)\b/i;
  const hits = lines.filter((line) => impact.test(line) || countContentWords(line) <= 10).length;
  return clamp((hits / lines.length) * 100);
}

function computeEscalation(lines: string[]): number {
  if (!lines.length) return 0;
  const markers = /\b(still|again|every|each|next|another|now|then|more|further|deeper|harder)\b/i;
  const hits = lines.filter((line) => markers.test(line)).length;
  return clamp((hits / lines.length) * 100);
}

function computeSafetyFlags(lines: string[]): number {
  const disallowed = /\b(kill|murder|shoot|bullet|trigger|coffin|bodybag|lynch|hang|dead)\b/i;
  let flags = 0;
  lines.forEach((line) => {
    if (disallowed.test(line)) flags += 1;
    if (hasPlaceholderToken(line)) flags += 1;
  });
  return flags;
}

function computeBrokenBars(lines: string[]): number {
  let flags = 0;
  lines.forEach((line) => {
    if (isIncompleteBar(line)) flags += 1;
  });
  return flags;
}

export function computeRapbotsScore(lines: string[]): RapScore {
  const content = extractContentLines(lines);
  if (!content.length) {
    return {
      totalLines: 0,
      rhymeDensity: 0,
      nearRhymeDensity: 0,
      flowQuality: 0,
      creativity: 0,
      duplicateRatio: 0,
      rhymeStacks: 0,
      corny: 0,
      cliche: 0,
      generic: 0,
      score: 0
    };
  }

  const exactCounts: Record<string, number> = {};
  const nearCounts: Record<string, number> = {};
  const lastParts = content.map((line) => splitRhymeParts(lastWord(line)));
  lastParts.forEach((parts) => {
    if (!parts) return;
    if (parts.exactKey) exactCounts[parts.exactKey] = (exactCounts[parts.exactKey] || 0) + 1;
    if (parts.nearKey) nearCounts[parts.nearKey] = (nearCounts[parts.nearKey] || 0) + 1;
  });
  const exactMatches = lastParts.filter((parts) => parts && exactCounts[parts.exactKey] >= 2).length;
  const nearMatches = lastParts.filter((parts) => parts && nearCounts[parts.nearKey] >= 2).length;
  const rhymeDensity = clamp((exactMatches / content.length) * 100);
  const nearRhymeDensity = clamp((nearMatches / content.length) * 100);

  const corny = content.filter((line) => isCorny(line)).length;
  const cliche = content.filter((line) => isAIClicheLine(line)).length;
  const generic = content.filter((line) => isGenericLine(line)).length;
  const rhymeStacks = content.filter((line) => isRhymeStackLine(line)).length;
  const duplicateRatio = computeDuplicateRatio(content);
  const flowQuality = computeFlowQuality(content);

  const creativity = clamp(
    100 - (corny * 6 + cliche * 6 + generic * 4 + rhymeStacks * 6 + duplicateRatio * 120)
  );

  const score = clamp(
    0.4 * rhymeDensity +
    0.2 * nearRhymeDensity +
    0.2 * flowQuality +
    0.2 * creativity
  );

  return {
    totalLines: content.length,
    rhymeDensity: Number(rhymeDensity.toFixed(1)),
    nearRhymeDensity: Number(nearRhymeDensity.toFixed(1)),
    flowQuality: Number(flowQuality.toFixed(1)),
    creativity: Number(creativity.toFixed(1)),
    duplicateRatio: Number((duplicateRatio * 100).toFixed(1)),
    rhymeStacks,
    corny,
    cliche,
    generic,
    score: Number(score.toFixed(1))
  };
}

export function computeLaneScore(
  lines: string[],
  cfg: Config,
  blueprint?: SongBlueprint,
  sectionName?: string
): LaneScore {
  const content = extractContentLines(lines);
  const base = computeRapbotsScore(content);
  const lane = cfg.lane;
  const internalRhymeDensity = computeInternalRhymeDensity(content);
  const specificity = computeSpecificity(content);
  const memorability = computeMemorability(content, blueprint, sectionName);
  const cohesion = computeCohesion(content, blueprint);
  const directAddress = computeDirectAddress(content);
  const punchiness = computePunchiness(content);
  const escalation = computeEscalation(content);
  const anchorRecall = computeAnchorRecall(content, blueprint);
  const brokenBars = computeBrokenBars(content);
  const safetyFlags = computeSafetyFlags(content);
  const promptEcho = computePromptEcho(content, cfg, blueprint);
  const phraseSpam = computePhraseSpam(content);
  const duplicateScore = 100 - base.duplicateRatio;
  const hookSection = /^hook/i.test(sectionName || "");

  let score = 0;
  if (lane === "hit") {
    const hookWeight = hookSection ? 1.15 : 1;
    score =
      anchorRecall * 0.2 * hookWeight +
      memorability * 0.22 * hookWeight +
      cohesion * 0.18 +
      base.flowQuality * 0.14 +
      specificity * 0.1 +
      base.rhymeDensity * 0.08 +
      base.creativity * 0.08;
  } else if (lane === "battle") {
    score =
      punchiness * 0.24 +
      directAddress * 0.2 +
      internalRhymeDensity * 0.18 +
      base.rhymeDensity * 0.14 +
      escalation * 0.12 +
      base.flowQuality * 0.12;
  } else {
    score =
      specificity * 0.24 +
      internalRhymeDensity * 0.22 +
      base.creativity * 0.18 +
      base.flowQuality * 0.14 +
      cohesion * 0.12 +
      duplicateScore * 0.1;
  }

  if (lane !== "battle") {
    score -= base.corny * 3.2;
    score -= base.cliche * 3.2;
    score -= base.generic * 2.2;
  } else {
    score -= base.corny * 2.2;
    score -= base.cliche * 2.2;
    score -= base.generic * 2.6;
  }
  if (lane === "hit") {
    score -= promptEcho * (hookSection ? 0.16 : 0.24);
    score -= phraseSpam * (hookSection ? 0.12 : 0.18);
  } else if (lane === "battle") {
    score -= promptEcho * 0.18;
    score -= phraseSpam * 0.14;
  } else {
    score -= promptEcho * 0.24;
    score -= phraseSpam * 0.16;
  }
  if (lane === "battle") score -= safetyFlags * 42;
  else score -= safetyFlags * 18;
  if (lane === "hit") score -= brokenBars * 16;
  else if (lane === "battle") score -= brokenBars * 12;
  else score -= brokenBars * 14;

  return {
    ...base,
    lane,
    internalRhymeDensity: Number(internalRhymeDensity.toFixed(1)),
    specificity: Number(specificity.toFixed(1)),
    memorability: Number(memorability.toFixed(1)),
    cohesion: Number(cohesion.toFixed(1)),
    directAddress: Number(directAddress.toFixed(1)),
    punchiness: Number(punchiness.toFixed(1)),
    escalation: Number(escalation.toFixed(1)),
    anchorRecall: Number(anchorRecall.toFixed(1)),
    brokenBars,
    safetyFlags,
    score: Number(clamp(score).toFixed(1))
  };
}
