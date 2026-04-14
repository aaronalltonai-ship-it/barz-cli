import { Config, HookContext, PunchContext } from "./types";
import { isLineTooSimilar } from "./reference-guard";
import { splitRhymeParts } from "./rhyme";
import { SongBlueprint, buildLaneHookGuidance, buildLanePunchGuidance, laneStyleBrief } from "./lanes";

export type Section = { name: string; lines: number };

export const GENRE_TOKENS: Record<string, string[]> = {
  general: ["front steps", "corner hush", "day shift", "steady pace"],
  "boom-bap": ["crate dust", "snare snap", "head-nod", "looped drums"],
  trap: ["808 low", "hi-hat skitter", "low end", "ice drip"],
  drill: ["cold air", "grit talk", "block hush", "steel calm"],
  lofi: ["tape hiss", "warm blur", "soft keys", "kitchen hum"],
  melodic: ["echoed hum", "glide tone", "sung phrase", "refrain"],
  rnb: ["silk run", "slow jam", "soul hum", "velvet tone"],
  pop: ["bright hook", "clean lift", "open chorus", "radio shine"],
  rock: ["guitar bite", "drum crash", "live wire", "amp heat"],
  edm: ["sidechain swell", "club thump", "build drop", "strobe lift"],
  jazz: ["blue note", "swing line", "brass hush", "late set"],
  afrobeat: ["polyrhythm roll", "warm groove", "sunlit bounce", "drum weave"],
  reggae: ["one-drop sway", "dub echo", "island breeze", "skank chop"],
  latin: ["clave snap", "salsa turn", "percussion flare", "moonlit patio"],
  soul: ["church hum", "grit heart", "vocal grit", "slow burn"]
};

export const ENERGY_TOKENS: Record<string, string[]> = {
  focused: ["tight", "steady", "locked in"],
  intense: ["pressure up", "all gas", "heat rising"],
  smooth: ["easy glide", "soft sway", "slow roll"],
  uplift: ["lifted", "head high", "breathe out"]
};

export const GANGSTER_TOKENS: Record<string, string[]> = {
  low: ["quiet hustle", "steady code", "low-key grind"],
  mid: ["corner code", "block talk", "street math"],
  high: ["cold curb lessons", "block oath", "front line pressure"]
};

export const LINE_RHYME_BOOST = [
  "cold gold", "bright night", "fast past", "clean dream", "stone tone", "clear air"
];

const SUNO_SFX = [
  "vinyl crackle", "sub-bass swell", "tape hiss", "camera shutter",
  "crowd murmur", "street hum", "engine rev", "street rain"
];
const SUNO_ADLIBS = ["yeah", "uh", "woo", "let's go", "hey", "okay", "mm", "ay"];

const CORNY_PHRASES = [
  "on my grind",
  "from the bottom",
  "started from the bottom",
  "chasing dreams",
  "never sleep",
  "no days off",
  "rise and grind",
  "get the bag",
  "level up",
  "making moves",
  "haters",
  "cant stop",
  "can't stop",
  "24/7",
  "all day",
  "real ones",
  "do it for the fam",
  "against all odds",
  "made it out",
  "made it",
  "on repeat",
  "hold the line",
  "never fold",
  "stay true",
  "keep it real",
  "came from nothing",
  "trust the process",
  "go hard",
  "no cap",
  "no looking back",
  "lights stay on",
  "rise up"
];

const CORNY_REPLACEMENTS = [
  { phrase: "on my grind", replacements: ["locked in", "laser focus", "steady work"] },
  { phrase: "from the bottom", replacements: ["from the root", "from the floor", "from the ground up"] },
  { phrase: "making moves", replacements: ["moving steady", "moving quiet", "moving clean"] },
  { phrase: "on repeat", replacements: ["in rotation", "in my chest", "on the loop"] },
  { phrase: "hold the line", replacements: ["hold your ground", "hold the rhythm", "hold the weight"] },
  { phrase: "never fold", replacements: ["never bend", "never slip", "never flinch"] },
  { phrase: "no looking back", replacements: ["no rearview", "no rewind", "no reverse"] },
  { phrase: "lights stay on", replacements: ["porch light stays", "kitchen light stays", "front light stays"] },
  { phrase: "rise up", replacements: ["stand tall", "stand up", "get up"] }
];

const AI_CLICHE_PHRASES = [
  "neon", "chrome", "city lights", "echoes", "haze",
  "midnight", "electric", "pulse", "static", "glitch",
  "distant skyline", "empty streets", "silent streets", "ghost"
];

const AI_CLICHE_REPLACEMENTS = [
  "porch light", "bus stop", "corner store", "parking lot", "front stoop",
  "back steps", "kitchen table", "laundry line", "handrail", "door chain"
];

const BATTLE_SAFETY_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\bkill(?:ing|ed|s)?\b/ig, "outclass"],
  [/\bmurder(?:ing|ed|s)?\b/ig, "wash"],
  [/\bshoot(?:ing|s)?\b/ig, "press"],
  [/\bbullet(?:s)?\b/ig, "bar"],
  [/\btrigger(?:ed|s)?\b/ig, "timing"],
  [/\bcoffin\b/ig, "scoreboard"],
  [/\bbodybag\b/ig, "backdrop"],
  [/\bdead\b/ig, "done"],
  [/\blynch(?:ed|ing)?\b/ig, "drag"],
  [/\bhang(?:ing|s)?\b/ig, "stall"]
];

const RHYME_SENTENCE_PAIRS: Array<[string, string]> = [
  ["hour", "shower"],
  ["power", "flower"],
  ["tower", "flower"],
  ["frame", "flame"],
  ["signal", "single"],
  ["motion", "ocean"],
  ["vision", "mission"],
  ["rhythm", "system"],
  ["meter", "heater"],
  ["focus", "locust"],
  ["static", "attic"],
  ["radio", "ratio"]
];

const RHYME_SENTENCE_JOBS = [
  "radio shift",
  "night route",
  "front desk",
  "late session",
  "graveyard slot",
  "studio desk",
  "day shift"
];

const RHYME_SENTENCE_OBJECTS = [
  "set list",
  "schedule",
  "scoreboard",
  "clipboard",
  "playlist",
  "playbook",
  "timecard"
];

const RHYME_SENTENCE_VERBS = [
  "quit",
  "clocked out",
  "folded up",
  "stepped off",
  "tapped out",
  "cut loose"
];

const RHYME_SENTENCE_TEMPLATES = [
  (topic: string, a: string, b: string, job: string, obj: string, verb: string) =>
    `I ${verb} the ${job}, it's no longer the ${a} hour${topic}; I told the crew take the best route, rinse the stress in a ${b} shower.`,
  (topic: string, a: string, b: string, job: string, obj: string) =>
    `I shelved the ${obj} for now, let the pressure tower${topic}; I reset the pace and let the focus bloom like a ${b} flower.`,
  (topic: string, a: string, b: string, job: string) =>
    `I left the ${job} early, no more chasing ${a} power${topic}; I keep my head clear, ride the calm, let it settle like a ${b} shower.`,
  (topic: string, a: string, b: string, _job: string, obj: string) =>
    `I cut the ${obj} loose, steady the tempo, move with ${a} power${topic}; I lock the timing, keep it clean, let it open like a ${b} flower.`
];

const IDIOMS = [
  "cut to the chase",
  "under the radar",
  "burn the midnight oil",
  "read between the lines",
  "keep it under wraps",
  "hold your ground",
  "draw a line in the sand",
  "on thin ice",
  "take it in stride",
  "ahead of the curve",
  "low on the totem pole",
  "on the same page",
  "turn the corner",
  "break the mold",
  "from the jump",
  "on the back burner"
];

const HOMOPHONE_PAIRS: Array<[string, string]> = [
  ["right", "write"],
  ["there", "their"],
  ["peace", "piece"],
  ["break", "brake"],
  ["son", "sun"],
  ["whole", "hole"],
  ["road", "rode"],
  ["see", "sea"],
  ["blue", "blew"],
  ["one", "won"],
  ["our", "hour"],
  ["night", "knight"],
  ["flower", "flour"],
  ["plain", "plane"]
];

const GENERIC_PATTERNS = [
  /^i move with\b/i,
  /^we carve out\b/i,
  /^this city feels\b/i,
  /^i write in\b/i,
  /^we hold that\b/i,
  /^i breathe in\b/i,
  /^i set the tone with\b/i,
  /^i keep it steady with\b/i,
  /^i start it off with\b/i,
  /^say it loud\b/i,
  /^we reply\b/i,
  /^we keep that\b/i,
  /^never fold\b/i,
  /^hold the line\b/i
];

const GROUNDED_DETAIL = {
  places: [
    "front steps", "back steps", "bus stop", "corner store", "parking lot",
    "kitchen light", "laundry line", "stairwell", "handrail", "door chain",
    "garage light", "side street", "storm drain", "day shift", "night shift"
  ],
  objects: [
    "receipt", "bus pass", "key ring", "coin jar", "lunch bag",
    "coffee cup", "work boots", "note pad", "ink pen", "phone screen"
  ],
  actions: ["count", "fold", "check", "lock", "stack", "wipe", "carry", "trace", "pace", "park"],
  sounds: ["bus hiss", "door click", "keys jingle", "coin clink", "floor creak", "screen buzz"]
};

const GROUNDED_TOKENS: string[] = [
  ...GROUNDED_DETAIL.places,
  ...GROUNDED_DETAIL.objects,
  ...GROUNDED_DETAIL.sounds
].map((item) => item.toLowerCase());

