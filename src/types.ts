export type Energy = "focused" | "intense" | "smooth" | "uplift";
export type Perspective =
  | "first"
  | "second"
  | "third"
  | "introspective"
  | "confessional"
  | "observational";
export type EngineMode = "barz" | "rapbots";
export type Lane = "hit" | "underground" | "battle";

export type Structure =
  | "v1-h-v2-h-v3-h"
  | "v1-v2-h-v3-h"
  | "v1-h-v2-bridge-h"
  | "v1-h-v2-h-outro";

export type HookContext = {
  theme: string;
  keywords: string;
  mood: string;
  bars: number;
  callResponse: boolean;
};

export type PunchContext = {
  topic: string;
  keywords: string;
  setup: "short" | "medium" | "long";
  count: number;
  angle: string;
  tone: string;
};

export type Sliders = {
  rhymeDensity: number;
  internalDensity: number;
  wordplayDensity: number;
  imageryIntensity: number;
  narrativeComplexity: number;
  polishIntensity: number;
  gangsterMeter: number;
  idiomIntensity: number;
  homophoneIntensity: number;
};

export type SyllableTarget = {
  enabled: boolean;
  count: number;
};

export type ReasoningControls = {
  format?: "parsed" | "raw" | "hidden";
  include?: boolean;
  effort?: "none" | "default" | "low" | "medium" | "high";
};

export type Config = {
  lane: Lane;
  prompt: string;
  energy: Energy;
  perspective: Perspective;
  genre: string;
  structure: Structure;
  engine: EngineMode;
  rapMap: string;
  explicit: boolean;
  cornyFilter: boolean;
  originalityGuard: boolean;
  originalityThreshold: number;
  syllableTarget: SyllableTarget;
  sliders: Sliders;
  styleSample: string;
  reasoning: ReasoningControls;
};
