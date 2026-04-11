import { estimateMessageTokens, estimateTokens, TokenUsage } from "./token-meter";
import { ensureEntitled } from "./license";

type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type GroqUsage = TokenUsage;

export type GroqRequestOptions = {
  temperature?: number;
  maxCompletionTokens?: number;
  topP?: number;
  reasoningFormat?: "parsed" | "raw" | "hidden";
  includeReasoning?: boolean;
  reasoningEffort?: "none" | "default" | "low" | "medium" | "high";
};

function buildRequestBody(messages: ChatMessage[], model: string, options?: GroqRequestOptions) {
  const temperature = typeof options?.temperature === "number" ? options.temperature : 0.7;
  const body: Record<string, any> = {
    model,
    messages,
    temperature
  };
  if (typeof options?.maxCompletionTokens === "number") {
    body.max_completion_tokens = options.maxCompletionTokens;
  }
  if (typeof options?.topP === "number") {
    body.top_p = options.topP;
  }
  if (options?.reasoningFormat && typeof options?.includeReasoning === "boolean") {
    throw new Error("include_reasoning cannot be used with reasoning_format.");
  }
  if (options?.reasoningFormat) {
    body.reasoning_format = options.reasoningFormat;
  }
  if (typeof options?.includeReasoning === "boolean") {
    body.include_reasoning = options.includeReasoning;
  }
  if (options?.reasoningEffort) {
    body.reasoning_effort = options.reasoningEffort;
  }
  return body;
}

export async function groqChat(messages: ChatMessage[], model: string, options?: GroqRequestOptions): Promise<string> {
  const result = await groqChatWithUsage(messages, model, options);
  return result.text;
}

export async function groqChatWithUsage(
  messages: ChatMessage[],
  model: string,
  options?: GroqRequestOptions
): Promise<{ text: string; usage: GroqUsage }> {
  await ensureEntitled("groq-chat");
  const baseUrl = process.env.BARZ_AI_BASE_URL
    || process.env.ACLI_AI_BASE_URL
    || process.env.GROQ_API_BASE_URL
    || "https://api.groq.com/openai/v1";
  const apiKey = process.env.BARZ_AI_API_KEY || process.env.GROQ_API_KEY;
  const isGroq = /api\.groq\.com/i.test(baseUrl);
  if (!apiKey && isGroq) {
    throw new Error("GROQ_API_KEY is not set");
  }
  const headers: Record<string, string> = {
    "Content-Type": "application/json"
  };
  if (apiKey) headers.Authorization = "Bearer " + apiKey;
  const trimmed = baseUrl.replace(/\/+$/, "");
  const response = await fetch(trimmed + "/chat/completions", {
    method: "POST",
    headers,
    body: JSON.stringify(buildRequestBody(messages, model, options))
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const msg = data && data.error ? JSON.stringify(data.error) : "Groq chat failed";
    throw new Error(msg);
  }
  const reply = data && data.choices && data.choices[0] && data.choices[0].message
    ? data.choices[0].message.content
    : "";
  const text = String(reply || "").trim();
  const promptTokens = typeof data?.usage?.prompt_tokens === "number"
    ? data.usage.prompt_tokens
    : estimateMessageTokens(messages);
  const completionTokens = typeof data?.usage?.completion_tokens === "number"
    ? data.usage.completion_tokens
    : estimateTokens(text);
  const usage: GroqUsage = {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens
  };
  return { text, usage };
}