const SYLLABLE_ADDONS = [
  "right now", "no doubt", "on time", "for real", "in the cut", "on the move", "in my head", "on the low"
];

const STOPWORDS = new Set([
  "a", "an", "the", "and", "or", "but", "if", "then", "so", "of", "in", "on", "at", "by", "for", "to", "from",
  "with", "without", "over", "under", "into", "out", "up", "down", "as", "is", "are", "was", "were", "be",
  "i", "me", "my", "mine", "we", "us", "our", "you", "your", "yours", "he", "him", "his", "she", "her", "hers",
  "they", "them", "their", "theirs", "it", "its", "this", "that", "these", "those", "myself", "yourself", "ourselves"
]);

const PRONOUN_HINTS = new Set([
  "i", "im", "i'm", "ive", "i've", "you", "you're", "youre", "we", "we're", "were", "they", "they're", "he", "she",
  "my", "your", "our", "their", "me", "us", "him", "her"
]);

const VERB_HINTS = new Set([
  "am", "is", "are", "was", "were", "be", "been", "being", "do", "did", "does", "have", "has", "had", "get", "got",
  "make", "made", "keep", "kept", "move", "moved", "stay", "stayed", "walk", "walked", "run", "ran", "stand", "stood",
  "hold", "held", "take", "took", "see", "saw", "feel", "felt", "know", "knew", "want", "need", "stare", "glare",
  "watch", "look", "hear", "say", "said", "tell", "told", "breathe", "breathed", "write", "wrote", "ride", "rode"
]);

export function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(seed: number) {
  return function () {
    let t = seed += 0x6d2b79f5;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pick<T>(arr: T[], rng: () => number): T {
  return arr[Math.floor(rng() * arr.length)];
}

export function pickToken(list: string[], seedKey: string): string {
  if (!list || !list.length) return "";
  const idx = hashString(seedKey) % list.length;
  return list[idx];
}

export function densityBucket(value: number): "low" | "mid" | "high" {
  if (value >= 70) return "high";
  if (value >= 40) return "mid";
  return "low";
}

export function estimateSyllables(word: string): number {
  const cleaned = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!cleaned) return 0;
  if (cleaned.length <= 3) return 1;
  const groups = cleaned.match(/[aeiouy]+/g);
  let count = groups ? groups.length : 0;
  if (cleaned.endsWith("e")) count -= 1;
  if (cleaned.endsWith("le") && /[^aeiouy]le$/.test(cleaned)) count += 1;
  if (count <= 0) count = 1;
  return count;
}

export function estimateLineSyllables(line: string): number {
  return line.split(/\s+/).reduce((sum, word) => sum + estimateSyllables(word), 0);
}

export function adjustLineToSyllables(line: string, target: number, rng: () => number): string {
  if (!target || !line.trim()) return line;
  let updated = line.replace(/\s+$/g, "");
  for (let i = 0; i < 4; i += 1) {
    const count = estimateLineSyllables(updated);
    const diff = target - count;
    if (Math.abs(diff) <= 1) break;
    if (diff > 1) {
      const addon = pick(SYLLABLE_ADDONS, rng);
      updated = updated + " " + addon;
    } else {
      updated = updated.replace(/\s*\([^)]*\)\s*$/, "").trim();
      if (estimateLineSyllables(updated) - target > 1) {
        const parts = updated.split(",");
        if (parts.length > 2) {
          updated = parts.slice(0, 2).join(",").trim();
        } else {
          const words = updated.split(/\s+/);
          if (words.length > 4) {
            updated = words.slice(0, words.length - 2).join(" ");
          }
        }
      }
    }
  }
  return updated.trim();
}

export function enforceVerseSyllableGroups(lines: string[], ctx: Config, rng: () => number): string[] {
  const groupSize = 4;
  const adjusted = lines.slice();
  for (let i = 0; i < adjusted.length; i += groupSize) {
    const group = adjusted.slice(i, i + groupSize);
    if (!group.length) continue;
    let target = ctx.syllableTarget && ctx.syllableTarget.enabled
      ? ctx.syllableTarget.count
      : estimateLineSyllables(group[0]);
    if (!target || Number.isNaN(target)) target = 12;
    for (let j = 0; j < group.length; j += 1) {
      if (!ctx.syllableTarget.enabled && j === 0) continue;
      adjusted[i + j] = adjustLineToSyllables(group[j], target, rng);
    }
  }
  return adjusted;
}

export function enforceRapMapSyllables(lines: string[], ctx: Config, rng: () => number): string[] {
  const tokens = parseRapMap(ctx.rapMap);
  if (!tokens.length) return lines;
  const adjusted = lines.slice();
  for (let i = 0; i < adjusted.length; i += 1) {
    const line = adjusted[i];
    if (!line || /^\[.*\]$/.test(line.trim())) continue;
    const token = tokens[i % tokens.length];
    if (!token || !token.syllables) continue;
    adjusted[i] = adjustLineToSyllables(line, token.syllables, rng);
  }
  return adjusted;
}

export function isCorny(line: string): boolean {
  const lower = line.toLowerCase();
  return CORNY_PHRASES.some((phrase) => lower.includes(phrase));
}

export function isAIClicheLine(line: string): boolean {
  const lower = line.toLowerCase();
  return AI_CLICHE_PHRASES.some((phrase) => lower.includes(phrase));
}

export function isGenericLine(line: string): boolean {
  const lower = line.toLowerCase();
  if (GENERIC_PATTERNS.some((pat) => pat.test(line))) return true;
  if (lower.includes("in the same block")) return true;
  if (lower.includes("on repeat")) return true;
  if (lower.includes("no looking back")) return true;
  if (lower.includes("lights stay on")) return true;
  if (lower.includes("under neon")) return true;
  if (lower.includes("echoes")) return true;
  if (lower.includes("city lights")) return true;
  if (lower.includes("all eyes on us")) return true;
  if (lower.includes("we on the rise")) return true;
  if (lower.includes("shine bright")) return true;
  if (lower.includes("crowd goes wild")) return true;
  if (lower.includes("all talk no action")) return true;
  if (lower.includes("king of the game")) return true;
  if (lower.includes("one hit wonder")) return true;
  if (lower.includes("flash in the pan")) return true;
  if (lower.includes("clean rebuttal")) return true;
  if (lower.includes("sharp angle")) return true;
  if (lower.includes("crowd can tell")) return true;
  if (isRhymeStackLine(line)) return true;
  return false;
}

function promptEchoTokens(text: string): string[] {
  const words = normalizeLine(text)
    .split(/\s+/)
    .filter(Boolean)
    .filter((word) => word.length >= 3)
    .filter((word) => !STOPWORDS.has(word));
  return Array.from(new Set(words));
}

const DANGLING_END_WORDS = new Set([
  "a",
  "an",
  "the",
  "my",
  "your",
  "our",
  "their",
  "his",
  "her",
  "its",
  "this",
  "that",
  "these",
  "those",
  "to",
  "for",
  "with",
  "from",
  "into",
  "onto",
  "through",
  "under",
  "over",
  "around",
  "against",
  "because",
  "while",
  "when",
  "where",
  "which",
  "who",
  "if",
  "and",
  "or",
  "but",
  "so"
]);

export function hasPlaceholderToken(line: string): boolean {
  if (!line) return false;
  if (/^\[.*\]$/.test(String(line).trim())) return false;
  return /\[[^\]\n]{2,24}\]/.test(line);
}

function replacePlaceholderTokens(line: string, replacement: string): string {
  return String(line || "")
    .replace(/\[[^\]\n]{2,24}\]/g, replacement)
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function isPromptEchoLine(line: string, prompt: string): boolean {
  const promptTokens = promptEchoTokens(prompt);
  if (promptTokens.length < 2) return false;
  const lineTokens = promptEchoTokens(line);
  if (lineTokens.length < 2) return false;
  const promptPhrase = promptTokens.join(" ");
  const linePhrase = normalizeLine(line);
  const matchCount = promptTokens.filter((word) => lineTokens.includes(word)).length;
  const coverage = matchCount / promptTokens.length;
  const extraWords = Math.max(0, lineTokens.length - matchCount);
  if (linePhrase.includes(promptPhrase) && extraWords <= 4) return true;
  if (coverage >= 0.8 && extraWords <= 3) return true;
  if (coverage === 1 && lineTokens.length <= promptTokens.length + 4) return true;
  return false;
}

export function shouldRejectLine(line: string, ctx: Config): boolean {
  if (!ctx.cornyFilter) return false;
  return isCorny(line) || isAIClicheLine(line) || isGenericLine(line) || isPromptEchoLine(line, ctx.prompt);
}

export function replaceAICliches(line: string, intensity = 80): string {
  let updated = line;
  AI_CLICHE_PHRASES.forEach((phrase) => {
    const regex = new RegExp("\\b" + phrase.replace(/[-/\\^$*+?.()|[\\]{}]/g, "\\$&") + "\\b", "ig");
    if (regex.test(updated)) {
      const replacement = pickToken(AI_CLICHE_REPLACEMENTS, updated + phrase);
      updated = updated.replace(regex, replacement);
    }
  });
  if (intensity >= 80) {
    updated = updated.replace(/\\b(haze|echoes|pulse|electric|static)\\b/ig, "breath");
  }
  return updated;
}

