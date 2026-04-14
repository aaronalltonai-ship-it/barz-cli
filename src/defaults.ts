import { Config, HookContext, PunchContext } from "./types";

export const DEFAULT_CONFIG: Config = {
  lane: "underground",
  prompt: "high-stakes focus, hunger, and clarity",
  energy: "intense",
  perspective: "introspective",
  genre: "hip hop",
  structure: "v1-h-v2-h-outro",
  engine: "rapbots",
  rapMap: "",
  explicit: true,
  cornyFilter: true,
  originalityGuard: true,
  originalityThreshold: 0.7,
  syllableTarget: { enabled: true, count: 12 },
  sliders: {
    rhymeDensity: 80,
    internalDensity: 70,
    wordplayDensity: 75,
    imageryIntensity: 70,
    narrativeComplexity: 60,
    polishIntensity: 85,
    gangsterMeter: 45,
    idiomIntensity: 40,
    homophoneIntensity: 40
  },
  styleSample: "",
  reasoning: {}
};

export const DEFAULT_HOOK: HookContext = {
  theme: "hungry confidence",
  keywords: "",
  mood: "intense",
  bars: 8,
  callResponse: false
};

export const DEFAULT_PUNCH: PunchContext = {
  topic: "pressure, discipline, and momentum",
  keywords: "",
  setup: "long",
  count: 5,
  angle: "hunger",
  tone: "sharp"
};

export const EXPORT_ROOT = "exports";
