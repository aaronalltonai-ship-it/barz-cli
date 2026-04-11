import fs from "fs";
import path from "path";
import { ensureEntitled } from "./license";

type WhisperOptions = {
  model?: string;
  language?: string;
  prompt?: string;
  temperature?: number;
};

const DEFAULT_WHISPER_MODEL = process.env.GROQ_WHISPER_MODEL || "whisper-large-v3";

function guessMime(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".wav") return "audio/wav";
  if (ext === ".mp3") return "audio/mpeg";
  if (ext === ".m4a") return "audio/mp4";
  if (ext === ".flac") return "audio/flac";
  if (ext === ".ogg") return "audio/ogg";
  if (ext === ".webm") return "audio/webm";
  if (ext === ".mp4") return "video/mp4";
  return "application/octet-stream";
}

export async function groqTranscribeAudio(filePath: string, options: WhisperOptions = {}): Promise<string> {
  await ensureEntitled("groq-whisper");
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    throw new Error("GROQ_API_KEY is not set");
  }
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error("Audio file not found: " + filePath);
  }
  const bytes = fs.readFileSync(resolved);
  const mime = guessMime(resolved);
  const form = new FormData();
  const blob = new Blob([bytes], { type: mime });
  form.append("file", blob, path.basename(resolved));
  form.append("model", options.model || DEFAULT_WHISPER_MODEL);
  form.append("response_format", "text");
  if (options.language) form.append("language", options.language);
  if (options.prompt) form.append("prompt", options.prompt);
  if (typeof options.temperature === "number") form.append("temperature", String(options.temperature));

  const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: {
      "Authorization": "Bearer " + apiKey
    },
    body: form
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(text || "Groq Whisper failed");
  }
  return String(text || "").trim();
}