export function lineHasGroundedDetail(line: string): boolean {
  const lower = line.toLowerCase();
  return GROUNDED_TOKENS.some((token) => lower.includes(token));
}

export function isIncompleteBar(line: string): boolean {
  const trimmed = String(line || "").trim();
  if (!trimmed) return false;
  if (/^\[.*\]$/.test(trimmed)) return false;
  const words = normalizeLine(trimmed).split(/\s+/).filter(Boolean);
  if (!words.length) return false;
  const lastWord = words[words.length - 1] || "";
  const tailSegment = trimmed.split(/[,:;]/).map((part) => part.trim()).filter(Boolean).pop() || "";
  if (DANGLING_END_WORDS.has(lastWord)) return true;
  if (/[:;,\-]\s*$/.test(trimmed)) return true;
  if (tailSegment && /[,:;]/.test(trimmed)) {
    const tailWords = normalizeLine(tailSegment).split(/\s+/).filter(Boolean);
    if (tailWords.length <= 4 && !hasVerbOrPronoun(tailSegment)) return true;
  }
  if (words.length >= 7 && lastWord.length <= 2) return true;
  return false;
}

function countContentWords(line: string): number {
  const words = normalizeLine(line).split(/\s+/).filter(Boolean);
  return words.filter((word) => !STOPWORDS.has(word)).length;
}

function hasVerbOrPronoun(line: string): boolean {
  const cleaned = normalizeLine(line);
  if (!cleaned) return false;
  const words = cleaned.split(/\s+/).filter(Boolean);
  for (const word of words) {
    if (PRONOUN_HINTS.has(word) || VERB_HINTS.has(word)) return true;
    if (/(ed|ing)$/.test(word)) return true;
  }
  return false;
}

type RapMapToken = { syllables: number; rhyme: string };

export function parseRapMap(pattern: string): RapMapToken[] {
  const raw = String(pattern || "").trim();
  if (!raw) return [];
  const spaced = /[\s,|]+/.test(raw);
  const tokens: string[] = [];
  if (!spaced) {
    const matches = raw.match(/(\d+|[.]+)[a-zA-Z]/g);
    if (matches && matches.length) {
      tokens.push(...matches);
    } else {
      tokens.push(raw);
    }
  } else {
    tokens.push(...raw.split(/[\s,|]+/).filter(Boolean));
  }
  const parsed: RapMapToken[] = [];
  tokens.forEach((token) => {
    const letters = token.match(/[a-zA-Z]/);
    const rhyme = letters ? letters[0].toLowerCase() : "a";
    const digits = token.match(/\d+/);
    let syllables = digits ? Number(digits[0]) : 0;
    if (!syllables || Number.isNaN(syllables)) {
      const dotCount = (token.match(/\./g) || []).length;
      syllables = dotCount;
    }
    if (!syllables || syllables < 1) return;
    parsed.push({ syllables, rhyme });
  });
  return parsed;
}

