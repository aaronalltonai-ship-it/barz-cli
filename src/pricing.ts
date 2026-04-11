export type ModelPricing = {
  promptPerMillion: number;
  completionPerMillion: number;
  currency: "USD";
  source: string;
  asOf: string;
};

const PRICING_AS_OF = "2026-04-09";
const SOURCE = "https://console.groq.com/docs/models";

function usd(promptPerMillion: number, completionPerMillion: number): ModelPricing {
  return {
    promptPerMillion,
    completionPerMillion,
    currency: "USD",
    source: SOURCE,
    asOf: PRICING_AS_OF
  };
}

const DEFAULT_PRICING: Record<string, ModelPricing> = {
  "llama-3.1-8b-instant": usd(0.05, 0.08),
  "llama-3.3-70b-versatile": usd(0.59, 0.79),
  "openai/gpt-oss-20b": usd(0.075, 0.3),
  "openai/gpt-oss-120b": usd(0.15, 0.6),
  "openai/gpt-oss-safeguard-20b": usd(0.075, 0.3),
  "gpt-oss-20b": usd(0.075, 0.3),
  "gpt-oss-120b": usd(0.15, 0.6),
  "gpt-oss-safeguard-20b": usd(0.075, 0.3),
  "openai-gpt-oss-20b": usd(0.075, 0.3),
  "openai-gpt-oss-120b": usd(0.15, 0.6),
  "openai-gpt-oss-safeguard-20b": usd(0.075, 0.3)
};

function parsePricingJson(): Record<string, ModelPricing> | null {
  const raw = process.env.BARZ_MODEL_PRICING_JSON;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed || null;
  } catch {
    return null;
  }
}

export function resolvePricingMap(): Record<string, ModelPricing> {
  const override = parsePricingJson();
  if (override) return { ...DEFAULT_PRICING, ...override };
  return { ...DEFAULT_PRICING };
}

export function priceForModel(model: string): ModelPricing | null {
  const pricing = resolvePricingMap();
  const key = String(model || "").toLowerCase();
  if (pricing[key]) return pricing[key];
  const normalized = key.replace(/[^a-z0-9.-]/g, "-");
  if (pricing[normalized]) return pricing[normalized];
  const tail = key.split("/").pop();
  if (tail && pricing[tail]) return pricing[tail];
  return null;
}
