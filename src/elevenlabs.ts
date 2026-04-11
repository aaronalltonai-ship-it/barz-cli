import fs from "fs";
import path from "path";
import { ensureEntitled } from "./license";

type ElevenOptions = {
  voiceId?: string;
  model?: string;
  stability?: number;
  similarity?: number;
  style?: number;
  speakerBoost?: boolean;
};

const DEFAULT_VOICE_ID = process.env.ELEVENLABS_VOICE_ID || "EXAVITQu4vr4xnSDxMaL";
const DEFAULT_MODEL = process.env.ELEVENLABS_MODEL || "eleven_turbo_v2";

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export async function elevenSpeak(text: string, outPath: string, options: ElevenOptions = {}) {
  await ensureEntitled("elevenlabs-tts");
  const apiKey = process.env.ELEVENLABS_API_KEY || process.env.ELEVEN_API_KEY;
  if (!apiKey) {
    throw new Error("ELEVENLABS_API_KEY is not set");
  }
  if (!text.trim()) {
    throw new Error("No text provided for TTS");
  }
  const voiceId = options.voiceId || DEFAULT_VOICE_ID;
  const model = options.model || DEFAULT_MODEL;
  const payload = {
    text,
    model_id: model,
    voice_settings: {
      stability: typeof options.stability === "number" ? clamp(options.stability, 0, 1) : 0.45,
      similarity_boost: typeof options.similarity === "number" ? clamp(options.similarity, 0, 1) : 0.8,
      style: typeof options.style === "number" ? clamp(options.style, 0, 1) : 0.2,
      use_speaker_boost: typeof options.speakerBoost === "boolean" ? options.speakerBoost : true
    }
  };

  const response = await fetch("https://api.elevenlabs.io/v1/text-to-speech/" + voiceId, {
    method: "POST",
    headers: {
      "xi-api-key": apiKey,
      "Content-Type": "application/json",
      "Accept": "audio/mpeg"
    },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(errText || "ElevenLabs TTS failed");
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  const resolved = path.resolve(outPath);
  fs.writeFileSync(resolved, buffer);
  return resolved;
}