function lastWordFromLine(line: string): string {
  const cleaned = line.replace(/[^a-z0-9'\s-]/gi, " ").trim();
  if (!cleaned) return "";
  const parts = cleaned.split(/\s+/);
  return parts[parts.length - 1] || "";
}

function rapMapRhymeRatio(lines: string[], pattern: string): number | null {
  const tokens = parseRapMap(pattern);
  if (!tokens.length) return null;
  const content = lines
    .map((line) => String(line || "").trim())
    .filter(Boolean)
    .filter((line) => !/^\[.*\]$/.test(line));
  if (!content.length) return null;
  const groupCounts: Record<string, Record<string, number>> = {};
  const lineKeys: Array<{ rhyme: string; key: string }> = [];
  content.forEach((line, idx) => {
    const token = tokens[idx % tokens.length];
    const rhyme = token.rhyme || "a";
    const last = lastWordFromLine(line);
    const parts = splitRhymeParts(last);
    const key = parts?.nearKey || parts?.exactKey || "";
    if (!groupCounts[rhyme]) groupCounts[rhyme] = {};
    if (key) groupCounts[rhyme][key] = (groupCounts[rhyme][key] || 0) + 1;
    lineKeys.push({ rhyme, key });
  });
  const groupBest: Record<string, string> = {};
  Object.keys(groupCounts).forEach((rhyme) => {
    const entries = groupCounts[rhyme];
    let bestKey = "";
    let bestCount = 0;
    Object.keys(entries).forEach((key) => {
      const count = entries[key];
      if (count > bestCount) {
        bestCount = count;
        bestKey = key;
      }
    });
    if (bestKey) groupBest[rhyme] = bestKey;
  });
  let total = 0;
  let matched = 0;
  lineKeys.forEach((row) => {
    if (!row.key) return;
    total += 1;
    if (row.key === groupBest[row.rhyme]) matched += 1;
  });
  if (!total) return 0;
  return matched / total;
}

export function isRhymeStackLine(line: string): boolean {
  const cleaned = normalizeLine(line);
  if (!cleaned) return false;
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length < 3) return false;
  const contentWords = words.filter((word) => !STOPWORDS.has(word));
  if (contentWords.length < 3) return false;
  const rhymeKeys: string[] = [];
  contentWords.forEach((word) => {
    const parts = splitRhymeParts(word);
    if (parts && parts.nearKey) rhymeKeys.push(parts.nearKey);
  });
  if (rhymeKeys.length < 3) return false;
  const counts: Record<string, number> = {};
  rhymeKeys.forEach((key) => {
    counts[key] = (counts[key] || 0) + 1;
  });
  const max = Math.max(...Object.values(counts));
  const ratio = max / rhymeKeys.length;
  const shortLine = words.length <= 6;
  const verbOrPronoun = hasVerbOrPronoun(line);
  if (ratio >= 0.7 && (shortLine || !verbOrPronoun)) return true;
  if (ratio >= 0.6 && !verbOrPronoun) return true;
  return false;
}

function shouldAddRhymeBoost(line: string, ctx: Config): boolean {
  const wordCount = normalizeLine(line).split(/\s+/).filter(Boolean).length;
  if (wordCount < 6) return false;
  if (isCorny(line) || isGenericLine(line) || isAIClicheLine(line)) return false;
  if (!lineHasGroundedDetail(line) && countContentWords(line) < 4) return false;
  if (/\\s[-/](\\s|$)/.test(line)) return false;
  if (!ctx.cornyFilter && countContentWords(line) < 3) return false;
  return true;
}

export function buildGroundedPhrase(seedKey: string): string {
  const place = pickToken(GROUNDED_DETAIL.places, seedKey + "place");
  const object = pickToken(GROUNDED_DETAIL.objects, seedKey + "object");
  const action = pickToken(GROUNDED_DETAIL.actions, seedKey + "action");
  const sound = pickToken(GROUNDED_DETAIL.sounds, seedKey + "sound");
  const patterns = [
    "by the " + place,
    "at the " + place,
    "under the " + place,
    "with a " + object,
    "while I " + action + " the " + object,
    "over the " + sound
  ];
  return pickToken(patterns, seedKey + "pattern");
}

export function addGroundedDetail(line: string, seedKey: string, force = false): string {
  if (!force && lineHasGroundedDetail(line)) return line;
  const phrase = buildGroundedPhrase(seedKey || line);
  if (!phrase) return line;
  const trimmed = line.replace(/\s+$/g, "");
  if (/[,.!?]$/.test(trimmed)) {
    return trimmed + " " + phrase;
  }
  return trimmed + ", " + phrase;
}

function shouldInject(intensity: number, seedKey: string, ceiling = 0.4) {
  if (intensity <= 0) return false;
  const bounded = Math.min(100, Math.max(0, intensity));
  const threshold = Math.round(bounded * ceiling);
  return (hashString(seedKey) % 100) < threshold;
}

function maybeAddIdiom(line: string, ctx: Config, seedKey: string) {
  if (!ctx.sliders.idiomIntensity) return line;
  const lower = line.toLowerCase();
  if (IDIOMS.some((idiom) => lower.includes(idiom))) return line;
  if (!shouldInject(ctx.sliders.idiomIntensity, seedKey + "idiom", 0.45)) return line;
  const idiom = pickToken(IDIOMS, seedKey + "idiomPick");
  if (!idiom) return line;
  const trimmed = line.replace(/\s+$/g, "");
  if (/[,.!?]$/.test(trimmed)) {
    return trimmed + " " + idiom;
  }
  return trimmed + ", " + idiom;
}

function maybeAddHomophone(line: string, ctx: Config, seedKey: string) {
  if (!ctx.sliders.homophoneIntensity) return line;
  if (!shouldInject(ctx.sliders.homophoneIntensity, seedKey + "homo", 0.4)) return line;
  let updated = line;
  for (const [a, b] of HOMOPHONE_PAIRS) {
    const regexA = new RegExp("\\b" + a + "\\b", "i");
    const regexB = new RegExp("\\b" + b + "\\b", "i");
    if (regexA.test(updated)) {
      updated = updated.replace(regexA, a + "/" + b);
      return updated;
    }
    if (regexB.test(updated)) {
      updated = updated.replace(regexB, b + "/" + a);
      return updated;
    }
  }
  const pickPair = pickToken(HOMOPHONE_PAIRS.map((pair) => pair.join("/")), seedKey + "pair");
  if (!pickPair) return line;
  const trimmed = line.replace(/\s+$/g, "");
  if (/[,.!?]$/.test(trimmed)) {
    return trimmed + " " + pickPair;
  }
  return trimmed + " " + pickPair;
}

export function scrubLine(line: string, ctx: Config): string {
  let updated = line;
  if (isAIClicheLine(updated)) updated = replaceAICliches(updated, 90);
  const shouldAddGroundedDetail =
    ctx.cornyFilter &&
    (isGenericLine(updated) || isAIClicheLine(updated)) &&
    !lineHasGroundedDetail(updated) &&
    countContentWords(updated) <= 7;
  if (shouldAddGroundedDetail) {
    updated = addGroundedDetail(updated, updated + "detail", true);
  }
  if (ctx.cornyFilter && isGenericLine(updated)) updated = humanizeTemplateLine(updated);
  if (ctx.cornyFilter && isCorny(updated)) {
    CORNY_REPLACEMENTS.forEach((entry) => {
      const regex = new RegExp("\\b" + entry.phrase.replace(/[-/\\^$*+?.()|[\\]{}]/g, "\\$&") + "\\b", "ig");
      if (regex.test(updated)) {
        updated = updated.replace(regex, pickToken(entry.replacements, updated + entry.phrase));
      }
    });
  }
  const canAddIdiom = ctx.sliders.idiomIntensity >= 70 && (isGenericLine(updated) || isCorny(updated));
  const canAddHomophone = ctx.sliders.homophoneIntensity >= 70 && !lineHasGroundedDetail(updated);
  if (canAddIdiom) updated = maybeAddIdiom(updated, ctx, updated + "idiom");
  if (canAddHomophone) updated = maybeAddHomophone(updated, ctx, updated + "homo");
  updated = enforceOriginality(updated, ctx);
  return updated;
}

function enforceOriginality(line: string, ctx: Config): string {
  if (!ctx.originalityGuard) return line;
  const threshold = typeof ctx.originalityThreshold === "number" ? ctx.originalityThreshold : 0.7;
  if (!isLineTooSimilar(line, threshold)) return line;
  let updated = addGroundedDetail(line, line + "orig", true);
  updated = replaceAICliches(updated, 90);
  updated = maybeAddIdiom(updated, ctx, updated + "orig-idiom");
  updated = maybeAddHomophone(updated, ctx, updated + "orig-homo");
  if (!isLineTooSimilar(updated, threshold)) return updated;
  updated = humanizeTemplateLine(updated);
  updated = addGroundedDetail(updated, updated + "orig2", true);
  return updated;
}

export function generateRhymeSentences(count: number, ctx: Config, topic = ""): string[] {
  const total = Math.max(1, Math.min(12, Math.round(count || 4)));
  const seed = hashString(topic + Date.now().toString());
  const rng = mulberry32(seed);
  const out: string[] = [];
  const topicTag = topic ? " " + topic.trim() : "";
  for (let i = 0; i < total; i += 1) {
    const pair = pick(RHYME_SENTENCE_PAIRS, rng);
    const job = pick(RHYME_SENTENCE_JOBS, rng);
    const obj = pick(RHYME_SENTENCE_OBJECTS, rng);
    const verb = pick(RHYME_SENTENCE_VERBS, rng);
    const template = pick(RHYME_SENTENCE_TEMPLATES, rng);
    const line = template(topicTag, pair[0], pair[1], job, obj, verb);
    out.push(scrubLine(line, ctx));
  }
  return out;
}

export function generateLines(count: number, ctx: Config, rng: () => number, blueprint?: SongBlueprint, sectionName?: string): string[] {
  if (/^hook/i.test(sectionName || "")) {
    const hookText = localGenerateHook({
      theme: blueprint?.hookAnchor || ctx.prompt || "confidence",
      keywords: (blueprint?.phraseBank || []).slice(0, 4).join(", "),
      mood: ctx.lane === "hit" ? "uplift" : ctx.lane === "battle" ? "intense" : "intense",
      bars: count,
      callResponse: ctx.lane !== "underground"
    }, ctx, blueprint);
    return hookText.split(/\r?\n/).filter(Boolean);
  }
  const scenePool = ctx.lane === "hit"
    ? ["when the whole room lifts", "when the lights come up", "when the chorus hits", "when the drums come in"]
    : ctx.lane === "battle"
      ? ["when the front row locks in", "when the whole crowd shifts", "when the room goes still", "under cold lights"]
      : ["by the corner store", "under the kitchen light", "before the day shift", "when the bus stop hums", "on the front steps"];
  const templates = ctx.lane === "hit"
    ? [
        (cue: string, scene: string) => "I send " + cue + " through the room " + scene,
        (cue: string, scene: string) => sentenceCase(cue) + " stays in the air " + scene,
        (cue: string, scene: string) => "I let " + cue + " linger " + scene
      ]
    : ctx.lane === "battle"
      ? [
          (cue: string, scene: string) => "I leave " + cue + " in the room " + scene,
          (cue: string, scene: string) => "You hear " + cue + " once " + scene,
          (cue: string, scene: string) => "I hold " + cue + " steady " + scene
        ]
      : [
          (cue: string, scene: string) => "I leave " + cue + " there " + scene,
          (cue: string, scene: string) => sentenceCase(cue) + " stays with me " + scene,
          (cue: string, scene: string) => "I carry " + cue + " home " + scene
        ];
  const lines: string[] = [];
  for (let i = 0; i < count; i += 1) {
    let line = "";
    let attempts = 0;
    do {
      const cue = compactHookCue(phraseCue(blueprint, i) || ctx.prompt || "", ctx.prompt || "focus", 2) || "focus";
      line = pick(templates, rng)(cue, pick(scenePool, rng));
      attempts += 1;
    } while (shouldRejectLine(line, ctx) && attempts < 8);
    lines.push(scrubLine(line, ctx));
  }
  return lines;
}

function buildVerseTemplate(count: number): string[] {
  const base = ["setup", "detail", "detail", "punch"];
  const template: string[] = [];
  while (template.length < count) template.push(...base);
  return template.slice(0, count);
}

export function generateVerseLines(
  count: number,
  ctx: Config,
  rng: () => number,
  blueprint?: SongBlueprint,
  sectionName?: string
): string[] {
  const template = buildVerseTemplate(count);
  const scenePool = ctx.lane === "hit"
    ? ["the packed floor opens up", "the lights come up", "the chorus finds the room", "the drums line everybody up"]
    : ctx.lane === "battle"
      ? ["the front row goes quiet", "the whole crowd catches the slip", "the room hears the angle crack", "the lights hit your name"]
      : ["the stairwell starts talking back", "the bus stop hums under me", "the corner store keeps watching", "the kitchen light won't let me rest", "the day shift creeps up early"];
  const cueFallback = ctx.lane === "battle" ? "your angle" : ctx.lane === "hit" ? "the hook" : "the pressure";
  const lines: string[] = [];
  template.forEach((slot, i) => {
    let line = "";
    let attempts = 0;
    do {
      const cue = compactHookCue(phraseCue(blueprint, i) || ctx.prompt || "", cueFallback, 2) || cueFallback;
      const scene = pick(scenePool, rng);
      if (slot === "setup") {
        if (ctx.lane === "hit") {
          line = pick([
            "I walk in with " + cue + " and " + scene,
            "The second " + cue + " lands, " + scene,
            "I keep " + cue + " high until " + scene
          ], rng);
        } else if (ctx.lane === "battle") {
          line = pick([
            "You brought " + cue + " to the stage, but " + scene,
            "I hear " + cue + " in your voice and " + scene,
            "You lean on " + cue + ", but " + scene
          ], rng);
        } else {
          line = pick([
            "I keep " + cue + " folded while " + scene,
            "I carry " + cue + " through the block and " + scene,
            "I count " + cue + " twice before " + scene
          ], rng);
        }
      } else if (slot === "detail") {
        if (ctx.lane === "hit") {
          line = pick([
            sentenceCase(cue) + " circles back and " + scene,
            "The beat opens wide, " + cue + " comes back, and " + scene,
            "I let " + cue + " breathe while " + scene
          ], rng);
        } else if (ctx.lane === "battle") {
          line = pick([
            "I let the rebuttal breathe, and " + cue + " folds before the next bar lands",
            "By the time " + scene + ", " + cue + " already sounds thin",
            "The room clocks the slip, and " + cue + " never gets its weight back"
          ], rng);
        } else {
          line = pick([
            "The room remembers " + cue + ", and " + scene,
            sentenceCase(cue) + " stays heavy in my pocket while " + scene,
            "I hear the floor shift, and " + cue + " still follows me while " + scene
          ], rng);
        }
      } else {
        if (ctx.lane === "hit") {
          line = pick([
            "When the hook returns, everybody says it like they need it",
            "I leave one phrase in the air and let the whole room carry it",
            "The last word sticks, and the floor answers right on cue"
          ], rng);
        } else if (ctx.lane === "battle") {
          line = pick([
            "I answer once, and the whole room knows whose voice kept its shape",
            "You came to press the issue, I came to end the discussion clean",
            "I do not need volume; I place the line where your stance cannot hide"
          ], rng);
        } else {
          line = pick([
            "Pressure made me precise, so I cut every wasted move before it lands",
            "Hunger kept me awake, and clarity only showed up after the long shift",
            "I do not talk big; I keep the line tight until the whole plan works"
          ], rng);
        }
      }
      attempts += 1;
    } while (shouldRejectLine(line, ctx) && attempts < 8);
    const cleaned = ctx.rapMap ? scrubLine(line, ctx) : adjustLineToSyllables(scrubLine(line, ctx), ctx.syllableTarget.count, rng);
    lines.push(cleaned);
  });
  if (ctx.rapMap) return enforceRapMapSyllables(lines, ctx, rng);
  return lines;
}

export function buildStructure(structure: string): Section[] {
  switch (structure) {
    case "v1-h-v2-h-v3-h":
      return [
        { name: "Verse 1", lines: 12 },
        { name: "Hook", lines: 8 },
        { name: "Verse 2", lines: 12 },
        { name: "Hook", lines: 8 },
        { name: "Verse 3", lines: 12 },
        { name: "Hook", lines: 8 }
      ];
    case "v1-v2-h-v3-h":
      return [
        { name: "Verse 1", lines: 12 },
        { name: "Verse 2", lines: 12 },
        { name: "Hook", lines: 8 },
        { name: "Verse 3", lines: 12 },
        { name: "Hook", lines: 8 }
      ];
    case "v1-h-v2-bridge-h":
      return [
        { name: "Verse 1", lines: 12 },
        { name: "Hook", lines: 8 },
        { name: "Verse 2", lines: 12 },
        { name: "Bridge", lines: 6 },
        { name: "Hook", lines: 8 }
      ];
    default:
      return [
        { name: "Verse 1", lines: 12 },
        { name: "Hook", lines: 8 },
        { name: "Verse 2", lines: 12 },
        { name: "Hook", lines: 8 },
        { name: "Outro", lines: 4 }
      ];
  }
}

export function formatGenreInline(ctx: Config): string {
  const genre = ctx.genre ? ctx.genre : "general";
  return "Genre: " + genre + ". ";
}

export function styleAnchorText(ctx: Config): string {
  const raw = String(ctx.styleSample || "").trim();
  if (!raw) return "";
  const flattened = raw.replace(/\s+/g, " ").trim();
  const max = 720;
  if (flattened.length <= max) return flattened;
  return flattened.slice(0, max).trim() + "...";
}

function styleAnchorLine(ctx: Config): string {
  const anchor = styleAnchorText(ctx);
  if (!anchor) return "";
  return "Style anchor: " + anchor + "\n" +
    "Guidance: match cadence, syntax, and rhyme density. Do not copy lines.\n\n";
}

function styleAnchorInline(ctx: Config): string {
  const anchor = styleAnchorText(ctx);
  if (!anchor) return "";
  return "Style anchor: " + anchor + ". Match cadence, syntax, and rhyme density. Do not copy lines. ";
}

function blueprintPhraseBank(blueprint?: SongBlueprint): string {
  if (!blueprint?.phraseBank?.length) return "";
  return blueprint.phraseBank.slice(0, 6).join(", ");
}

function blueprintIntent(sectionName: string, blueprint?: SongBlueprint): string {
  if (!blueprint) return "";
  const verseMatch = sectionName.match(/verse\s*(\d+)/i);
  if (verseMatch) {
    const idx = Math.max(0, Number(verseMatch[1]) - 1);
    return blueprint.verseIntents[idx] || blueprint.verseIntents[blueprint.verseIntents.length - 1] || "";
  }
  if (/hook/i.test(sectionName)) return "Make the hook anchor '" + blueprint.hookAnchor + "' feel inevitable.";
  if (/bridge/i.test(sectionName)) return "Create contrast without leaving the song's core theme.";
  if (/outro/i.test(sectionName)) return "Land the closing thought with a final image or rebuttal.";
  return blueprint.verseIntents[0] || "";
}

function laneSafetyLine(ctx: Config): string {
  if (ctx.lane === "battle") {
    return "No threats, no hateful language, no slurs, and no placeholder tags. Keep it competitive and lyrical.";
  }
  return "Never quote or closely paraphrase any existing lyrics.";
}

function lanePromptClause(ctx: Config, blueprint?: SongBlueprint): string {
  const parts = [
    "Lane: " + ctx.lane + ".",
    laneStyleBrief(ctx.lane)
  ];
  if (blueprint?.titleConcept) parts.push("Title concept: " + blueprint.titleConcept + ".");
  if (blueprint?.hookAnchor) parts.push("Hook anchor: " + blueprint.hookAnchor + ".");
  if (blueprint?.phraseBank?.length) parts.push("Phrase bank: " + blueprintPhraseBank(blueprint) + ".");
  if (blueprint?.tonalGuardrails?.length) parts.push("Guardrails: " + blueprint.tonalGuardrails.join(" ") + ".");
  return parts.join(" ");
}

function phraseCue(blueprint: SongBlueprint | undefined, index: number): string {
  if (!blueprint?.phraseBank?.length) return "";
  return blueprint.phraseBank[index % blueprint.phraseBank.length] || "";
}

function sanitizeBattleAggression(line: string): string {
  let updated = line;
  BATTLE_SAFETY_REPLACEMENTS.forEach(([pattern, replacement]) => {
    updated = updated.replace(pattern, replacement);
  });
  updated = updated.replace(/\[SLUR\]/ig, "clown");
  return updated;
}

export function buildPrompt(ctx: Config, techniques: string[] = [], blueprint?: SongBlueprint): string {
  const structureText = ctx.structure.split("-").join(" / ");
  const focus = techniques.length ? techniques.join(", ") : "None selected";
  return "Write a full rap song with this structure: " + structureText + ".\n\n" +
    "Prompt: " + (ctx.prompt || "(no prompt provided)") + "\n" +
    "Perspective: " + ctx.perspective + "\n" +
    "Energy: " + ctx.energy + "\n\n" +
    styleAnchorLine(ctx) +
    formatGenreInline(ctx) +
    lanePromptClause(ctx, blueprint) + "\n\n" +
    "Lyricism focus: " + focus + "\n\n" +
    "Verse template: Setup / Detail / Detail / Punch (repeat).\n\n" +
    (ctx.rapMap ? "Rapmap: " + ctx.rapMap + " (number = syllables, letter = rhyme scheme).\n\n" : "") +
    "Syllable rule: keep each 4-line block at the same syllable count.\n\n" +
    (ctx.syllableTarget.enabled ? "Target syllables per line: " + ctx.syllableTarget.count + ".\n\n" : "") +
    "Constraints:\n" +
    "- Avoid repeating the same line template.\n" +
    "- Keep imagery and phrasing varied across verses.\n" +
    "- Never restate the prompt or hook anchor verbatim line after line.\n" +
    "- Translate theme words into scenes, actions, and concrete nouns.\n" +
    "- Never quote or closely paraphrase any existing lyrics.\n" +
    (ctx.explicit ? "- Profanity is allowed if it helps, but never use slurs or placeholder tags.\n" : "- Keep language clean.\n") +
    "\n" +
    "Slider targets (0-100):\n" +
    "- Rhyme density: " + ctx.sliders.rhymeDensity + "\n" +
    "- Internal rhyme density: " + ctx.sliders.internalDensity + "\n" +
    "- Wordplay density: " + ctx.sliders.wordplayDensity + "\n" +
    "- Imagery intensity: " + ctx.sliders.imageryIntensity + "\n" +
    "- Narrative complexity: " + ctx.sliders.narrativeComplexity + "\n" +
    "- Idiom intensity: " + ctx.sliders.idiomIntensity + "\n" +
    "- Homophone intensity: " + ctx.sliders.homophoneIntensity + "\n" +
    "- Gangster meter: " + ctx.sliders.gangsterMeter + "\n\n" +
    "Constraints:\n" +
    "- Keep the hook memorable and rhythmically tight.\n" +
    "- Maintain consistent theme.\n" +
    "- Deliver clean line breaks and end-stops where needed.\n" +
    "- " + laneSafetyLine(ctx) + "\n" +
    (ctx.cornyFilter ? "- Avoid corny or cliche lines.\n" : "") +
    "\n" +
    "Output a title, then sections labeled [Verse 1], [Hook], etc.";
}

export function buildSectionPrompt(section: Section, ctx: Config, blueprint?: SongBlueprint): string {
  const name = section.name;
  const lines = section.lines;
  const template = /^verse/i.test(name) ? "Use the verse template: Setup / Detail / Detail / Punch (repeat)." : "";
  const syllable = ctx.syllableTarget && ctx.syllableTarget.enabled
    ? "Target " + ctx.syllableTarget.count + " syllables per line. Keep each 4-line block at the same syllable count."
    : "Keep each 4-line block at the same syllable count.";
  const rapmap = ctx.rapMap ? "Rapmap: " + ctx.rapMap + " (number = syllables, letter = rhyme scheme). Follow exactly. " : "";
  const corny = ctx.cornyFilter ? "Avoid corny or cliche lines." : "";
  const explicit = ctx.explicit
    ? "Profanity is allowed if it helps, but never use slurs or placeholder tags."
    : "Keep language clean.";
  const gangster = "Gangster meter: " + ctx.sliders.gangsterMeter + ". ";
  const blueprintNote = blueprint
    ? "Blueprint: " + blueprintIntent(name, blueprint) + " " + lanePromptClause(ctx, blueprint) + " "
    : "";
  return "Write only the lines for [" + name + "]. " +
    "Total lines: " + lines + ". " +
    "Perspective: " + ctx.perspective + ". Energy: " + ctx.energy + ". " +
    "Prompt: " + (ctx.prompt || "(no prompt provided)") + ". " +
    styleAnchorInline(ctx) +
    blueprintNote +
    formatGenreInline(ctx) + gangster + rapmap +
    template + " " + syllable + " " + corny + " " + explicit + " " +
    "No rhyme-word lists. Every line must be a complete bar with a clear action, image, or statement. " +
    laneSafetyLine(ctx) + " " +
    "Do not echo the prompt, hook anchor, or keyword list verbatim; turn them into fresh images, actions, and details. " +
    "Avoid AI-ish cliches (neon, chrome, city lights, midnight, haze, pulse). " +
    "Return only the lines, one per line. No labels, no numbering.";
}

export function buildHookPrompt(hookCtx: HookContext, ctx: Config, blueprint?: SongBlueprint): string {
  const hookGuidance = blueprint ? buildLaneHookGuidance(ctx.lane, blueprint) + " " : "";
  return "Write a rap hook (" + hookCtx.bars + " bars). " +
    "Theme: " + (hookCtx.theme || ctx.prompt || "confidence") + ". " +
    "Mood: " + hookCtx.mood + ". " +
    styleAnchorInline(ctx) +
    lanePromptClause(ctx, blueprint) + " " +
    formatGenreInline(ctx) +
    "Gangster meter: " + ctx.sliders.gangsterMeter + ". " +
    (hookCtx.callResponse ? "Use call-and-response phrasing. " : "") +
    (hookCtx.keywords ? "Keywords: " + hookCtx.keywords + ". " : "") +
    hookGuidance +
    "Use the anchor phrase once or twice, then vary the surrounding language with scenes, actions, and payoff. " +
    "Keep each bar concise, ideally around 6 to 10 words, with one strong idea per line. " +
    "Do not paste the full theme text or keyword list back as entire bars. " +
    (ctx.explicit ? "Profanity is allowed if it helps, but never use slurs or placeholder tags. " : "Keep language clean. ") +
    "No rhyme-word lists. Every line must be a complete bar with a clear action, image, or statement. " +
    laneSafetyLine(ctx) + " " +
    "Avoid AI-ish cliches (neon, chrome, city lights, midnight, haze, pulse). " +
    "Return only the hook lines, one per line. No labels.";
}

export function buildPunchPrompt(punchCtx: PunchContext, ctx: Config, blueprint?: SongBlueprint): string {
  const setupLines = punchCtx.setup === "short" ? 1 : punchCtx.setup === "long" ? 3 : 2;
  return "Write " + punchCtx.count + " punchline setups. " +
    "Topic: " + (punchCtx.topic || ctx.prompt || "confidence") + ". " +
    "Angle: " + punchCtx.angle + ". Tone: " + punchCtx.tone + ". " +
    styleAnchorInline(ctx) +
    lanePromptClause(ctx, blueprint) + " " +
    formatGenreInline(ctx) +
    "Gangster meter: " + ctx.sliders.gangsterMeter + ". " +
    "Setup length: " + setupLines + " bars (each line = one bar). Punchline = 1 bar. " +
    (punchCtx.keywords ? "Keywords: " + punchCtx.keywords + ". " : "") +
    buildLanePunchGuidance(ctx.lane) + " " +
    "Keep setup bars tight, ideally under 14 words, and make the punch the shortest, sharpest line in the pair. " +
    (ctx.explicit ? "Profanity is allowed if it helps, but never use slurs or placeholder tags. " : "Keep language clean. ") +
    "No rhyme-word lists. Every line must be a complete bar with a clear action, image, or statement. " +
    laneSafetyLine(ctx) + " " +
    "Avoid AI-ish cliches (neon, chrome, city lights, midnight, haze, pulse). " +
    "Format exactly like:\nSetup:\n<bar 1>\n<bar 2> (if needed)\nPunch:\n<bar>\n(blank line between pairs). No bullets, no numbering.";
}

export function sanitizeSectionText(text: string, expectedLines?: number): string[] {
  const raw = String(text || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !/^\[.*\]$/.test(line))
    .filter((line) => !/^(verse|hook|bridge|outro|chorus)\b/i.test(line));
  if (!expectedLines) return raw;
  return raw.slice(0, expectedLines);
}

export function ensureLineCount(lines: string[], count: number, fallbackLines: string[]): string[] {
  const out = lines.slice(0, count);
  let i = 0;
  while (out.length < count && fallbackLines && i < fallbackLines.length) {
    out.push(fallbackLines[i++]);
  }
  while (out.length < count) out.push("");
  return out;
}

export function scoreSectionLines(lines: string[]): number {
  const cleaned = lines.map((line) => normalizeLine(line)).filter(Boolean);
  if (!cleaned.length) return -9999;
  const unique = new Set(cleaned);
  const duplicates = cleaned.length - unique.size;
  return unique.size - duplicates * 2 + cleaned.length * 0.05;
}

export function scoreSectionLinesWithContext(lines: string[], ctx: Config): number {
  let score = scoreSectionLines(lines);
  if (!lines || !lines.length) return score;
  const normalized = lines.map((line) => normalizeLine(line)).filter(Boolean);
  const unique = new Set(normalized);
  const duplicates = normalized.length - unique.size;
  if (duplicates > 0) {
    score -= duplicates * 1.5;
  }
  const rapRatio = rapMapRhymeRatio(lines, ctx.rapMap);
  if (rapRatio !== null) {
    score += (rapRatio - 0.5) * 4;
  }
  for (const line of lines) {
    if (!line || /^\[.*\]$/.test(line.trim())) continue;
    if (ctx.cornyFilter && isCorny(line)) score -= 1.8;
    if (isAIClicheLine(line)) score -= 1.8;
    if (isGenericLine(line)) score -= 1.2;
    if (isPromptEchoLine(line, ctx.prompt)) score -= 2.4;
    if (hasPlaceholderToken(line)) score -= 3.2;
    if (isIncompleteBar(line)) score -= 3.6;
    if (ctx.originalityGuard && isLineTooSimilar(line, ctx.originalityThreshold)) score -= 2.5;
  }
  return score;
}

export function chooseBestSectionLines(candidates: string[][], fallbackLines: string[]): string[] {
  if (!candidates.length) return fallbackLines;
  let best = candidates[0];
  let bestScore = scoreSectionLines(best);
  candidates.slice(1).forEach((lines) => {
    const score = scoreSectionLines(lines);
    if (score > bestScore) {
      bestScore = score;
      best = lines;
    }
  });
  return best;
}

export function chooseBestSectionLinesWithContext(
  candidates: string[][],
  fallbackLines: string[],
  ctx: Config
): string[] {
  if (!candidates.length) return fallbackLines;
  let best = candidates[0];
  let bestScore = scoreSectionLinesWithContext(best, ctx);
  candidates.slice(1).forEach((lines) => {
    const score = scoreSectionLinesWithContext(lines, ctx);
    if (score > bestScore) {
      bestScore = score;
      best = lines;
    }
  });
  return best;
}

export function generateSectionLocal(section: Section, ctx: Config, rng: () => number, blueprint?: SongBlueprint): string[] {
  if (/^verse/i.test(section.name)) {
    return generateVerseLines(section.lines, ctx, rng, blueprint, section.name);
  }
  return generateLines(section.lines, ctx, rng, blueprint, section.name);
}

export function normalizeLine(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

export function isNonHumanLine(line: string, stats: { duplicates: Record<string, number> }): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  const normalized = normalizeLine(trimmed);
  if (stats && stats.duplicates[normalized] > 1) return true;
  if (/\([^)]*\)\s*$/.test(trimmed)) return true;
  const lower = trimmed.toLowerCase();
  const starters = ["i move with", "we carve out", "this city feels", "i write in", "we hold that", "i breathe in"];
  if (starters.some((starter) => lower.startsWith(starter))) return true;
  if ((trimmed.match(/,/g) || []).length >= 2 && lower.includes(" i ") === false) return true;
  return false;
}

