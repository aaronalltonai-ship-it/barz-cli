import { ModelPricing, priceForModel } from "./pricing";

export type TokenUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd?: number;
};

export type TokenStats = TokenUsage & {
  lastReset: string;
  costUsd: number;
};

export function createTokenStats(): TokenStats {
  return {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    lastReset: new Date().toISOString()
  };
}

export function estimateTokens(text: string): number {
  const len = String(text || "").length;
  return Math.max(1, Math.ceil(len / 4));
}

export function estimateMessageTokens(messages: Array<{ content: string }>): number {
  let total = 2;
  messages.forEach((msg) => {
    total += estimateTokens(msg.content) + 4;
  });
  return total;
}

export function mergeUsage(target: TokenUsage, usage: TokenUsage) {
  target.promptTokens += usage.promptTokens;
  target.completionTokens += usage.completionTokens;
  target.totalTokens += usage.totalTokens;
  if (typeof usage.costUsd === "number") {
    const base = typeof target.costUsd === "number" ? target.costUsd : 0;
    target.costUsd = base + usage.costUsd;
  }
}

export function addUsage(stats: TokenStats, usage: TokenUsage): TokenStats {
  mergeUsage(stats, usage);
  return stats;
}

export function inferContextLimit(model?: string): number {
  const env = process.env.BARZ_CONTEXT_LIMIT || "";
  const envNum = Number(env);
  if (!Number.isNaN(envNum) && envNum > 0) return envNum;
  const name = String(model || "").toLowerCase();
  const match = name.match(/(\d{2,3})k/);
  if (match && match[1]) {
    return Number(match[1]) * 1024;
  }
  return 8192;
}

export function getTokenBudget(): number {
  const env = process.env.BARZ_TOKEN_BUDGET || "";
  const envNum = Number(env);
  if (!Number.isNaN(envNum) && envNum > 0) return envNum;
  return 60000;
}

export function formatUsage(stats: TokenStats, budget: number): string {
  return stats.totalTokens + " / " + budget;
}

export function formatCost(costUsd: number): string {
  if (costUsd >= 1) return "$" + costUsd.toFixed(2);
  if (costUsd >= 0.01) return "$" + costUsd.toFixed(4);
  return "$" + costUsd.toFixed(6);
}

export function estimateCost(
  usage: TokenUsage,
  model: string
): { costUsd: number; pricing: ModelPricing | null } {
  const pricing = priceForModel(model);
  if (!pricing) {
    return { costUsd: 0, pricing: null };
  }
  const promptCost = (usage.promptTokens / 1_000_000) * pricing.promptPerMillion;
  const completionCost = (usage.completionTokens / 1_000_000) * pricing.completionPerMillion;
  return { costUsd: promptCost + completionCost, pricing };
}

export function checkBudget(stats: TokenStats, budget: number): { level: "ok" | "warn" | "danger"; message: string } {
  const ratio = budget ? stats.totalTokens / budget : 0;
  if (ratio >= 1) {
    return { level: "danger", message: "Token budget exceeded. Start a new project or reset." };
  }
  if (ratio >= 0.85) {
    return { level: "warn", message: "High token usage. Consider a new project soon." };
  }
  if (ratio >= 0.7) {
    return { level: "warn", message: "Token usage climbing." };
  }
  return { level: "ok", message: "" };
}

export function checkContext(usage: TokenUsage, limit: number): { level: "ok" | "warn" | "danger"; message: string } {
  const ratio = limit ? usage.totalTokens / limit : 0;
  if (ratio >= 1) {
    return { level: "danger", message: "Single request exceeded context limit." };
  }
  if (ratio >= 0.85) {
    return { level: "warn", message: "Request is near the context limit." };
  }
  if (ratio >= 0.7) {
    return { level: "warn", message: "Request is large for this model." };
  }
  return { level: "ok", message: "" };
}
