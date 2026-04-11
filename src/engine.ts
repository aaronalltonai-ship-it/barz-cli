import { Config, HookContext, PunchContext } from "./types";
import { isLineTooSimilar } from "./reference-guard";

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
  "cold gold", "bright night", "fast past", "clean dream", "stone tone", "flare stare"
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
  return false;
}

export function shouldRejectLine(line: string, ctx: Config): boolean {
  if (!ctx.cornyFilter) return false;
  return isCorny(line) || isAIClicheLine(line) || isGenericLine(line);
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

function countContentWords(line: string): number {
  const words = normalizeLine(line).split(/\s+/).filter(Boolean);
  return words.filter((word) => !STOPWORDS.has(word)).length;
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
  if (ctx.cornyFilter && (isGenericLine(updated) || isAIClicheLine(updated))) {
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
  updated = maybeAddIdiom(updated, ctx, updated + "idiom");
  updated = maybeAddHomophone(updated, ctx, updated + "homo");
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

export function generateLines(count: number, ctx: Config, rng: () => number): string[] {
  const starters = [
    "I step off the curb with", "We count it careful with", "This block feels",
    "I sketch the margin with", "We hold the pace with", "I keep receipts with"
  ];
  const enders = [
    "by the back steps", "before the day shift", "through the loud calm",
    "with the door still cracked", "when the bus hissed", "under porch light"
  ];
  const rhymePhrases = {
    low: ["slow roll", "soft tone", "low road", "still feel"],
    mid: ["cold gold", "bright night", "fast past", "clean dream"],
    high: ["clock lock pop", "stone tone grown", "flare stare prayer", "lines shine spine"]
  };
  const imageryPhrases = {
    low: ["bus stop", "quiet corner", "late bus"],
    mid: ["porch light", "corner store", "parking lot"],
    high: ["front steps", "stairwell hush", "back alley rain"]
  };

  const rhymeBucket = densityBucket(ctx.sliders.rhymeDensity);
  const imageryBucket = densityBucket(ctx.sliders.imageryIntensity);
  const gangsterBucket = densityBucket(ctx.sliders.gangsterMeter || 0);
  const lines: string[] = [];
  for (let i = 0; i < count; i += 1) {
    let line = "";
    let attempts = 0;
    do {
      const anchor = pick(starters, rng);
      const rhyme = pick(rhymePhrases[rhymeBucket], rng);
      const image = pick(imageryPhrases[imageryBucket], rng);
      const ending = pick(enders, rng);
      const promptTag = (i % 4 === 0 && ctx.prompt) ? " (" + ctx.prompt + ")" : "";
      const gang = ctx.sliders.gangsterMeter >= 40 ? pick(GANGSTER_TOKENS[gangsterBucket], rng) : "";
      const gangClause = gang ? (ctx.sliders.gangsterMeter >= 70 ? ", " + gang : " " + gang) : "";
      line = anchor + " " + rhyme + ", " + image + ", " + ending + gangClause + promptTag;
      attempts += 1;
    } while (shouldRejectLine(line, ctx) && attempts < 8);
    if (ctx.syllableTarget && ctx.syllableTarget.enabled) {
      line = adjustLineToSyllables(line, ctx.syllableTarget.count, rng);
    }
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

export function generateVerseLines(count: number, ctx: Config, rng: () => number): string[] {
  const setupStarters = [
    "I check the lock with", "I read the receipts with", "I set my pace with", "I keep the quiet with"
  ];
  const detailStarters = [
    "Porch light hits", "Floorboards hum with", "The corner store knows", "My pockets carry", "The handrail keeps"
  ];
  const punchStarters = ["That's why I", "So when it hits, I", "That's how I", "So every time, I"];
  const enders = [
    "by the front steps", "by the kitchen sink", "over the fence",
    "before the day shift", "when the bus hissed", "under porch light"
  ];
  const rhymePhrases = {
    low: ["slow roll", "soft tone", "low road", "still feel"],
    mid: ["cold gold", "bright night", "fast past", "clean dream"],
    high: ["clock lock pop", "stone tone grown", "flare stare prayer", "lines shine spine"]
  };
  const imageryPhrases = {
    low: ["bus pass", "door chain", "front steps", "kitchen clock"],
    mid: ["corner store", "laundry line", "parking lot", "stairwell", "handrail"],
    high: ["back alley rain", "garage light", "side street wind", "storm drain", "back stair"]
  };

  const template = buildVerseTemplate(count);
  const rhymeBucket = densityBucket(ctx.sliders.rhymeDensity);
  const imageryBucket = densityBucket(ctx.sliders.imageryIntensity);
  const gangsterBucket = densityBucket(ctx.sliders.gangsterMeter || 0);
  const lines: string[] = [];
  template.forEach((slot, i) => {
    let line = "";
    let attempts = 0;
    do {
      const rhyme = pick(rhymePhrases[rhymeBucket], rng);
      const image = pick(imageryPhrases[imageryBucket], rng);
      const ending = pick(enders, rng);
      const promptTag = (i % 4 === 0 && ctx.prompt) ? " (" + ctx.prompt + ")" : "";
      if (slot === "setup") {
        line = pick(setupStarters, rng) + " " + rhyme + ", " + image + ", " + ending + promptTag;
      } else if (slot === "detail") {
        line = pick(detailStarters, rng) + " " + image + ", " + rhyme + ", " + ending + promptTag;
      } else {
        line = pick(punchStarters, rng) + " " + rhyme + ", " + image + ", " + ending + promptTag;
      }
      if (ctx.sliders.gangsterMeter >= 40) {
        const gang = pick(GANGSTER_TOKENS[gangsterBucket], rng);
        if (gang) {
          line = line.replace(/\s+$/g, "") + (ctx.sliders.gangsterMeter >= 70 ? ", " : " ") + gang;
        }
      }
      attempts += 1;
    } while (shouldRejectLine(line, ctx) && attempts < 8);
    lines.push(scrubLine(line, ctx));
  });
  return enforceVerseSyllableGroups(lines, ctx, rng);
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

export function buildPrompt(ctx: Config, techniques: string[] = []): string {
  const structureText = ctx.structure.split("-").join(" / ");
  const focus = techniques.length ? techniques.join(", ") : "None selected";
  return "Write a full rap song with this structure: " + structureText + ".\n\n" +
    "Prompt: " + (ctx.prompt || "(no prompt provided)") + "\n" +
    "Perspective: " + ctx.perspective + "\n" +
    "Energy: " + ctx.energy + "\n\n" +
    styleAnchorLine(ctx) +
    formatGenreInline(ctx) +
    "Lyricism focus: " + focus + "\n\n" +
    "Verse template: Setup / Detail / Detail / Punch (repeat).\n\n" +
    "Syllable rule: keep each 4-line block at the same syllable count.\n\n" +
    (ctx.syllableTarget.enabled ? "Target syllables per line: " + ctx.syllableTarget.count + ".\n\n" : "") +
    "Constraints:\n" +
    "- Avoid repeating the same line template.\n" +
    "- Keep imagery and phrasing varied across verses.\n" +
    "- Never quote or closely paraphrase any existing lyrics.\n" +
    (ctx.explicit ? "- Explicit language allowed, but replace any slur with [SLUR].\n" : "- Keep language clean.\n") +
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
    "- Never quote or closely paraphrase any existing lyrics.\n" +
    (ctx.cornyFilter ? "- Avoid corny or cliche lines.\n" : "") +
    "\n" +
    "Output a title, then sections labeled [Verse 1], [Hook], etc.";
}

export function buildSectionPrompt(section: Section, ctx: Config): string {
  const name = section.name;
  const lines = section.lines;
  const template = /^verse/i.test(name) ? "Use the verse template: Setup / Detail / Detail / Punch (repeat)." : "";
  const syllable = ctx.syllableTarget && ctx.syllableTarget.enabled
    ? "Target " + ctx.syllableTarget.count + " syllables per line. Keep each 4-line block at the same syllable count."
    : "Keep each 4-line block at the same syllable count.";
  const corny = ctx.cornyFilter ? "Avoid corny or cliche lines." : "";
  const explicit = ctx.explicit ? "Explicit language allowed, but replace any slur with [SLUR]." : "Keep language clean.";
  const gangster = "Gangster meter: " + ctx.sliders.gangsterMeter + ". ";
  return "Write only the lines for [" + name + "]. " +
    "Total lines: " + lines + ". " +
    "Perspective: " + ctx.perspective + ". Energy: " + ctx.energy + ". " +
    "Prompt: " + (ctx.prompt || "(no prompt provided)") + ". " +
    styleAnchorInline(ctx) +
    formatGenreInline(ctx) + gangster +
    template + " " + syllable + " " + corny + " " + explicit + " " +
    "Never quote or closely paraphrase any existing lyrics. " +
    "Avoid AI-ish cliches (neon, chrome, city lights, midnight, haze, pulse). " +
    "Return only the lines, one per line. No labels, no numbering.";
}

export function buildHookPrompt(hookCtx: HookContext, ctx: Config): string {
  return "Write a rap hook (" + hookCtx.bars + " bars). " +
    "Theme: " + (hookCtx.theme || ctx.prompt || "confidence") + ". " +
    "Mood: " + hookCtx.mood + ". " +
    styleAnchorInline(ctx) +
    formatGenreInline(ctx) +
    "Gangster meter: " + ctx.sliders.gangsterMeter + ". " +
    (hookCtx.callResponse ? "Use call-and-response phrasing. " : "") +
    (hookCtx.keywords ? "Keywords: " + hookCtx.keywords + ". " : "") +
    (ctx.explicit ? "Explicit language allowed, but replace any slur with [SLUR]. " : "Keep language clean. ") +
    "Never quote or closely paraphrase any existing lyrics. " +
    "Avoid AI-ish cliches (neon, chrome, city lights, midnight, haze, pulse). " +
    "Return only the hook lines, one per line. No labels.";
}

export function buildPunchPrompt(punchCtx: PunchContext, ctx: Config): string {
  const setupLines = punchCtx.setup === "short" ? 1 : punchCtx.setup === "long" ? 3 : 2;
  return "Write " + punchCtx.count + " punchline setups. " +
    "Topic: " + (punchCtx.topic || ctx.prompt || "confidence") + ". " +
    "Angle: " + punchCtx.angle + ". Tone: " + punchCtx.tone + ". " +
    styleAnchorInline(ctx) +
    formatGenreInline(ctx) +
    "Gangster meter: " + ctx.sliders.gangsterMeter + ". " +
    "Setup length: " + setupLines + " bars (each line = one bar). Punchline = 1 bar. " +
    (punchCtx.keywords ? "Keywords: " + punchCtx.keywords + ". " : "") +
    (ctx.explicit ? "Explicit language allowed, but replace any slur with [SLUR]. " : "Keep language clean. ") +
    "Never quote or closely paraphrase any existing lyrics. " +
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
  for (const line of lines) {
    if (!line || /^\[.*\]$/.test(line.trim())) continue;
    if (ctx.cornyFilter && isCorny(line)) score -= 1.8;
    if (isAIClicheLine(line)) score -= 1.8;
    if (isGenericLine(line)) score -= 1.2;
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

export function generateSectionLocal(section: Section, ctx: Config, rng: () => number): string[] {
  if (/^verse/i.test(section.name)) {
    return generateVerseLines(section.lines, ctx, rng);
  }
  return generateLines(section.lines, ctx, rng);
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
  if (ctx.cornyFilter && shouldRejectLine(cleaned, ctx)) {
    cleaned = scrubLine(humanizeTemplateLine(cleaned), ctx);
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

export function localGenerateHook(hookCtx: HookContext, ctx: Config): string {
  const base = hookCtx.theme || ctx.prompt || "confidence";
  const keywords = hookCtx.keywords
    ? hookCtx.keywords.split(",").map((w) => w.trim()).filter(Boolean)
    : [];
  const bars = hookCtx.bars;
  const hookEnders = ["on the front steps", "by the corner store", "under the kitchen light", "at the bus stop", "by the back steps", "before the day shift"];
  const callEnders = ["on the front steps", "by the corner store", "under the kitchen light"];
  const responseEnders = ["by the back steps", "at the bus stop", "before the day shift"];
  const lines: string[] = [];
  for (let i = 0; i < bars; i += 1) {
    const kw = keywords.length ? keywords[i % keywords.length] : "";
    const kwPrefix = kw ? kw + " " : "";
    if (hookCtx.callResponse) {
      const ender = (i % 2 === 0) ? callEnders[i % callEnders.length] : responseEnders[i % responseEnders.length];
      lines.push(scrubLine(kwPrefix + base + " " + ender, ctx));
    } else {
      lines.push(scrubLine(kwPrefix + base + " " + hookEnders[i % hookEnders.length], ctx));
    }
  }
  return lines.join("\n");
}

export function localGeneratePunchlines(punchCtx: PunchContext, ctx: Config): string {
  const setupBars = punchCtx.setup === "short" ? 1 : punchCtx.setup === "long" ? 3 : 2;
  const keywords = punchCtx.keywords
    ? punchCtx.keywords.split(",").map((w) => w.trim()).filter(Boolean)
    : [];
  const topic = punchCtx.topic || ctx.prompt || "confidence under pressure";

  const setupPools = [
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
  const punchPools = [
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
        output.push(scrubLine(midBars[bar % midBars.length], ctx));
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