export function humanizeTemplateLine(line: string): string {
  let cleaned = line.replace(/\s*\([^)]*\)\s*$/, "").trim();
  const match = cleaned.match(/^(.*?),\s*(.*?),\s*(.*)$/);
  if (!match) return cleaned;
  const part1 = match[1].trim();
  const part2 = match[2].trim();
  const part3 = match[3].trim();
  const lower = part1.toLowerCase();
  const starters: Record<string, string[]> = {
    "i move with": ["I move in", "I move through", "I move along"],
    "we carve out": ["We carve a lane through", "We carve out space in", "We carve a path through"],
    "this city feels": ["The city feels", "This town feels", "The streets feel"],
    "i write in": ["I write from", "I write through", "I write out of"],
    "we hold that": ["We hold", "We keep", "We carry"],
    "i breathe in": ["I breathe through", "I breathe in", "I breathe out"]
  };
  let starterKey = "";
  Object.keys(starters).forEach((starter) => {
    if (lower.startsWith(starter)) starterKey = starter;
  });
  let anchor = part1;
  let remainder = "";
  if (starterKey) {
    remainder = part1.slice(starterKey.length).trim();
    const variants: string[] = starters[starterKey] ? starters[starterKey] : [part1];
    const variantIndex = hashString(cleaned + "anchor") % variants.length;
    anchor = variants[variantIndex];
  }

  const patterns = [
    (a: string, r: string, i: string, e: string) => a + " " + r + " - " + i + ", " + e,
    (a: string, r: string, i: string, e: string) => a + " " + i + "; " + r + ", " + e,
    (a: string, r: string, i: string, e: string) => a + " " + r + " and " + i + ", " + e,
    (a: string, r: string, i: string, e: string) => a + " " + r + "; " + i + " as " + e,
    (a: string, r: string, i: string, e: string) => a + " " + i + ", " + r + ", " + e
  ];
  const idx = hashString(cleaned + "pattern") % patterns.length;
  const rhymeChunk = remainder ? remainder : part1;
  return patterns[idx](anchor, rhymeChunk, part2, part3).replace(/\s{2,}/g, " ").trim();
}

