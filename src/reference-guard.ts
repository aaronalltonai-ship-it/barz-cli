import fs from "fs";
import path from "path";
import os from "os";
import crypto from "crypto";

type ReferenceHashes = {
  version: number;
  updatedAt: string;
  lineHashes: string[];
  ngramHashes: string[];
};

type ReferenceGuard = {
  lineHashes: Set<string>;
  ngramHashes: Set<string>;
  path: string;
};

let guardCache: ReferenceGuard | null = null;

function normalizeLine(text: string): string {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function hashSha1(input: string): string {
  return crypto.createHash("sha1").update(input).digest("hex");
}

function getDefaultPath(): string {
  const override = process.env.BARZ_REFERENCE_HASHES || process.env.ACLI_REFERENCE_HASHES;
  if (override) return path.resolve(override);
  return path.join(os.homedir(), ".barz", "reference_hashes.json");
}

function ensureDir(filePath: string) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function loadFromDisk(filePath: string): ReferenceGuard {
  if (!fs.existsSync(filePath)) {
    return { lineHashes: new Set(), ngramHashes: new Set(), path: filePath };
  }
  const raw = fs.readFileSync(filePath, "utf8");
  const parsed = JSON.parse(raw) as ReferenceHashes;
  return {
    lineHashes: new Set(parsed.lineHashes || []),
    ngramHashes: new Set(parsed.ngramHashes || []),
    path: filePath
  };
}

export function loadReferenceGuard(): ReferenceGuard {
  if (guardCache) return guardCache;
  const filePath = getDefaultPath();
  guardCache = loadFromDisk(filePath);
  return guardCache;
}

export function saveReferenceGuard(guard: ReferenceGuard) {
  const payload: ReferenceHashes = {
    version: 1,
    updatedAt: new Date().toISOString(),
    lineHashes: Array.from(guard.lineHashes),
    ngramHashes: Array.from(guard.ngramHashes)
  };
  ensureDir(guard.path);
  fs.writeFileSync(guard.path, JSON.stringify(payload, null, 2), "utf8");
}

function extractNgrams(words: string[], size = 3): string[] {
  if (words.length < size) return [];
  const out: string[] = [];
  for (let i = 0; i <= words.length - size; i += 1) {
    out.push(words.slice(i, i + size).join(" "));
  }
  return out;
}

function lineHashesForText(line: string): { lineHash: string; ngramHashes: string[] } {
  const normalized = normalizeLine(line);
  const lineHash = hashSha1(normalized);
  const words = normalized.split(/\s+/).filter(Boolean);
  const ngrams = extractNgrams(words, 3);
  return { lineHash, ngramHashes: ngrams.map((ng) => hashSha1(ng)) };
}

export function addReferenceLines(lines: string[]): { addedLines: number; addedNgrams: number } {
  const guard = loadReferenceGuard();
  const beforeLines = guard.lineHashes.size;
  const beforeNgrams = guard.ngramHashes.size;
  lines.forEach((line) => {
    const normalized = normalizeLine(line);
    if (!normalized) return;
    const hashes = lineHashesForText(normalized);
    guard.lineHashes.add(hashes.lineHash);
    hashes.ngramHashes.forEach((ng) => guard.ngramHashes.add(ng));
  });
  saveReferenceGuard(guard);
  return {
    addedLines: guard.lineHashes.size - beforeLines,
    addedNgrams: guard.ngramHashes.size - beforeNgrams
  };
}

export function clearReferenceGuard() {
  const guard = loadReferenceGuard();
  guard.lineHashes.clear();
  guard.ngramHashes.clear();
  saveReferenceGuard(guard);
}

export function referenceStats() {
  const guard = loadReferenceGuard();
  return {
    path: guard.path,
    lineCount: guard.lineHashes.size,
    ngramCount: guard.ngramHashes.size
  };
}

export function testLineSimilarity(line: string, threshold = 0.7): { exact: boolean; ratio: number } {
  const guard = loadReferenceGuard();
  if (!line || (!guard.lineHashes.size && !guard.ngramHashes.size)) {
    return { exact: false, ratio: 0 };
  }
  const normalized = normalizeLine(line);
  if (!normalized) return { exact: false, ratio: 0 };
  const { lineHash, ngramHashes } = lineHashesForText(normalized);
  if (guard.lineHashes.has(lineHash)) return { exact: true, ratio: 1 };
  if (!ngramHashes.length) return { exact: false, ratio: 0 };
  let overlap = 0;
  ngramHashes.forEach((hash) => {
    if (guard.ngramHashes.has(hash)) overlap += 1;
  });
  const ratio = overlap / ngramHashes.length;
  if (ratio >= threshold) return { exact: false, ratio };
  return { exact: false, ratio };
}

export function isLineTooSimilar(line: string, threshold = 0.7): boolean {
  const result = testLineSimilarity(line, threshold);
  if (result.exact) return true;
  if (result.ratio >= threshold) return true;
  return false;
}
