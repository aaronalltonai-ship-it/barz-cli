import { splitRhymeParts } from "./rhyme";
import { estimateLineSyllables, isCorny, isAIClicheLine, isGenericLine, normalizeLine } from "./engine";

export type RapScore = {
  totalLines: number;
  rhymeDensity: number;
  nearRhymeDensity: number;
  flowQuality: number;
  creativity: number;
  duplicateRatio: number;
  corny: number;
  cliche: number;
  generic: number;
  score: number;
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
  const duplicateRatio = computeDuplicateRatio(content);
  const flowQuality = computeFlowQuality(content);

  const creativity = clamp(
    100 - (corny * 6 + cliche * 6 + generic * 4 + duplicateRatio * 120)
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
    corny,
    cliche,
    generic,
    score: Number(score.toFixed(1))
  };
}