export function fixFillersInVerses(lines: string[]): string[] {
  const fillers = [
    "uh", "uhh", "um", "umm", "ah", "ahh", "ay", "ayy", "aye",
    "yeah", "yah", "yuh", "yo", "huh", "hey", "ha", "woo", "ooh", "oohh", "mm", "mmm"
  ];
  const fillerGroup = fillers.map((w) => w.replace(/[-/\\^$*+?.()|[\\]{}]/g, "\\$&")).join("|");
  const leadPattern = new RegExp("^(?:\\s*(?:" + fillerGroup + ")(?:[\\s,.-]+|$))+", "i");
  const tailPattern = new RegExp("(?:[\\s,.-]+(?:" + fillerGroup + "))+\\s*$", "i");
  const bracketPattern = new RegExp("\\((?:" + fillerGroup + ")(?:\\s+(?:" + fillerGroup + "))*\\)", "ig");
  const bracketSquarePattern = new RegExp("\\[(?:" + fillerGroup + ")(?:\\s+(?:" + fillerGroup + "))*\\]", "ig");
  const innerPattern = new RegExp("\\b(?:" + fillerGroup + ")\\b", "ig");
  return lines.map((line) => {
    let updated = line;
    updated = updated.replace(bracketPattern, "").replace(bracketSquarePattern, "");
    updated = updated.replace(leadPattern, "");
    updated = updated.replace(tailPattern, "");
    updated = updated.replace(innerPattern, "");
    updated = updated.replace(/\s{2,}/g, " ").trim();
    return updated || line;
  });
}

