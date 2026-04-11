export type GroqModelInfo = {
  id: string;
  ownedBy?: string;
  contextWindow?: number;
  maxCompletionTokens?: number;
};

export async function groqListModels(): Promise<GroqModelInfo[]> {
  const { ensureEntitled } = await import("./license");
  await ensureEntitled("groq-models");
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    throw new Error("GROQ_API_KEY is not set");
  }
  const response = await fetch("https://api.groq.com/openai/v1/models", {
    method: "GET",
    headers: {
      "Authorization": "Bearer " + apiKey,
      "Content-Type": "application/json"
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const msg = data && data.error ? JSON.stringify(data.error) : "Groq models list failed";
    throw new Error(msg);
  }
  const list = Array.isArray(data?.data) ? data.data : [];
  return list
    .map((item: any) => ({
      id: String(item?.id || ""),
      ownedBy: item?.owned_by ? String(item.owned_by) : undefined,
      contextWindow: typeof item?.context_window === "number" ? item.context_window : undefined,
      maxCompletionTokens: typeof item?.max_completion_tokens === "number" ? item.max_completion_tokens : undefined
    }))
    .filter((item: GroqModelInfo) => item.id)
    .sort((a: GroqModelInfo, b: GroqModelInfo) => a.id.localeCompare(b.id));
}
