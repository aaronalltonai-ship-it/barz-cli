import { Config, HookContext, PunchContext, Lane } from "./types";

export type SongBlueprint = {
  lane: Lane;
  titleConcept: string;
  hookAnchor: string;
  verseIntents: string[];
  tonalGuardrails: string[];
  phraseBank: string[];
};

const BLUEPRINT_STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "for", "from", "if", "in", "into", "is", "it", "its",
  "me", "my", "of", "on", "or", "our", "so", "the", "their", "them", "they", "this", "that", "to", "up", "we",
  "with", "you", "your"
]);

const LANE_KEYWORDS: Record<Lane, string[]> = {
  hit: ["radio", "catchy", "anthem", "club", "hook", "crossover", "mainstream", "singalong", "stadium", "big chorus"],
  underground: ["raw", "grimy", "grimey", "backpack", "underground", "dusty", "boom bap", "mixtape", "basement", "street poetry"],
  battle: ["battle", "diss", "smoke", "angles", "rebuttal", "opponent", "clash", "ring", "faceoff", "crowd reaction"]
};

export const LANE_DEFAULT_MULTI_PASS: Record<Lane, number> = {
  hit: 6,
  underground: 5,
  battle: 7
};

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function titleCase(text: string): string {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function extractPromptKeywords(prompt: string): string[] {
  const words = String(prompt || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((word) => word.trim())
    .filter(Boolean)
    .filter((word) => word.length >= 3)
    .filter((word) => !BLUEPRINT_STOPWORDS.has(word));
  const unique: string[] = [];
  words.forEach((word) => {
    if (!unique.includes(word)) unique.push(word);
  });
  return unique;
}

function summarizePrompt(prompt: string): string {
  const keywords = extractPromptKeywords(prompt);
  if (keywords.length) return keywords.slice(0, 4).join(" ");
  const cleaned = String(prompt || "").replace(/\s+/g, " ").trim();
  return cleaned || "high-stakes focus";
}

function buildPhraseBank(prompt: string, lane: Lane): string[] {
  const base = extractPromptKeywords(prompt);
  const lanePhrases: Record<Lane, string[]> = {
    hit: ["steady hands", "cold nerve", "clean timing", "main line"],
    underground: ["front steps", "bus pass", "cold hallway", "receipt paper", "night shift", "door chain"],
    battle: ["thin armor", "borrowed swagger", "cheap slogan", "front row stare", "bad footwork", "stage lights"]
  };
  const merged = [...base.slice(0, 4), ...lanePhrases[lane].slice(0, 4)];
  const unique: string[] = [];
  merged.forEach((item) => {
    const trimmed = item.trim();
    if (trimmed && !unique.includes(trimmed)) unique.push(trimmed);
  });
  return unique.slice(0, 6);
}

function buildHookAnchor(prompt: string, lane: Lane): string {
  const summary = summarizePrompt(prompt);
  const words = summary.split(/\s+/).filter(Boolean);
  const maxWords = lane === "hit" ? (words.length >= 4 ? 2 : 3) : 2;
  if (lane === "hit") return words.slice(0, maxWords).join(" ") || "pressure precision";
  if (lane === "battle") return words.slice(0, maxWords).join(" ") || "say it plain";
  return words.slice(0, maxWords).join(" ") || "cold focus";
}

function buildVerseIntents(summary: string, lane: Lane, verseCount: number): string[] {
  const intentsByLane: Record<Lane, string[]> = {
    hit: [
      "Open with a vivid setup around " + summary + " and aim straight at the hook.",
      "Lift the energy and widen the picture so the hook feels inevitable.",
      "Close with payoff, confidence, and a final quotable turn on " + summary + "."
    ],
    underground: [
      "Ground " + summary + " in concrete scenes, pressure, and exact detail.",
      "Deepen the texture with denser internals, sharper images, and lived-in specifics.",
      "Strip the language down to the rawest truth and leave one lasting image."
    ],
    battle: [
      "Open direct, frame the matchup, and establish control without filler.",
      "Stack angles, rebuttals, and direct-address lines around " + summary + ".",
      "Escalate to the cleanest finishing punches without threats or hateful language."
    ]
  };
  const base = intentsByLane[lane];
  const out: string[] = [];
  for (let i = 0; i < Math.max(1, verseCount); i += 1) {
    out.push(base[i] || base[base.length - 1]);
  }
  return out;
}

function buildGuardrails(lane: Lane): string[] {
  if (lane === "hit") {
    return [
      "Keep the hook instantly memorable and rhythmically clean.",
      "Use controlled repetition, not lazy duplication.",
      "Make the first and last lines quotable.",
      "Favor tactile verbs and details over arena commands."
    ];
  }
  if (lane === "battle") {
    return [
      "Use direct address, angle stacking, and crowd-response energy.",
      "Stay lyrical and aggressive without threats, hate, slurs, or placeholder tags.",
      "Favor clean rebuttals over generic violence.",
      "Avoid stock battle filler and generic status claims."
    ];
  }
  return [
    "Keep it specific, grounded, and internally musical.",
    "Favor concrete nouns and verbs over vague abstractions.",
    "Use minimal repetition and avoid shiny AI filler.",
    "Rotate the scene details instead of repeating the same prop every few lines."
  ];
}

export function normalizeLane(value?: string | null, fallback: Lane = "underground"): Lane {
  const lower = String(value || "").trim().toLowerCase();
  if (lower === "hit" || lower === "underground" || lower === "battle") return lower;
  return fallback;
}

export function detectLaneCue(text: string): Lane | null {
  const lower = String(text || "").toLowerCase();
  const matched = (lane: Lane) => LANE_KEYWORDS[lane].some((keyword) => lower.includes(keyword));
  if (matched("battle")) return "battle";
  if (matched("hit")) return "hit";
  if (matched("underground")) return "underground";
  return null;
}

export function laneStyleBrief(lane: Lane): string {
  if (lane === "hit") {
    return "Hook-first. Memorable anchor phrase. Simpler phrasing. Strong section cohesion. Quotable openers and closers. Controlled repetition.";
  }
  if (lane === "battle") {
    return "Direct address. Angle stacking. Clear setup and payoff. Crowd-response moments. Aggressive but non-violent and non-hateful language.";
  }
  return "Denser internals. Concrete nouns and verbs. Sharper scene detail. Less repetition. Higher originality pressure. Rougher texture.";
}

export function buildSongBlueprint(ctx: Config, sections: Array<{ name: string; lines: number }>): SongBlueprint {
  const lane = normalizeLane(ctx.lane);
  const summary = summarizePrompt(ctx.prompt);
  const verseCount = sections.filter((section) => /^verse/i.test(section.name)).length;
  const hookAnchor = buildHookAnchor(ctx.prompt, lane);
  return {
    lane,
    titleConcept: titleCase(hookAnchor || summary),
    hookAnchor,
    verseIntents: buildVerseIntents(summary, lane, verseCount),
    tonalGuardrails: buildGuardrails(lane),
    phraseBank: buildPhraseBank(ctx.prompt, lane)
  };
}

function assignSliders(target: Config["sliders"], patch: Partial<Config["sliders"]>) {
  Object.entries(patch).forEach(([key, value]) => {
    if (typeof value === "number") {
      target[key as keyof Config["sliders"]] = clamp(value, 0, 100);
    }
  });
}

export function applyLanePreset(
  config: Config,
  hook?: HookContext | null,
  punch?: PunchContext | null,
  laneValue?: Lane
) {
  const lane = normalizeLane(laneValue || config.lane);
  config.lane = lane;
  config.genre = config.genre || "hip hop";
  config.engine = "rapbots";
  config.cornyFilter = true;
  config.originalityGuard = true;
  config.syllableTarget.enabled = true;

  if (lane === "hit") {
    config.energy = "uplift";
    config.perspective = "first";
    config.structure = "v1-h-v2-h-v3-h";
    config.originalityThreshold = 0.66;
    config.syllableTarget.count = 10;
    assignSliders(config.sliders, {
      rhymeDensity: 68,
      internalDensity: 60,
      wordplayDensity: 62,
      imageryIntensity: 58,
      narrativeComplexity: 52,
      polishIntensity: 94,
      gangsterMeter: 28,
      idiomIntensity: 18,
      homophoneIntensity: 18
    });
    if (hook) {
      hook.mood = "uplift";
      hook.bars = 8;
      hook.callResponse = true;
    }
    if (punch) {
      punch.setup = "medium";
      punch.count = 4;
      punch.angle = "victory";
      punch.tone = "quotable";
    }
    return;
  }

  if (lane === "battle") {
    config.energy = "intense";
    config.perspective = "first";
    config.structure = "v1-h-v2-h-outro";
    config.originalityThreshold = 0.7;
    config.syllableTarget.count = 12;
    assignSliders(config.sliders, {
      rhymeDensity: 94,
      internalDensity: 90,
      wordplayDensity: 92,
      imageryIntensity: 56,
      narrativeComplexity: 46,
      polishIntensity: 91,
      gangsterMeter: 72,
      idiomIntensity: 22,
      homophoneIntensity: 34
    });
    if (hook) {
      hook.mood = "intense";
      hook.bars = 4;
      hook.callResponse = true;
    }
    if (punch) {
      punch.setup = "long";
      punch.count = 6;
      punch.angle = "expose weak spots";
      punch.tone = "surgical";
    }
    return;
  }

  config.energy = "intense";
  config.perspective = "introspective";
  config.structure = "v1-h-v2-h-outro";
  config.originalityThreshold = 0.64;
  config.syllableTarget.count = 12;
  assignSliders(config.sliders, {
    rhymeDensity: 86,
    internalDensity: 82,
    wordplayDensity: 84,
    imageryIntensity: 88,
    narrativeComplexity: 72,
    polishIntensity: 82,
    gangsterMeter: 52,
    idiomIntensity: 32,
    homophoneIntensity: 46
  });
  if (hook) {
    hook.mood = "intense";
    hook.bars = 8;
    hook.callResponse = false;
  }
  if (punch) {
    punch.setup = "long";
    punch.count = 5;
    punch.angle = "hunger";
    punch.tone = "sharp";
  }
}

export function buildLaneHookGuidance(lane: Lane, blueprint: SongBlueprint): string {
  if (lane === "hit") {
    return "Use the hook anchor '" + blueprint.hookAnchor + "' in 1 or 2 lines with controlled repetition. Keep the phrasing simple and sticky, but favor tactile confidence over crowd-command filler.";
  }
  if (lane === "battle") {
    return "Use the hook anchor '" + blueprint.hookAnchor + "' as a crowd-response pivot, but do not over-repeat it. Favor direct address and tension.";
  }
  return "Use the hook anchor '" + blueprint.hookAnchor + "' lightly. Favor texture, internal music, and concrete detail over radio-style repetition.";
}

export function buildLanePunchGuidance(lane: Lane): string {
  if (lane === "hit") return "Favor clean, quotable setups and bright payoff lines that still sound like rap, not slogans.";
  if (lane === "battle") return "Aim at an opponent with direct-address lines, angle stacking, and clean finishing punches. Expose posture, timing, weak logic, or fake confidence. No threats, no hate, no slurs, no placeholder tags, and no crown/king filler.";
  return "Favor layered wordplay, exact details, and sharper internal rhyme over generic bragging.";
}