export function fixNonHumanLines(lines: string[]): string[] {
  const stats: { duplicates: Record<string, number> } = { duplicates: {} };
  lines.forEach((line) => {
    const key = normalizeLine(line);
    if (!key) return;
    stats.duplicates[key] = (stats.duplicates[key] || 0) + 1;
  });
  return lines.map((line) => (isNonHumanLine(line, stats) ? humanizeTemplateLine(line) : line));
}

export function applySunoTags(lines: string[]): string[] {
  const seed = hashString(lines.join("|"));
  const rng = mulberry32(seed);
  const out: string[] = [];
  let lineCount = 0;
  lines.forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed) {
      out.push(line);
      return;
    }
    const isSection = /^\[.*\]$/.test(trimmed);
    if (isSection) {
      out.push(line);
      out.push("[SFX: " + pick(SUNO_SFX, rng) + "]");
      lineCount = 0;
      return;
    }
    if (/\[ADLIB:/i.test(line)) {
      out.push(line);
      return;
    }
    lineCount += 1;
    const decorated = (lineCount % 2 === 0)
      ? line + " [ADLIB: " + pick(SUNO_ADLIBS, rng) + "]"
      : line;
    out.push(decorated);
  });
  return out;
}

export function sanitizeGeneratedLine(line: string, ctx: Config): string {
  const trimmed = String(line || "").trim();
  if (!trimmed) return line;
  if (/^\[.*\]$/.test(trimmed)) return line;
  if (/^(setup:|punch:)/i.test(trimmed)) return line;
  let cleaned = scrubLine(trimmed, ctx);
  cleaned = replacePlaceholderTokens(cleaned, ctx.lane === "battle" ? "clown" : "fool");
  if (ctx.lane === "battle") {
    cleaned = sanitizeBattleAggression(cleaned);
  }
  if (ctx.cornyFilter && shouldRejectLine(cleaned, ctx)) {
    cleaned = scrubLine(humanizeTemplateLine(cleaned), ctx);
    cleaned = replacePlaceholderTokens(cleaned, ctx.lane === "battle" ? "clown" : "fool");
    if (ctx.lane === "battle") cleaned = sanitizeBattleAggression(cleaned);
  }
  return cleaned;
}

export function sanitizeGeneratedLinesArray(lines: string[], ctx: Config): string[] {
  return lines.map((line) => sanitizeGeneratedLine(line, ctx));
}

export function sanitizeGeneratedText(text: string, ctx: Config): string {
  const lines = String(text || "").split("\n");
  return lines.map((line) => sanitizeGeneratedLine(line, ctx)).join("\n").trim();
}

function sentenceCase(text: string): string {
  if (!text) return text;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function compactHookCue(text: string, fallback: string, maxWords = 2): string {
  const words = promptEchoTokens(text);
  if (words.length) return words.slice(0, maxWords).join(" ");
  const backup = promptEchoTokens(fallback);
  if (backup.length) return backup.slice(0, maxWords).join(" ");
  return normalizeLine(fallback).split(/\s+/).filter(Boolean).slice(0, maxWords).join(" ");
}

function uniqueCuePool(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  items.forEach((item) => {
    const trimmed = item.trim();
    const key = normalizeLine(trimmed);
    if (!trimmed || !key || seen.has(key)) return;
    seen.add(key);
    out.push(trimmed);
  });
  return out;
}

export function localGenerateHook(hookCtx: HookContext, ctx: Config, blueprint?: SongBlueprint): string {
  const base = hookCtx.theme || blueprint?.hookAnchor || ctx.prompt || "confidence";
  const anchor = blueprint?.hookAnchor || base;
  const keywords = hookCtx.keywords
    ? hookCtx.keywords.split(",").map((w) => w.trim()).filter(Boolean)
    : [];
  const bars = hookCtx.bars;
  const seed = hashString([base, anchor, bars, ctx.lane, hookCtx.mood, hookCtx.callResponse ? "call" : "straight"].join("|"));
  const rng = mulberry32(seed);
  const anchorCue = compactHookCue(anchor, base, ctx.lane === "hit" ? 3 : 2);
  const fallbackCue = compactHookCue(base, anchorCue || base, 2) || anchorCue || "pressure";
  const cuePool = uniqueCuePool([anchorCue, fallbackCue, ...keywords, ...(blueprint?.phraseBank || [])]).slice(0, 6);
  const scenes = ctx.lane === "hit"
    ? ["when the whole room lifts", "when the drums come in", "when the chorus hits", "with the lights still high"]
    : ctx.lane === "battle"
      ? ["when the front row locks in", "when the whole crowd shifts", "when the room goes still", "under cold lights"]
      : ["while the front steps breathe", "by the corner store", "under the kitchen light", "when the bus stop hums", "before the day shift"];
  const evenTemplates = ctx.lane === "hit"
    ? [
        (cue: string, scene: string) => "I bring " + cue + " back " + scene,
        (cue: string, scene: string) => "They say " + cue + " louder " + scene,
        (cue: string, scene: string) => sentenceCase(cue) + " comes alive " + scene
      ]
    : ctx.lane === "battle"
      ? [
          (cue: string, scene: string) => "You hear " + cue + " direct " + scene,
          (cue: string, scene: string) => "I hold " + cue + " steady " + scene,
          (cue: string, scene: string) => sentenceCase(cue) + " lands clean " + scene
        ]
      : [
          (cue: string, scene: string) => "I keep " + cue + " tucked " + scene,
          (cue: string, scene: string) => sentenceCase(cue) + " rides with me " + scene,
          (cue: string, scene: string) => "I carry " + cue + " quiet " + scene
        ];
  const oddTemplates = ctx.lane === "hit"
    ? [
        (cue: string, scene: string) => "I keep " + cue + " in the air " + scene,
        (cue: string, scene: string) => "The line comes back " + scene + " and they sing " + cue,
        (cue: string, scene: string) => "I let " + cue + " hang " + scene
      ]
    : ctx.lane === "battle"
      ? [
          (cue: string, scene: string) => "Say it again " + scene + " and the whole crowd shifts",
          (cue: string, scene: string) => "I throw " + cue + " back " + scene,
          (cue: string, scene: string) => "You talk through the noise, I land " + cue + " " + scene
        ]
      : [
          (cue: string, scene: string) => "I let " + cue + " ride " + scene,
          (cue: string, scene: string) => "I keep " + cue + " close " + scene,
          (cue: string, scene: string) => sentenceCase(cue) + " stays with me " + scene
        ];
  const lines: string[] = [];
  for (let i = 0; i < bars; i += 1) {
    let line = "";
    let attempts = 0;
    do {
      const scene = pick(scenes, rng);
      const cue = cuePool.length ? cuePool[i % cuePool.length] : anchorCue || fallbackCue;
      const templatePool = hookCtx.callResponse
        ? (i % 2 === 0 ? evenTemplates : oddTemplates)
        : (i === 0 || i === bars - 1 ? evenTemplates : oddTemplates);
      line = pick(templatePool, rng)(cue, scene);
      attempts += 1;
    } while (shouldRejectLine(line, { ...ctx, prompt: base }) && attempts < 8);
    lines.push(scrubLine(line, ctx));
  }
  if (lines.length >= 2 && anchorCue) {
    lines[0] = scrubLine(evenTemplates[0](anchorCue, scenes[0]), ctx);
    if (ctx.lane === "hit") {
      lines[lines.length - 1] = scrubLine("I bring " + anchorCue + " back " + scenes[1 % scenes.length], ctx);
    }
  }
  return lines.join("\n");
}

export function localGeneratePunchlines(punchCtx: PunchContext, ctx: Config, blueprint?: SongBlueprint): string {
  const setupBars = punchCtx.setup === "short" ? 1 : punchCtx.setup === "long" ? 3 : 2;
  const keywords = punchCtx.keywords
    ? punchCtx.keywords.split(",").map((w) => w.trim()).filter(Boolean)
    : [];
  const topic = punchCtx.topic || ctx.prompt || "confidence under pressure";

  const setupPools = ctx.lane === "battle"
    ? [
        ["You talk in circles, I walk the line", "You sell the bluff, I check the sign", "You press the noise, I press the spine"],
        ["You reach for smoke, I hand you facts", "You crowd the stage, I close the gaps", "You chase the echo, I keep the map"],
        ["You swing too wide, I stand too still", "You flood the room, I trim the spill", "You sell the act, I test the skill"]
      ]
    : ctx.lane === "hit"
      ? [
          ["I lift the room when the chorus lands", "I keep it bright when the crowd expands", "I hit the cue and the whole thing stands"],
          ["I hold the hook and the hands go high", "I set the timing and touch the sky", "I keep it clean and the room replies"],
          ["I keep the phrase where the crowd can ride", "I shape the turn and the drums align", "I let it hit and the whole room shines"]
        ]
      : [
          ["I keep it calm when the room gets loud", "I move with focus when the pace gets wild", "I keep my footing when the crowd gets loud"],
          ["I carry the weight but the frame stays light", "I shoulder the pressure and still stay bright", "I stand in the storm and stay airtight"],
          ["I move through the fog with a clean intent", "I cut through the doubt with a sharp event", "I slide through the noise with a clear ascent"],
          ["They talk in circles, I walk the line", "They chase the rumor, I track the sign", "They spin the story, I press the spine"],
          ["I step in the ring with a measured grin", "I step in the room with a tempered win", "I step in the lane and I hold the rim"],
          ["I keep my hands steady, the clock still ticks", "I keep my stance heavy, the drop still hits", "I keep the pace steady, the lock still clicks"]
        ];
  const midBars = [
    "Topic in my head, " + topic.toLowerCase() + " in my breath",
    "I frame the moment, then I sharpen the edge",
    "Every line tight, no wasted steps",
    "I set the angle, then I set the bet",
    "I let it simmer, then I let it snap"
  ];
  const punchPools = ctx.lane === "battle"
    ? [
        "You talk for the room, but the room chose me instead",
        "Your angle folds flat when I answer it direct",
        "You swing for the noise, I land right on the point",
        "You came for smoke, I left you boxed in by facts",
        "You wanted a clash, I made it a lesson in timing",
        "Your whole claim thins out when the crowd hears the rebuttal"
      ]
    : ctx.lane === "hit"
      ? [
          "The hook comes back and the whole room says it louder",
          "I leave one line hanging in the room like a signal flare",
          "The phrase lands clean and the whole floor catches time",
          "I make the last word stick till the next beat drops"
        ]
      : [
          "I cut through the noise like a precision strike",
          "My aim so clean it leaves no trace behind",
          "The pressure don't bend me, it polishes the edge",
          "I leave a clean mark where the doubt used to live",
          "They swing on the air while I land on the point",
          "I carve the lane, then I glide through the gap"
        ];

  const output: string[] = [];
  for (let i = 0; i < punchCtx.count; i += 1) {
    output.push("Setup:");
    for (let bar = 0; bar < setupBars; bar += 1) {
      if (bar === 0) {
        output.push(scrubLine(setupPools[i % setupPools.length][bar % 3], ctx));
      } else if (bar === setupBars - 1 && keywords.length) {
        const kw = keywords[i % keywords.length];
        output.push(scrubLine("I lace it with " + kw + " and keep the tempo tight", ctx));
      } else {
        const cue = phraseCue(blueprint, i + bar);
        const mid = cue ? midBars[bar % midBars.length] + ", " + cue : midBars[bar % midBars.length];
        output.push(scrubLine(mid, ctx));
      }
    }
    output.push("Punch:");
    output.push(scrubLine(punchPools[i % punchPools.length], ctx));
    if (i < punchCtx.count - 1) output.push("");
  }
  return output.join("\n");
}

export function localPolishLine(line: string, ctx: Config, rhymeCount: number): string {
  if (!line.trim()) return line;
  let updated = line.trim();
  if (isNonHumanLine(updated, { duplicates: {} })) {
    updated = humanizeTemplateLine(updated);
  }
  const intensity = Number(ctx.sliders.polishIntensity || 60);
  if (intensity >= 30) {
    updated = replaceAICliches(updated, intensity);
  }
  const genreId = ctx.genre || "general";
  if (genreId !== "general" && intensity >= 35 && countContentWords(updated) >= 3) {
    updated = updated.replace(/\s+$/g, "") + ", " + pickToken(GENRE_TOKENS[genreId] || GENRE_TOKENS.general, updated + "genre");
  }
  const energyToken = pickToken(ENERGY_TOKENS[ctx.energy] || ENERGY_TOKENS.focused, updated + "energy");
  if (energyToken && intensity >= 45 && countContentWords(updated) >= 3) {
    updated = updated.replace(/\s+$/g, "") + " " + energyToken;
  }
  const gangsterMeter = Number(ctx.sliders.gangsterMeter || 0);
  if (gangsterMeter >= 40 && intensity >= 35 && countContentWords(updated) >= 3) {
    const gangBucket = densityBucket(gangsterMeter);
    const gangToken = pickToken(GANGSTER_TOKENS[gangBucket], updated + "gang");
    if (gangToken) {
      const joiner = gangsterMeter >= 70 ? ", " : " ";
      updated = updated.replace(/\s+$/g, "") + joiner + gangToken;
    }
  }
  if (shouldAddRhymeBoost(updated, ctx)) {
    if (rhymeCount >= 3) {
      updated = updated.replace(/\s+$/g, "") + " - " + pickToken(LINE_RHYME_BOOST, updated + "r3");
    } else if (rhymeCount === 2) {
      updated = updated.replace(/\s+$/g, "") + " / " + pickToken(LINE_RHYME_BOOST, updated + "r2");
    }
  }
  if (ctx.cornyFilter && isCorny(updated)) {
    updated = updated.replace(/on my grind/ig, "locked in").replace(/from the bottom/ig, "from the root");
  }
  updated = scrubLine(updated, ctx);
  return updated.trim();
}

export function buildDuplicateStats(lines: string[]) {
  const stats: { duplicates: Record<string, number> } = { duplicates: {} };
  lines.forEach((line) => {
    const key = normalizeLine(line);
    if (!key) return;
    stats.duplicates[key] = (stats.duplicates[key] || 0) + 1;
  });
  return stats;
}

export function buildSyllableGroupInfo(lines: string[], ctx: Config) {
  const info: Record<number, { count: number; target: number }> = {};
  const editable: number[] = [];
  lines.forEach((line, idx) => {
    if (!line || /^\[.*\]$/.test(line.trim())) return;
    if (!line.trim()) return;
    editable.push(idx);
  });
  const rapTokens = parseRapMap(ctx.rapMap);
  if (rapTokens.length) {
    editable.forEach((idx, order) => {
      const token = rapTokens[order % rapTokens.length];
      const count = estimateLineSyllables(lines[idx] || "");
      info[idx] = { count, target: token.syllables };
    });
    return info;
  }
  for (let i = 0; i < editable.length; i += 4) {
    const group = editable.slice(i, i + 4);
    if (!group.length) continue;
    const firstLine = lines[group[0]] || "";
    const target = ctx.syllableTarget && ctx.syllableTarget.enabled
      ? ctx.syllableTarget.count
      : estimateLineSyllables(firstLine) || 12;
    group.forEach((idx) => {
      const count = estimateLineSyllables(lines[idx] || "");
      info[idx] = { count, target };
    });
  }
  return info;
}

export function getLineDiagnostics(line: string, idx: number, ctx: Config, stats: { duplicates: Record<string, number> }, syllableInfo: Record<number, { count: number; target: number }>) {
  const diagnostics: { type: "bad" | "warn" | "ok"; label: string }[] = [];
  if (!line || /^\[.*\]$/.test(line.trim())) return diagnostics;
  if (ctx.cornyFilter && isCorny(line)) diagnostics.push({ type: "bad", label: "Corny phrase" });
  if (isAIClicheLine(line)) diagnostics.push({ type: "bad", label: "AI cliche" });
  if (isGenericLine(line)) diagnostics.push({ type: "bad", label: "Generic phrasing" });
  if (isRhymeStackLine(line)) diagnostics.push({ type: "warn", label: "Rhyme list (no link)" });
  if (ctx.originalityGuard && isLineTooSimilar(line, ctx.originalityThreshold)) {
    diagnostics.push({ type: "bad", label: "Too similar to reference" });
  }
  if (isNonHumanLine(line, stats)) diagnostics.push({ type: "warn", label: "Templated line" });
  const normalized = normalizeLine(line);
  if (normalized && stats.duplicates[normalized] > 1) diagnostics.push({ type: "warn", label: "Duplicate line" });
  if (!lineHasGroundedDetail(line)) diagnostics.push({ type: "warn", label: "Needs concrete detail" });
  const syllable = syllableInfo[idx];
  if (syllable) {
    const diff = Math.abs(syllable.count - syllable.target);
    diagnostics.push({
      type: diff > 1 ? "warn" : "ok",
      label: "Syllables " + syllable.count + "/" + syllable.target
    });
  }
  return diagnostics;
}
