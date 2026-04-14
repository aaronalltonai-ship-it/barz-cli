import readline from "readline";
import type { Server as HttpServer } from "http";
import fs from "fs";
import path from "path";
import chalk from "chalk";
import logUpdate from "log-update";
import boxen from "boxen";
import { pathToFileURL } from "url";
import { DEFAULT_CONFIG, DEFAULT_HOOK, DEFAULT_PUNCH, EXPORT_ROOT } from "./defaults";
import { Config, HookContext, PunchContext } from "./types";
import {
  applySunoTags,
  buildDuplicateStats,
  buildSyllableGroupInfo,
  generateSectionLocal,
  getLineDiagnostics,
  localGenerateHook,
  localGeneratePunchlines,
  localPolishLine,
  sanitizeGeneratedLinesArray,
  fixFillersInVerses,
  fixNonHumanLines,
  generateRhymeSentences,
  buildStructure,
  enforceVerseSyllableGroups,
  hashString,
  mulberry32,
  sanitizeGeneratedText
} from "./engine";
import { generateSongGroq, generateHookGroq, generatePunchGroq, polishLineGroq } from "./groq-generators";
import { groqChatWithUsage, GroqRequestOptions } from "./groq";
import { formatPrompt, printBanner, info, success, warn, error as uiError, startSpinner, stopSpinner, colorizeRhymes, isRhymeColorEnabled, commandPulse, showLogoPreview, isUiEnabled } from "./ui";
import { groqTranscribeAudio } from "./groq-whisper";
import { elevenSpeak } from "./elevenlabs";
import { ProjectState, createProject, loadProject, saveProject, listProjects, resolveProjectPath, makeCacheKey } from "./project-store";
import { TokenUsage, createTokenStats, mergeUsage, addUsage, getTokenBudget, inferContextLimit, checkBudget, checkContext, formatUsage, estimateCost, formatCost } from "./token-meter";
import { groqListModels } from "./groq-models";
import { addReferenceLines, clearReferenceGuard, referenceStats } from "./reference-guard";
import { copyTextToClipboard } from "./clipboard";
import { computeLaneScore } from "./score";
import { applyLanePreset, buildSongBlueprint, detectLaneCue, LANE_DEFAULT_MULTI_PASS, normalizeLane } from "./lanes";
import { startBarzUi } from "./barz-ui";
import { startHorrorcoreUi } from "./horrorcore-ui";

type PaletteItem = { cmd: string; desc: string; icon: string };
const COMMAND_PALETTE: PaletteItem[] = [
  { cmd: "help", desc: "Show help", icon: "🧭" },
  { cmd: "config", desc: "Show current config", icon: "⚙️" },
  { cmd: "lane set underground", desc: "Set lane", icon: "🛣️" },
  { cmd: "set prompt ", desc: "Set prompt text", icon: "📝" },
  { cmd: "set style ", desc: "Set style anchor text", icon: "🎭" },
  { cmd: "set rapmap ", desc: "Set rapmap (syllables + rhyme)", icon: "🧩" },
  { cmd: "models", desc: "List Groq models", icon: "??" },
  { cmd: "gen song ai", desc: "Generate full song (AI)", icon: "🎼" },
  { cmd: "gen song local", desc: "Generate full song (local)", icon: "🧪" },
  { cmd: "disstrack ", desc: "Diss track with target info", icon: "*" },
  { cmd: "gen hook ai", desc: "Generate hook (AI)", icon: "🎣" },
  { cmd: "gen punch ai", desc: "Generate punchlines (AI)", icon: "🥊" },
  { cmd: "show song", desc: "Show current song", icon: "📖" },
  { cmd: "show hook", desc: "Show last hook", icon: "🎯" },
  { cmd: "show punch", desc: "Show last punchlines", icon: "💥" },
  { cmd: "polish ai rhyme 2", desc: "Polish song with AI", icon: "✨" },
  { cmd: "polish local rhyme 2", desc: "Polish song locally", icon: "🧰" },
  { cmd: "fix fillers", desc: "Remove filler words", icon: "🧹" },
  { cmd: "fix nonhuman", desc: "Humanize templated lines", icon: "🧠" },
  { cmd: "reference status", desc: "Show reference hashes", icon: "🔗" },
  { cmd: "copy last", desc: "Copy last output", icon: "📋" },
  { cmd: "preset hit", desc: "Hit preset", icon: "📻" },
  { cmd: "preset underground", desc: "Underground preset", icon: "🧱" },
  { cmd: "preset battle", desc: "Battle preset", icon: "🥊" },
  { cmd: "preset battle-hard", desc: "Battle-hard preset", icon: "🥊" },
  { cmd: "score song", desc: "Score current song", icon: "📊" },
  { cmd: "keep list", desc: "Show kept lines", icon: "📌" },
  { cmd: "rhyme sentence 4", desc: "Full rhyme sentences", icon: "🧩" },
  { cmd: "lora export exports/barz_lora.jsonl", desc: "Export LoRA dataset", icon: "🧬" },
  { cmd: "project list", desc: "List projects", icon: "🗂️" },
  { cmd: "project new ", desc: "Create and load project", icon: "🆕" },
  { cmd: "project load ", desc: "Load project", icon: "📂" },
  { cmd: "project save", desc: "Save current project", icon: "💾" },
  { cmd: "ui", desc: "Open horrorcore web UI", icon: "🕸️" },
  { cmd: "voice <file> prompt", desc: "Transcribe voice to prompt", icon: "🎙️" },
  { cmd: "speak speech.mp3 last", desc: "Speak last output", icon: "🔊" },
  { cmd: "random start random", desc: "Start random word generator", icon: "🎲" },
  { cmd: "random stop", desc: "Stop random word generator", icon: "⛔" },
  { cmd: "diagnose", desc: "Show line diagnostics", icon: "🔎" },
  { cmd: "line 1 set ", desc: "Set line 1 text", icon: "✏️" },
  { cmd: "line 1 ai", desc: "AI polish line 1", icon: "🤖" }
];

const WORD_BANK = {
  simple: [
    "grit", "calm", "time", "light", "pulse", "roots", "home", "sound", "walk", "stone"
  ],
  medium: [
    "resolve", "gravity", "fracture", "anchor", "focus", "signal", "rhythm", "echo", "current", "pressure"
  ],
  complex: [
    "imperative", "kinetic", "resonance", "anomaly", "paradox", "equilibrium", "threshold", "continuum", "metaphor", "precision"
  ]
};

type RandomLevel = keyof typeof WORD_BANK | "random" | "mix";

const CHAT_SYSTEM = "You are Barz CLI's assistant. Be concise and helpful. " +
  "If the user wants lyrics or bars, suggest the relevant commands or generate a brief outline.";
const CHAT_MAX_TURNS = 8;
const GPT_OSS_MODELS = new Set(["openai/gpt-oss-20b", "openai/gpt-oss-120b"]);
const QWEN_MODELS = new Set(["qwen/qwen3-32b"]);
const ROUTER_MODEL = process.env.BARZ_ROUTER_MODEL
  || process.env.ACLI_ROUTER_MODEL
  || "llama-3.1-8b-instant";
const ROUTER_SYSTEM = [
  "You are a CLI command router for Barz CLI.",
  "Output exactly one command line or NONE.",
  "Commands:",
  "gen song|hook|punch [ai|local] [topic]",
  "disstrack <name> [details]",
  "polish [ai|local] [rhyme <n>]",
  "fix fillers|nonhuman",
  "reference status|load <file>|add <text>|clear",
  "copy last|song|hook|punch|verse|line <n>|suno",
  "score [song|last|verse]",
  "show|print song|hook|punch|last",
  "save|load hook|punch|song",
  "lane set <hit|underground|battle>",
  "preset hit|underground|battle|battle-hard",
  "export <file>",
  "project list|new <name>|load <name>|save [name]",
  "ui [full|horror] [port]",
  "random start|stop|once [level]",
  "voice <file> [prompt|hook|punch|append]",
  "speak <file> [last|song|hook|punch]",
  "line <n> set|fix|ai|diag <text?>",
  "keep <n>|add <n>|remove <n>|list|clear",
  "set <key> <value>",
  "config | models | mode auto|chat|build | chat <message>",
  "If unsure, return NONE."
].join("\n");

type StudioState = {
  config: Config;
  hook: HookContext;
  punch: PunchContext;
  model: string;
  songLines: string[];
  keepLines: Set<number>;
  lastHook: string;
  lastPunch: string;
  lastOutput: string;
  lastTarget: "song" | "hook" | "punch" | null;
  targetLock: boolean;
  fxMode: "max" | "low";
  stickyEnabled: boolean;
  currentVerseStart: number | null;
  project: ProjectState | null;
  projectPath: string;
  uiServer: HttpServer | null;
  uiUrl: string;
  uiMode: "full" | "horror" | "";
  randomTimer: NodeJS.Timeout | null;
  randomLevel: RandomLevel;
  randomCount: number;
  usage: ReturnType<typeof createTokenStats>;
  mode: "auto" | "chat" | "build";
  chatHistory: Array<{ role: "system" | "user" | "assistant"; content: string }>;
};

function clone<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj));
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function parseBool(value: string): boolean | null {
  const normalized = value.toLowerCase();
  if (["true", "on", "yes", "1"].includes(normalized)) return true;
  if (["false", "off", "no", "0"].includes(normalized)) return false;
  return null;
}

function normalizeReasoningEffort(model: string, effort?: GroqRequestOptions["reasoningEffort"]) {
  if (!effort) return undefined;
  const key = String(model || "").toLowerCase();
  if (GPT_OSS_MODELS.has(key)) {
    if (effort === "low" || effort === "medium" || effort === "high") return effort;
    return undefined;
  }
  if (QWEN_MODELS.has(key)) {
    if (effort === "none" || effort === "default") return effort;
    return undefined;
  }
  return undefined;
}

function buildChatOptions(state: StudioState, temperature = 0.7): GroqRequestOptions {
  const reasoning = state.config.reasoning || {};
  const options: GroqRequestOptions = { temperature };
  if (reasoning.format) options.reasoningFormat = reasoning.format;
  if (typeof reasoning.include === "boolean") options.includeReasoning = reasoning.include;
  if (reasoning.effort) {
    const normalized = normalizeReasoningEffort(state.model, reasoning.effort);
    if (normalized) options.reasoningEffort = normalized;
  }
  return options;
}

function ensureChatHistory(state: StudioState) {
  if (!state.chatHistory.length) {
    state.chatHistory.push({ role: "system", content: CHAT_SYSTEM });
  }
}

function trimChatHistory(state: StudioState) {
  ensureChatHistory(state);
  const system = state.chatHistory[0];
  const turns = state.chatHistory.slice(1);
  const maxMessages = CHAT_MAX_TURNS * 2;
  const trimmed = turns.length > maxMessages ? turns.slice(turns.length - maxMessages) : turns;
  state.chatHistory = [system, ...trimmed];
}

async function runChat(state: StudioState, text: string) {
  ensureChatHistory(state);
  state.chatHistory.push({ role: "user", content: text });
  trimChatHistory(state);
  const usageBatch: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  try {
    const result = await groqChatWithUsage(state.chatHistory, state.model, buildChatOptions(state, 0.7));
    usageBatch.promptTokens += result.usage.promptTokens;
    usageBatch.completionTokens += result.usage.completionTokens;
    usageBatch.totalTokens += result.usage.totalTokens;
    state.chatHistory.push({ role: "assistant", content: result.text });
    trimChatHistory(state);
    console.log(result.text);
    if (usageBatch.totalTokens > 0) {
      reportUsage(state, usageBatch);
    }
  } catch (err) {
    uiError("Chat failed: " + (err as Error).message);
  }
}

function printHeader() {
  printBanner("BARZ CLI", "Studio mode");
  info("Type 'help' for commands.");
  console.log("");
}

function printHelp() {
  console.log(`
Commands:
  help                              Show help
  config                            Show current config
  lane set <hit|underground|battle> Apply lane defaults
  set <key> <value>                 Set config (prompt, energy, perspective, genre, structure,
                                    lane, engine, rapmap, explicit, corny, syllables, rhyme, internal, wordplay,
                                    imagery, narrative, polish, gangster, idioms, homophones,
                                    originality, originality_threshold, style, model, reasoning_format,
                                    include_reasoning, reasoning_effort)
  models                            List available Groq models
  mode auto|chat|build              Switch assistant behavior
  chat on|off|clear                 Toggle chat mode or clear chat history
  chat <message>                    Ask the assistant directly
  gen song [ai|local]               Generate a full song
  disstrack <name> [details]        Generate a diss track with target info
  gen hook [ai|local]               Generate a hook
  gen punch [ai|local]              Generate punchlines
  show|print song|hook|punch|last    Show last output
  load hook|punch|song               Load last saved file
  save hook|punch|song               Save latest output
  load <file>                       Load song lines from file
  save <file>                       Save current song
  export <file>                     Export Suno tags from current song
  ui [full|horror] [port]           Open full or horrorcore web UI
  polish [ai|local] [rhyme <n>]      Polish current song lines
  fix fillers|nonhuman              Fix fillers or non-human lines
  rhyme sentence [count] [topic]    Generate full rhyme sentences
  reference status                  Show reference hash stats
  reference load <file>             Hash a lyric file for originality checks
  reference add <text>              Hash a single line for originality checks
  reference clear                   Clear reference hashes
  copy last|song|hook|punch|verse|line <n>|suno  Copy output to clipboard
  score [song|last|verse]           RapBots-style scoring summary
  preset hit|underground|battle|battle-hard  Apply lane preset
  keep <n>|add|remove|list|clear    Mark lines to keep (skipped by polish/fix)
  target lock on|off                Auto-lock to last target until switched
  target set song|hook|punch        Set the current target
  logo preview|mode|width|threshold|path|reset  Adjust logo rendering
  fx max|low                        Toggle visual FX intensity
  lora export <file>                Export LoRA JSONL from current project
  lora tune [pro|ultra|ultra+|ultra++] [base-model]  Prep advanced LoRA config + dataset
  project list                      List projects
  project new <name>                Create and load a project
  project load <name>               Load a project
  project save [name]               Save current project
  project path <name>               Show project path
  random start [simple|medium|complex|random|mix] [count]  Start random word generator
  random stop                       Stop random word generator
  random once [level] [count]       Print random words once
  random count <n>                  Set default random word count
  voice <file> [prompt|hook|punch|append]  Transcribe audio to prompt/theme/topic
  speak <file> [last|song|hook|punch]      Generate speech with ElevenLabs
  diagnose                          Show diagnostics for current song
  line <n> set <text>               Set a line
  line <n> fix                      Local polish a line
  line <n> ai                       AI polish a line
  line <n> diag                     Show diagnostics for a line
  quit | exit                       Leave studio
`);
}

function isExplicitCommand(line: string): boolean {
  const cmd = line.trim().split(/\s+/)[0]?.toLowerCase();
  if (!cmd) return false;
  const commands = new Set([
    "help",
    "config",
    "set",
    "models",
    "mode",
    "chat",
    "rhyme",
    "gen",
    "disstrack",
    "print",
    "show",
    "load",
    "save",
    "export",
    "polish",
    "fix",
    "copy",
    "score",
    "reference",
    "preset",
    "lane",
    "diagnose",
    "line",
    "keep",
    "rhyme",
    "target",
    "fx",
    "logo",
    "lora",
    "quit",
    "exit",
    "voice",
    "speak",
    "project",
    "random",
    "ui",
    "open"
  ]);
  return commands.has(cmd);
}

function extractTopic(line: string): string {
  const match = line.match(/\b(?:about|on|for|called|titled|theme|related to)\b\s+(.+)/i);
  if (match && match[1]) return match[1].trim();
  return line.replace(/^(write|make|create|generate)\s+/i, "").trim();
}

function parseGenCommand(line: string): { target: string; mode: "ai" | "local"; topic?: string } {
  const parts = line.split(/\s+/);
  let idx = 1;
  while (parts[idx] && /^(a|an|the|some)$/i.test(parts[idx])) idx += 1;
  let target = (parts[idx] || "").toLowerCase();
  if (target === "punchlines" || target === "punchline") target = "punch";
  if (target === "chorus") target = "hook";
  let mode: "ai" | "local" = "ai";
  let startIdx = idx + 1;
  if (parts[startIdx] && (parts[startIdx].toLowerCase() === "ai" || parts[startIdx].toLowerCase() === "local")) {
    mode = parts[startIdx].toLowerCase() as "ai" | "local";
    startIdx = startIdx + 1;
  }
  const rest = parts.slice(startIdx).join(" ").trim();
  if (!rest) return { target, mode };
  const topic = extractTopic(rest) || rest;
  return { target, mode, topic };
}

function parseDisstrackArgs(input: string): { name: string; details: string; fields: Record<string, string> } | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const fields: Record<string, string> = {};
  if (trimmed.startsWith("\"")) {
    const end = trimmed.indexOf("\"", 1);
    if (end > 1) {
      const name = trimmed.slice(1, end).trim();
      const details = trimmed.slice(end + 1).trim();
      return { name, details, fields };
    }
  }
  const separators = [" | ", " ; "];
  for (const sep of separators) {
    const idx = trimmed.indexOf(sep);
    if (idx > 0) {
      const name = trimmed.slice(0, idx).trim();
      const rest = trimmed.slice(idx + sep.length).trim();
      const parts = rest.split(/\s*\|\s*/).filter(Boolean);
      const detailParts: string[] = [];
      parts.forEach((part) => {
        const fieldMatch = part.match(/^([^:=\-]+)\s*[:=\-]\s*(.+)$/);
        if (fieldMatch) {
          const key = fieldMatch[1].trim().toLowerCase();
          const value = fieldMatch[2].trim();
          if (key && value) fields[key] = value;
        } else {
          detailParts.push(part.trim());
        }
      });
      return { name, details: detailParts.join(" ").trim(), fields };
    }
  }
  const nameMatch = trimmed.match(/name\s*[:=]\s*([^\s]+)/i);
  if (nameMatch) {
    const name = nameMatch[1].trim();
    const rest = trimmed.replace(nameMatch[0], "").trim();
    const fieldParts = rest.split(/\s*\|\s*/).filter(Boolean);
    const detailParts: string[] = [];
    fieldParts.forEach((part) => {
      const fieldMatch = part.match(/^([^:=\-]+)\s*[:=\-]\s*(.+)$/);
      if (fieldMatch) {
        const key = fieldMatch[1].trim().toLowerCase();
        const value = fieldMatch[2].trim();
        if (key && value) fields[key] = value;
      } else if (part) {
        detailParts.push(part.trim());
      }
    });
    return { name, details: detailParts.join(" ").trim(), fields };
  }
  const parts = trimmed.split(/\s+/);
  if (parts.length === 1) return { name: trimmed, details: "", fields };
  const name = parts[0];
  const rest = parts.slice(1).join(" ").trim();
  const fieldMatch = rest.match(/^([^:=\-]+)\s*[:=\-]\s*(.+)$/);
  if (fieldMatch) {
    const key = fieldMatch[1].trim().toLowerCase();
    const value = fieldMatch[2].trim();
    if (key && value) fields[key] = value;
    return { name, details: "", fields };
  }
  return { name, details: rest, fields };
}

function buildDisstrackPrompt(name: string, details: string, fields: Record<string, string>) {
  const fieldText = Object.keys(fields || {}).length
    ? "Target fields: " + Object.entries(fields).map(([k, v]) => k + ": " + v).join("; ") + ". "
    : "";
  const safeDetails = details ? "Target details: " + details + ". " : "";
  return "Battle diss track targeting " + name + ". " +
    safeDetails + fieldText +
    "Use sharp wordplay, competitive tone, and clever angles. " +
    "No slurs, no hateful language, no real-world threats. " +
    "Keep it lyrical and cleanly structured.";
}

function isSmallTalk(line: string): boolean {
  const lower = line.toLowerCase().trim();
  if (!lower) return true;
  if (/[?]/.test(lower)) return true;
  if (/^(hi|hey|yo|sup|hello|what's up|whats up|good morning|good afternoon|good evening)\b/.test(lower)) return true;
  if (/\b(thanks|thank you|thx|cool|nice|ok|okay|got it)\b/.test(lower)) return true;
  if (/\b(how are you|how's it going|hows it going|what's new|whats new)\b/.test(lower)) return true;
  return false;
}

function isLikelyPrompt(line: string): boolean {
  const lower = line.toLowerCase().trim();
  if (isSmallTalk(lower)) return false;
  if (/\b(write|make|create|generate|craft|build|spit)\b/.test(lower)) return true;
  if (/\b(rap|song|verse|hook|chorus|bars?|punchline|lyrics|track)\b/.test(lower)) return true;
  const words = lower.split(/\s+/).filter(Boolean);
  if (words.length <= 6 && !/\b(i|you|we|they|he|she|it)\b/.test(lower)) return true;
  return false;
}

function inferFollowUp(line: string, state: StudioState): { command: string; reason: string } | null {
  if (!state.lastTarget) return null;
  const lower = line.toLowerCase().trim();
  if (!lower) return null;
  if (isSmallTalk(lower)) return null;
  if (/^(should|make|keep|more|less|be|stay|use|focus|about|on|related to)\b/.test(lower)
      || /\b(related to|about|topic|theme)\b/.test(lower)
      || lower.split(/\s+/).length <= 6) {
    const topic = extractTopic(line) || line.trim();
    if (state.lastTarget === "song") state.config.prompt = topic;
    if (state.lastTarget === "hook") state.hook.theme = topic;
    if (state.lastTarget === "punch") state.punch.topic = topic;
    return { command: "gen " + state.lastTarget + " ai", reason: "Follow-up applied to last target" };
  }
  return null;
}

function applyConfigNudges(state: StudioState, line: string): boolean {
  const lower = line.toLowerCase();
  let changed = false;
  const bump = (key: keyof Config["sliders"], dir: number) => {
    const next = clamp(state.config.sliders[key] + dir * 10, 0, 100);
    if (next !== state.config.sliders[key]) {
      state.config.sliders[key] = next;
      changed = true;
    }
  };
  if (/\bmore\b.*\brhyme\b|\bextra\b.*\brhyme\b/i.test(lower)) bump("rhymeDensity", 1);
  if (/\bless\b.*\brhyme\b/i.test(lower)) bump("rhymeDensity", -1);
  if (/\bmore\b.*\bwordplay\b|\bclever\b/i.test(lower)) bump("wordplayDensity", 1);
  if (/\bless\b.*\bwordplay\b/i.test(lower)) bump("wordplayDensity", -1);
  if (/\bmore\b.*\bimagery\b|\bvisual\b/i.test(lower)) bump("imageryIntensity", 1);
  if (/\bless\b.*\bimagery\b/i.test(lower)) bump("imageryIntensity", -1);
  if (/\bmore\b.*\bgangster\b|\bgritty\b|\bharder\b/i.test(lower)) bump("gangsterMeter", 1);
  if (/\bless\b.*\bgangster\b|\bsofter\b/i.test(lower)) bump("gangsterMeter", -1);
  if (/\bmore\b.*\bidiom\b/i.test(lower)) bump("idiomIntensity", 1);
  if (/\bmore\b.*\bhomophone\b/i.test(lower)) bump("homophoneIntensity", 1);
  if (/\bexplicit\b/i.test(lower)) {
    if (!state.config.explicit) {
      state.config.explicit = true;
      changed = true;
    }
  }
  if (/\bclean\b|\bno swear\b/i.test(lower)) {
    if (state.config.explicit) {
      state.config.explicit = false;
      changed = true;
    }
  }
  if (changed) syncProject(state);
  return changed;
}

function inferCommand(line: string, state: StudioState): { command: string; reason: string } | null {
  const lower = line.toLowerCase();
  const laneCue = detectLaneCue(line);
  if (laneCue && laneCue !== state.config.lane) {
    applyLaneStudioPreset(state, laneCue);
  }
  if (state.targetLock && state.lastTarget) {
    if (isSmallTalk(line) || /\?/.test(line) || /^(why|how|what|who|where|when|can you|could you|do you)/i.test(lower)) {
      return null;
    }
    if (/\bhook\b|\bchorus\b|\brefrain\b/i.test(lower)) {
      state.lastTarget = "hook";
      const theme = extractTopic(line);
      if (theme) state.hook.theme = theme;
      return { command: "gen hook ai", reason: "Target lock: switched to hook" };
    }
    if (/\bpunch(line)?\b|\bbar\b.*(punch|flip)/i.test(lower)) {
      state.lastTarget = "punch";
      const topic = extractTopic(line);
      if (topic) state.punch.topic = topic;
      return { command: "gen punch ai", reason: "Target lock: switched to punch" };
    }
    if (/\b(song|verse|track|rap)\b/i.test(lower)) {
      state.lastTarget = "song";
      const prompt = extractTopic(line);
      if (prompt) state.config.prompt = prompt;
      return { command: "gen song ai", reason: "Target lock: switched to song" };
    }
    if (!/^(should|make|keep|more|less|be|stay|use|focus|about|on|related|topic|theme|sound|style|vibe)/i.test(lower)
        && lower.split(/\s+/).length > 7) {
      return null;
    }
    const topic = extractTopic(line);
    if (state.lastTarget === "song") state.config.prompt = topic || state.config.prompt;
    if (state.lastTarget === "hook") state.hook.theme = topic || state.hook.theme;
    if (state.lastTarget === "punch") state.punch.topic = topic || state.punch.topic;
    return { command: "gen " + state.lastTarget + " ai", reason: "Target lock: reused last target" };
  }
  const followUp = inferFollowUp(line, state);
  if (followUp) return followUp;
  if (applyConfigNudges(state, line)) {
    return { command: "config", reason: "Adjusted settings based on your request" };
  }
  if (/hook|chorus|refrain/i.test(lower)) {
    const theme = extractTopic(line);
    if (theme) state.hook.theme = theme;
    return { command: "gen hook ai", reason: "Detected hook request" };
  }
  if (/\bdiss\s*track\b|\bdisstrack\b|\bdiss\b.*\btrack\b/i.test(lower)) {
    const stripped = line.replace(/^\s*(?:write|make|create|generate)?\s*(?:a|an|the)?\s*(?:diss\s*track|disstrack)\s*/i, "").trim();
    const payload = stripped || extractTopic(line);
    return { command: "disstrack " + payload, reason: "Detected diss track request" };
  }
  if (/model list|models\b|list models/i.test(lower)) {
    return { command: "models", reason: "Detected model list request" };
  }
  if (/punchline|punch\b|bar\b.*(punch|flip)/i.test(lower)) {
    const topic = extractTopic(line);
    if (topic) state.punch.topic = topic;
    return { command: "gen punch ai", reason: "Detected punchline request" };
  }
  if (/polish|improve|refine|tighten|clean up/i.test(lower)) {
    return { command: "polish ai rhyme 2", reason: "Detected polish request" };
  }
  if (/fix filler|remove filler/i.test(lower)) {
    return { command: "fix fillers", reason: "Detected filler fix request" };
  }
  if (/humanize|non[-\s]?human|make it natural/i.test(lower)) {
    return { command: "fix nonhuman", reason: "Detected humanize request" };
  }
  if (/export|suno/i.test(lower)) {
    return { command: "export exports/latest_suno.txt", reason: "Detected export request" };
  }
  if (/\b(open|launch|start)\b.*\b(horror|horrorcore)\b.*\bui\b/i.test(lower)) {
    return { command: "ui horror", reason: "Detected horror UI launch request" };
  }
  if (/\b(open|launch|start)\b.*\b(web|browser|full|main)?\s*\bui\b|\bui\b.*\bopen\b/i.test(lower)) {
    return { command: "ui", reason: "Detected UI launch request" };
  }
  if (/copy|clipboard/i.test(lower)) {
    if (/hook/i.test(lower)) return { command: "copy hook", reason: "Detected copy hook request" };
    if (/punch/i.test(lower)) return { command: "copy punch", reason: "Detected copy punch request" };
    if (/verse/i.test(lower)) return { command: "copy verse", reason: "Detected copy verse request" };
    if (/suno/i.test(lower)) return { command: "copy suno", reason: "Detected copy Suno request" };
    if (/song/i.test(lower)) return { command: "copy song", reason: "Detected copy song request" };
    return { command: "copy last", reason: "Detected copy request" };
  }
  if (/battle[-\s]?hard|battle preset|hard preset/i.test(lower)) {
    return { command: "preset battle-hard", reason: "Detected battle-hard preset" };
  }
  if (/\bpreset\b.*\bhit\b/i.test(lower)) {
    return { command: "preset hit", reason: "Detected hit preset" };
  }
  if (/\bpreset\b.*\bunderground\b/i.test(lower)) {
    return { command: "preset underground", reason: "Detected underground preset" };
  }
  if (/\bpreset\b.*\bbattle\b/i.test(lower)) {
    return { command: "preset battle", reason: "Detected battle preset" };
  }
  if (/score|grade|rating|quality/i.test(lower)) {
    if (/verse/i.test(lower)) return { command: "score verse", reason: "Detected verse score request" };
    if (/last/i.test(lower)) return { command: "score last", reason: "Detected last score request" };
    return { command: "score song", reason: "Detected score request" };
  }
  if (/random word|word generator/i.test(lower)) {
    return { command: "random start random", reason: "Detected random word request" };
  }
  if (/stop random|stop words/i.test(lower)) {
    return { command: "random stop", reason: "Detected stop request" };
  }
  if (/show|display|print/i.test(lower)) {
    if (/hook/i.test(lower)) return { command: "show hook", reason: "Detected show hook request" };
    if (/punch/i.test(lower)) return { command: "show punch", reason: "Detected show punch request" };
    return { command: "show song", reason: "Detected show song request" };
  }
  if (/project list/i.test(lower)) return { command: "project list", reason: "Detected project list" };
  const projNew = lower.match(/\b(project|session)\s+(new|create|init)\s+([a-z0-9-_]+)/i);
  if (projNew && projNew[3]) return { command: "project new " + projNew[3], reason: "Detected project create" };
  const projLoad = lower.match(/\b(project|session)\s+(load|open)\s+([a-z0-9-_]+)/i);
  if (projLoad && projLoad[3]) return { command: "project load " + projLoad[3], reason: "Detected project load" };
  if (/project save|save project/i.test(lower)) return { command: "project save", reason: "Detected project save" };
  if (/verse|song|track|rap/i.test(lower)) {
    const prompt = extractTopic(line);
    if (prompt) state.config.prompt = prompt;
    return { command: "gen song ai", reason: "Detected song request" };
  }
  if (isLikelyPrompt(line)) {
    state.config.prompt = line.trim();
    return { command: "gen song ai", reason: "Used your text as the prompt" };
  }
  return null;
}

function normalizeRouterCommand(cmd: string): string | null {
  if (!cmd) return null;
  let cleaned = cmd.trim();
  if (!cleaned) return null;
  cleaned = cleaned.replace(/^command\s*:\s*/i, "");
  if (!cleaned || cleaned.toLowerCase() === "none") return null;
  if (/[;&|><`]/.test(cleaned)) return null;
  if (/^open\s+(?:full\s+ui|main\s+ui|horror(?:core)?\s+ui|ui)(?:\s+\d+)?$/i.test(cleaned)) {
    cleaned = cleaned.replace(/^open\s+/i, "");
    if (/^horror(?:core)?\s+ui/i.test(cleaned)) cleaned = cleaned.replace(/^horror(?:core)?\s+ui/i, "ui horror");
    else if (/^(?:full|main)\s+ui/i.test(cleaned)) cleaned = cleaned.replace(/^(?:full|main)\s+ui/i, "ui");
  }
  const first = cleaned.split(/\s+/)[0]?.toLowerCase();
  const allowed = new Set([
    "gen",
    "polish",
    "fix",
    "show",
    "print",
    "save",
    "load",
    "export",
    "project",
    "random",
    "voice",
    "speak",
    "line",
    "keep",
    "set",
    "config",
    "models",
    "mode",
    "chat",
    "ui",
    "open"
  ]);
  if (!allowed.has(first)) return null;
  return cleaned;
}

async function inferCommandWithAI(state: StudioState, line: string): Promise<{ command: string; reason: string } | null> {
  if (isSmallTalk(line)) return null;
  const usageBatch: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  try {
    const result = await groqChatWithUsage(
      [
        { role: "system", content: ROUTER_SYSTEM },
        { role: "user", content: line }
      ],
      ROUTER_MODEL,
      { temperature: 0 }
    );
    usageBatch.promptTokens += result.usage.promptTokens;
    usageBatch.completionTokens += result.usage.completionTokens;
    usageBatch.totalTokens += result.usage.totalTokens;
    const cmd = normalizeRouterCommand(result.text);
    if (usageBatch.totalTokens > 0) {
      reportUsage(state, usageBatch);
    }
    if (!cmd) return null;
    return { command: cmd, reason: "AI router matched your request" };
  } catch {
    return null;
  }
}

function printConfig(cfg: Config, model: string) {
  const view = {
    lane: cfg.lane,
    prompt: cfg.prompt,
    energy: cfg.energy,
    perspective: cfg.perspective,
    genre: cfg.genre,
    structure: cfg.structure,
    engine: cfg.engine,
    rapMap: cfg.rapMap,
    explicit: cfg.explicit,
    cornyFilter: cfg.cornyFilter,
    originalityGuard: cfg.originalityGuard,
    originalityThreshold: cfg.originalityThreshold,
    syllableTarget: cfg.syllableTarget,
    sliders: cfg.sliders,
    styleSample: cfg.styleSample ? cfg.styleSample.slice(0, 240) + (cfg.styleSample.length > 240 ? "..." : "") : "",
    reasoning: cfg.reasoning || {},
    model
  };
  console.log(JSON.stringify(view, null, 2));
}

function parseUiPort(rest: string): number | undefined {
  const match = String(rest || "").trim().match(/(\d{2,5})$/);
  if (!match) return undefined;
  const port = Number(match[1]);
  if (!Number.isFinite(port) || port < 1 || port > 65535) return undefined;
  return port;
}

function parseUiLaunch(rest: string): { mode: "full" | "horror"; port?: number } {
  const lower = String(rest || "").trim().toLowerCase();
  const port = parseUiPort(rest);
  if (/^horror(?:core)?\b/.test(lower)) return { mode: "horror", port };
  return { mode: "full", port };
}

async function openUiFromStudio(state: StudioState, rest = "") {
  const launch = parseUiLaunch(rest);
  if (state.uiServer && state.uiUrl && state.uiMode === launch.mode) {
    success("UI already running: " + state.uiUrl);
    return;
  }
  if (state.uiServer && state.uiMode !== launch.mode) {
    state.uiServer.close();
    state.uiServer = null;
    state.uiUrl = "";
    state.uiMode = "";
  }
  try {
    const launched = launch.mode === "horror"
      ? await startHorrorcoreUi({ model: state.model, port: launch.port, open: true })
      : await startBarzUi({ model: state.model, port: launch.port, open: true });
    state.uiServer = launched.server;
    state.uiUrl = launched.url;
    state.uiMode = launch.mode;
    success((launch.mode === "horror" ? "Horrorcore" : "Full") + " UI opened: " + launched.url);
  } catch (err) {
    uiError("UI launch failed: " + (err as Error).message);
  }
}

function printLines(lines: string[], keepLines?: Set<number>) {
  if (!lines.length) {
    console.log("(no lines)");
    return;
  }
  const text = lines.join("\n");
  const output = isRhymeColorEnabled() ? colorizeRhymes(text) : text;
  const outputLines = output.split(/\r?\n/);
  let displayLines = outputLines;
  if (keepLines && keepLines.size) {
    displayLines = outputLines.map((line, idx) => {
      if (!keepLines.has(idx)) return line;
      return chalk.green("[KEEP] ") + line;
    });
  }
  if (process.stdout.isTTY && isUiEnabled()) {
    try {
      const root = path.resolve(EXPORT_ROOT);
      if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true });
      const filePath = path.join(root, "last_output.txt");
      fs.writeFileSync(filePath, lines.join("\n"), "utf8");
      const fileUrl = pathToFileURL(filePath).href;
      const linked = displayLines
        .map((line, idx) => {
          const ln = String(idx + 1).padStart(2, "0");
          const url = fileUrl + "#L" + (idx + 1);
          const start = "\u001b]8;;" + url + "\u001b\\";
          const end = "\u001b]8;;\u001b\\";
          return start + ln + " | " + line + end;
        })
        .join("\n");
      console.log(linked);
      return;
    } catch {
      // fallthrough
    }
  }
  console.log(displayLines.join("\n"));
}

function printTextBlock(text: string) {
  const clean = text || "";
  if (!clean.trim()) {
    console.log("(no output)");
    return;
  }
  const output = isRhymeColorEnabled() ? colorizeRhymes(clean) : clean;
  const lines = clean.split(/\r?\n/);
  const displayLines = output.split(/\r?\n/);
  if (process.stdout.isTTY && isUiEnabled()) {
    try {
      const root = path.resolve(EXPORT_ROOT);
      if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true });
      const filePath = path.join(root, "last_output.txt");
      fs.writeFileSync(filePath, lines.join("\n"), "utf8");
      const fileUrl = pathToFileURL(filePath).href;
      const linked = displayLines
        .map((line, idx) => {
          const ln = String(idx + 1).padStart(2, "0");
          const url = fileUrl + "#L" + (idx + 1);
          const start = "\u001b]8;;" + url + "\u001b\\";
          const end = "\u001b]8;;\u001b\\";
          return start + ln + " | " + line + end;
        })
        .join("\n");
      console.log(linked);
      return;
    } catch {
      // fallthrough
    }
  }
  console.log(output);
}

function ensureExportDir() {
  const root = path.resolve(EXPORT_ROOT);
  if (!fs.existsSync(root)) {
    fs.mkdirSync(root, { recursive: true });
  }
  return root;
}

function defaultExportFile(kind: "hook" | "punch" | "song") {
  const root = ensureExportDir();
  if (kind === "hook") return path.join(root, "hook.txt");
  if (kind === "punch") return path.join(root, "punch.txt");
  return path.join(root, "song.txt");
}

function pickRandomWord(level: RandomLevel): { word: string; level: keyof typeof WORD_BANK } {
  const levels: Array<keyof typeof WORD_BANK> = ["simple", "medium", "complex"];
  const chosenLevel = level === "random" || level === "mix"
    ? levels[Math.floor(Math.random() * levels.length)]
    : level;
  const list = WORD_BANK[chosenLevel] || WORD_BANK.simple;
  const word = list[Math.floor(Math.random() * list.length)];
  return { word, level: chosenLevel };
}

function pickRandomWords(level: RandomLevel, count: number): Array<{ word: string; level: keyof typeof WORD_BANK }> {
  const total = Math.max(1, Math.min(12, Math.round(count || 1)));
  const levels: Array<keyof typeof WORD_BANK> = ["simple", "medium", "complex"];
  const out: Array<{ word: string; level: keyof typeof WORD_BANK }> = [];
  if (level === "mix") {
    for (let i = 0; i < total; i += 1) {
      const lvl = levels[i % levels.length];
      const list = WORD_BANK[lvl] || WORD_BANK.simple;
      const word = list[Math.floor(Math.random() * list.length)];
      out.push({ word, level: lvl });
    }
    return out;
  }
  for (let i = 0; i < total; i += 1) {
    out.push(pickRandomWord(level));
  }
  return out;
}

function formatRandomWords(words: Array<{ word: string; level: keyof typeof WORD_BANK }>) {
  const parts = words.map(({ word, level }) => {
    return chalk.gray("[" + level + "] ") + chalk.magenta(word);
  });
  return parts.join("  ");
}

function startRandomWords(state: StudioState, rl: readline.Interface, level: RandomLevel, count: number) {
  stopRandomWords(state);
  state.randomLevel = level;
  state.randomCount = Math.max(1, Math.min(12, Math.round(count || 1)));
  state.randomTimer = setInterval(() => {
    const words = pickRandomWords(state.randomLevel, state.randomCount);
    process.stdout.write("\n" + formatRandomWords(words) + "\n");
    renderSticky(state);
    rl.prompt(true);
  }, 3000);
  success("Random words running (" + level + ", " + state.randomCount + ").");
}

function stopRandomWords(state: StudioState) {
  if (state.randomTimer) {
    clearInterval(state.randomTimer);
    state.randomTimer = null;
  }
}

async function openCommandPalette(rl: readline.Interface): Promise<string> {
  const input = (rl as any).input as NodeJS.ReadStream;
  if (!input.isTTY) return "";
  return new Promise((resolve) => {
    let index = 0;
    const wasRaw = typeof (input as any).isRaw === "boolean" ? (input as any).isRaw : false;
    const render = () => {
      const header = chalk.cyan("Command Selector") + "  " + chalk.gray("(arrows, enter, 1-9, esc)");
      const body = COMMAND_PALETTE.map((item, i) => {
        const num = String(i + 1).padStart(2, " ");
        const cmd = item.cmd.padEnd(22, " ");
        const label = num + ". " + item.icon + " " + cmd + " " + chalk.gray(item.desc);
        return i === index ? chalk.inverse(label) : label;
      }).join("\n");
      logUpdate(header + "\n" + body);
    };

    const cleanup = (value: string) => {
      input.off("keypress", onKey);
      logUpdate.clear();
      if (typeof (logUpdate as any).done === "function") {
        (logUpdate as any).done();
      }
      if (typeof (input as any).setRawMode === "function") {
        (input as any).setRawMode(wasRaw);
      }
      rl.resume();
      resolve(value);
    };

    const onKey = (_str: string, key: readline.Key) => {
      if (!key) return;
      if (key.name === "up") {
        index = (index - 1 + COMMAND_PALETTE.length) % COMMAND_PALETTE.length;
        render();
        return;
      }
      if (key.name === "down") {
        index = (index + 1) % COMMAND_PALETTE.length;
        render();
        return;
      }
      if (key.name === "return") {
        cleanup(COMMAND_PALETTE[index].cmd);
        return;
      }
      if (key.name === "escape" || (key.ctrl && key.name === "c") || key.sequence === "\u0003") {
        cleanup("");
        return;
      }
      if (_str && /^[0-9]$/.test(_str)) {
        const num = Number(_str);
        if (num >= 1 && num <= COMMAND_PALETTE.length) {
          cleanup(COMMAND_PALETTE[num - 1].cmd);
        }
      }
      if (_str && /^[a-zA-Z ]$/.test(_str)) {
        cleanup("__prefill__" + _str);
      }
    };

    rl.pause();
    if (input.isTTY && typeof (input as any).setRawMode === "function") {
      (input as any).setRawMode(true);
    }
    input.on("keypress", onKey);
    try {
      render();
    } catch {
      cleanup("");
    }
  });
}

function attachProject(state: StudioState, project: ProjectState, projectPath: string) {
  state.project = project;
  state.projectPath = projectPath;
  state.config = clone(project.config);
  state.hook = clone(project.hook);
  state.punch = clone(project.punch);
  state.songLines = project.songLines || [];
  state.keepLines = new Set(project.keepLines || []);
  state.lastHook = project.lastHook || "";
  state.lastPunch = project.lastPunch || "";
  state.lastOutput = project.lastOutput || "";
  state.lastTarget = null;
  state.targetLock = true;
  state.currentVerseStart = findLastVerseStart(state.songLines);
}

function syncProject(state: StudioState) {
  if (!state.project || !state.projectPath) return;
  state.project.config = clone(state.config);
  state.project.hook = clone(state.hook);
  state.project.punch = clone(state.punch);
  state.project.songLines = state.songLines.slice();
  state.project.keepLines = Array.from(state.keepLines).sort((a, b) => a - b);
  state.project.lastHook = state.lastHook || "";
  state.project.lastPunch = state.lastPunch || "";
  state.project.lastOutput = state.lastOutput || "";
  saveProject(state.project, state.projectPath);
}

function clearSessionPassOverride() {
  delete process.env.BARZ_MULTI_PASS;
  delete process.env.ACLI_MULTI_PASS;
}

function applyLaneStudioPreset(state: StudioState, laneValue: string, hard = false) {
  const lane = normalizeLane(laneValue, state.config.lane);
  applyLanePreset(state.config, state.hook, state.punch, lane);
  if (hard) {
    const passes = String(LANE_DEFAULT_MULTI_PASS.battle);
    process.env.BARZ_MULTI_PASS = passes;
    process.env.ACLI_MULTI_PASS = passes;
  } else {
    clearSessionPassOverride();
  }
}

function reportUsage(state: StudioState, usage: TokenUsage) {
  const model = state.model;
  const contextLimit = inferContextLimit(model);
  const contextCheck = checkContext(usage, contextLimit);
  const budget = getTokenBudget();
  const { costUsd, pricing } = estimateCost(usage, model);
  const usageWithCost = pricing ? { ...usage, costUsd } : usage;
  const stats = state.project ? state.project.usage : state.usage;
  addUsage(stats, usageWithCost);
  const budgetCheck = checkBudget(stats, budget);
  const usageLine = "Tokens: " + formatUsage(stats, budget) + " (ctx ~" + contextLimit + ")";
  const costLine = pricing
    ? "Cost: " + formatCost(stats.costUsd) + " (this: " + formatCost(costUsd) + ")"
    : "Cost: unknown (set BARZ_MODEL_PRICING_JSON)";
  const line = usageLine + " | " + costLine;
  if (budgetCheck.level === "danger" || contextCheck.level === "danger") {
    uiError(line + " - " + (budgetCheck.message || contextCheck.message));
  } else if (budgetCheck.level === "warn" || contextCheck.level === "warn") {
    warn(line + " - " + (budgetCheck.message || contextCheck.message));
  } else {
    info(line);
  }
  syncProject(state);
}

function buildSongLocal(cfg: Config): string[] {
  const sections = buildStructure(cfg.structure);
  const blueprint = buildSongBlueprint(cfg, sections);
  const seed = hashString(cfg.prompt + Date.now());
  const rng = mulberry32(seed);
  const output: string[] = [];
  const title = blueprint.titleConcept || (cfg.prompt ? cfg.prompt.split(/\s+/).slice(0, 6).join(" ") : "Untitled Draft");
  output.push("Title: " + title);
  output.push("");
  for (const section of sections) {
    output.push("[" + section.name + "]");
    let lines = generateSectionLocal(section, cfg, rng, blueprint);
    lines = sanitizeGeneratedLinesArray(lines, cfg);
    output.push(...lines);
    output.push("");
  }
  return output;
}

async function generateSong(state: StudioState, mode: string) {
  const useAi = mode !== "local";
  if (useAi) {
    let text = "";
    const usageBatch: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    if (state.project) {
      const cacheKey = makeCacheKey("song", { cfg: state.config, model: state.model });
      if (state.project.cache[cacheKey]) {
        text = state.project.cache[cacheKey];
      } else {
        text = await generateSongGroq(state.config, state.model, (usage) => mergeUsage(usageBatch, usage));
        state.project.cache[cacheKey] = text;
      }
    } else {
      text = await generateSongGroq(state.config, state.model, (usage) => mergeUsage(usageBatch, usage));
    }
    state.songLines = text.split(/\r?\n/);
    state.keepLines.clear();
    state.currentVerseStart = findLastVerseStart(state.songLines);
    state.lastOutput = text;
    if (usageBatch.totalTokens > 0) {
      reportUsage(state, usageBatch);
    }
  } else {
    const lines = buildSongLocal(state.config);
    state.songLines = lines;
    state.keepLines.clear();
    state.currentVerseStart = findLastVerseStart(state.songLines);
    state.lastOutput = lines.join("\n").trim();
  }
  syncProject(state);
}

async function generateHook(state: StudioState, mode: string) {
  const useAi = mode !== "local";
  let text = "";
  const usageBatch: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  if (useAi) {
    if (state.project) {
      const cacheKey = makeCacheKey("hook", { cfg: state.config, hookCtx: state.hook, model: state.model });
      if (state.project.cache[cacheKey]) {
        text = state.project.cache[cacheKey];
      } else {
        text = await generateHookGroq(state.hook, state.config, state.model, (usage) => mergeUsage(usageBatch, usage));
        state.project.cache[cacheKey] = text;
      }
    } else {
      text = await generateHookGroq(state.hook, state.config, state.model, (usage) => mergeUsage(usageBatch, usage));
    }
  }
  if (!text) {
    const blueprint = buildSongBlueprint({ ...state.config, prompt: state.hook.theme || state.config.prompt }, [{ name: "Hook", lines: state.hook.bars }]);
    text = localGenerateHook(state.hook, state.config, blueprint);
  }
  state.lastHook = text.trim();
  state.lastOutput = state.lastHook;
  if (usageBatch.totalTokens > 0) {
    reportUsage(state, usageBatch);
  }
  syncProject(state);
}

async function generatePunch(state: StudioState, mode: string) {
  const useAi = mode !== "local";
  let text = "";
  const usageBatch: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  if (useAi) {
    if (state.project) {
      const cacheKey = makeCacheKey("punch", { cfg: state.config, punchCtx: state.punch, model: state.model });
      if (state.project.cache[cacheKey]) {
        text = state.project.cache[cacheKey];
      } else {
        text = await generatePunchGroq(state.punch, state.config, state.model, (usage) => mergeUsage(usageBatch, usage));
        state.project.cache[cacheKey] = text;
      }
    } else {
      text = await generatePunchGroq(state.punch, state.config, state.model, (usage) => mergeUsage(usageBatch, usage));
    }
  }
  if (!text) {
    const blueprint = buildSongBlueprint({ ...state.config, prompt: state.punch.topic || state.config.prompt }, [{ name: "Verse 1", lines: state.punch.count + 1 }]);
    text = localGeneratePunchlines(state.punch, state.config, blueprint);
  }
  state.lastPunch = text.trim();
  state.lastOutput = state.lastPunch;
  if (usageBatch.totalTokens > 0) {
    reportUsage(state, usageBatch);
  }
  syncProject(state);
}

async function polishSong(state: StudioState, mode: string, rhymeCount = 2) {
  if (!state.songLines.length) {
    console.log("No song loaded.");
    return;
  }
  const useAi = mode === "ai";
  const next: string[] = [];
  const usageBatch: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  if (useAi) {
    for (let i = 0; i < state.songLines.length; i += 1) {
      const line = state.songLines[i];
      if (isKept(state, i)) {
        next.push(line);
        continue;
      }
      if (!line.trim() || /^\[.*\]$/.test(line.trim())) {
        next.push(line);
        continue;
      }
      try {
        if (state.project) {
          const cacheKey = makeCacheKey("polish", { line, cfg: state.config, rhymeCount, model: state.model });
          if (state.project.cache[cacheKey]) {
            next.push(sanitizeGeneratedText(state.project.cache[cacheKey], state.config));
          } else {
            const reply = await polishLineGroq(line, state.config, rhymeCount, state.model, (usage) => mergeUsage(usageBatch, usage));
            state.project.cache[cacheKey] = reply;
            next.push(sanitizeGeneratedText(reply, state.config));
          }
        } else {
          const reply = await polishLineGroq(line, state.config, rhymeCount, state.model, (usage) => mergeUsage(usageBatch, usage));
          next.push(sanitizeGeneratedText(reply, state.config));
        }
      } catch {
        next.push(localPolishLine(line, state.config, rhymeCount));
      }
    }
  } else {
    state.songLines.forEach((line, idx) => {
      if (isKept(state, idx)) {
        next.push(line);
        return;
      }
      if (!line.trim() || /^\[.*\]$/.test(line.trim())) {
        next.push(line);
        return;
      }
      next.push(localPolishLine(line, state.config, rhymeCount));
    });
  }
  state.songLines = next;
  state.lastOutput = next.join("\n").trim();
  if (usageBatch.totalTokens > 0) {
    reportUsage(state, usageBatch);
  }
  syncProject(state);
}

function diagnoseSong(state: StudioState) {
  if (!state.songLines.length) {
    console.log("No song loaded.");
    return;
  }
  const stats = buildDuplicateStats(state.songLines);
  const syllables = buildSyllableGroupInfo(state.songLines, state.config);
  state.songLines.forEach((line, idx) => {
    if (!line.trim()) return;
    const diag = getLineDiagnostics(line, idx, state.config, stats, syllables);
    const label = diag.length ? diag.map((d) => d.label).join("; ") : "Clean";
    console.log("#" + (idx + 1) + " " + line);
    console.log("  -> " + label);
  });
}

function setConfigValue(state: StudioState, key: string, value: string) {
  if (!state.config.reasoning) state.config.reasoning = {};
  const lower = key.toLowerCase();
  if (lower === "prompt") {
    state.config.prompt = value;
    return;
  }
  if (lower === "lane") {
    applyLaneStudioPreset(state, value);
    return;
  }
  if (lower === "energy") {
    state.config.energy = value as Config["energy"];
    return;
  }
  if (lower === "perspective") {
    state.config.perspective = value as Config["perspective"];
    return;
  }
  if (lower === "genre") {
    state.config.genre = value;
    return;
  }
  if (lower === "structure") {
    state.config.structure = value as Config["structure"];
    return;
  }
  if (lower === "rapmap" || lower === "rap_map" || lower === "rap-map") {
    state.config.rapMap = value || "";
    return;
  }
  if (lower === "engine") {
    const next = value.toLowerCase();
    if (next === "barz" || next === "rapbots") {
      state.config.engine = next as Config["engine"];
    } else {
      warn("engine must be barz or rapbots.");
    }
    return;
  }
  if (lower === "explicit") {
    const bool = parseBool(value);
    if (bool !== null) state.config.explicit = bool;
    return;
  }
  if (lower === "corny") {
    const bool = parseBool(value);
    if (bool !== null) state.config.cornyFilter = bool;
    return;
  }
  if (lower === "originality") {
    const bool = parseBool(value);
    if (bool !== null) state.config.originalityGuard = bool;
    return;
  }
  if (lower === "originality_threshold" || lower === "originality.threshold") {
    const num = Number(value);
    if (!Number.isNaN(num)) {
      state.config.originalityThreshold = Math.min(1, Math.max(0.3, num));
    }
    return;
  }
  if (lower === "syllables") {
    const count = clamp(Number(value || state.config.syllableTarget.count), 6, 20);
    state.config.syllableTarget.enabled = true;
    state.config.syllableTarget.count = count;
    return;
  }
  if (lower === "rhyme") state.config.sliders.rhymeDensity = clamp(Number(value), 0, 100);
  if (lower === "internal") state.config.sliders.internalDensity = clamp(Number(value), 0, 100);
  if (lower === "wordplay") state.config.sliders.wordplayDensity = clamp(Number(value), 0, 100);
  if (lower === "imagery") state.config.sliders.imageryIntensity = clamp(Number(value), 0, 100);
  if (lower === "narrative") state.config.sliders.narrativeComplexity = clamp(Number(value), 0, 100);
  if (lower === "polish") state.config.sliders.polishIntensity = clamp(Number(value), 0, 100);
  if (lower === "gangster") state.config.sliders.gangsterMeter = clamp(Number(value), 0, 100);
  if (lower === "idioms") state.config.sliders.idiomIntensity = clamp(Number(value), 0, 100);
  if (lower === "homophones") state.config.sliders.homophoneIntensity = clamp(Number(value), 0, 100);
  if (lower === "reasoning_format" || lower === "reasoning.format") {
    const next = value.toLowerCase();
    if (!["parsed", "raw", "hidden"].includes(next)) {
      warn("reasoning_format must be parsed, raw, or hidden.");
      return;
    }
    state.config.reasoning.format = next as Config["reasoning"]["format"];
    return;
  }
  if (lower === "include_reasoning" || lower === "reasoning.include") {
    const bool = parseBool(value);
    if (bool !== null) state.config.reasoning.include = bool;
    return;
  }
  if (lower === "reasoning_effort" || lower === "reasoning.effort") {
    const next = value.toLowerCase();
    if (!["none", "default", "low", "medium", "high"].includes(next)) {
      warn("reasoning_effort must be none, default, low, medium, or high.");
      return;
    }
    state.config.reasoning.effort = next as Config["reasoning"]["effort"];
    return;
  }
  if (lower === "style") {
    if (value && fs.existsSync(path.resolve(value))) {
      state.config.styleSample = fs.readFileSync(path.resolve(value), "utf8");
    } else {
      state.config.styleSample = value;
    }
  }
  if (lower === "model") state.model = value;
}

function updateLine(state: StudioState, index: number, value: string) {
  if (index < 0 || index >= state.songLines.length) {
    console.log("Line index out of range.");
    return;
  }
  state.songLines[index] = value;
  state.lastOutput = state.songLines.join("\n").trim();
  state.currentVerseStart = findVerseStartForIndex(state.songLines, index);
}

function isKept(state: StudioState, index: number) {
  return state.keepLines.has(index);
}

function toggleKeep(state: StudioState, index: number, on?: boolean) {
  if (on === undefined) {
    if (state.keepLines.has(index)) state.keepLines.delete(index);
    else state.keepLines.add(index);
    return;
  }
  if (on) state.keepLines.add(index);
  else state.keepLines.delete(index);
}

function listKept(state: StudioState) {
  const kept = Array.from(state.keepLines).sort((a, b) => a - b);
  if (!kept.length) {
    console.log("(no kept lines)");
    return;
  }
  kept.forEach((idx) => {
    const line = state.songLines[idx] || "";
    console.log("#" + (idx + 1) + " " + line);
  });
}

function isSectionHeader(line: string) {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (/^\[.*\]$/.test(trimmed)) return true;
  return false;
}

function isVerseHeader(line: string) {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (/^\[?verse\b/i.test(trimmed)) return true;
  return false;
}

function findLastVerseStart(lines: string[]): number | null {
  let last = -1;
  lines.forEach((line, idx) => {
    if (isVerseHeader(line)) last = idx;
  });
  return last >= 0 ? last : null;
}

function findVerseStartForIndex(lines: string[], index: number): number | null {
  if (index < 0 || index >= lines.length) return null;
  for (let i = index; i >= 0; i -= 1) {
    if (isVerseHeader(lines[i])) return i;
  }
  return findLastVerseStart(lines);
}

function extractVerseLines(lines: string[], startIdx: number | null) {
  if (startIdx === null) {
    const fallback = lines.filter((line) => line.trim() && !isSectionHeader(line));
    return fallback.slice(Math.max(0, fallback.length - 16));
  }
  const out: string[] = [];
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (isSectionHeader(line)) break;
    out.push(line);
  }
  return out.length ? out : [];
}

function resolveCopyText(state: StudioState, arg: string): { text: string; label: string } | null {
  const target = (arg || "last").toLowerCase();
  if (target === "suno") {
    if (!state.songLines.length) return null;
    const tagged = applySunoTags(state.songLines);
    return { text: tagged.join("\n").trim(), label: "suno export" };
  }
  if (target === "last") {
    if (state.lastOutput) return { text: state.lastOutput, label: "last output" };
    if (state.songLines.length) return { text: state.songLines.join("\n").trim(), label: "song" };
    if (state.lastHook) return { text: state.lastHook, label: "hook" };
    if (state.lastPunch) return { text: state.lastPunch, label: "punchlines" };
    return null;
  }
  if (target === "song") {
    if (!state.songLines.length) return null;
    return { text: state.songLines.join("\n").trim(), label: "song" };
  }
  if (target === "hook") {
    if (!state.lastHook) return null;
    return { text: state.lastHook, label: "hook" };
  }
  if (target === "punch") {
    if (!state.lastPunch) return null;
    return { text: state.lastPunch, label: "punchlines" };
  }
  if (target === "verse") {
    const verse = extractVerseLines(state.songLines, state.currentVerseStart ?? findLastVerseStart(state.songLines));
    if (!verse.length) return null;
    return { text: verse.join("\n").trim(), label: "current verse" };
  }
  if (target.startsWith("line")) {
    const parts = arg.trim().split(/\s+/);
    const index = Number(parts[1]);
    if (!Number.isFinite(index)) return null;
    const line = state.songLines[index - 1];
    if (!line) return null;
    return { text: line, label: "line " + index };
  }
  return null;
}

function applyBattleHardPreset(state: StudioState) {
  applyLaneStudioPreset(state, "battle", true);
}

let stickyActive = false;
function clearSticky() {
  if (!stickyActive) return;
  logUpdate.clear();
  stickyActive = false;
}

function renderSticky(state: StudioState) {
  if (!state.stickyEnabled || !process.stdout.isTTY) return;
  const verseLines = extractVerseLines(state.songLines, state.currentVerseStart ?? findLastVerseStart(state.songLines));
  const text = verseLines.length ? verseLines.join("\n") : "(no verse yet)";
  const colored = isRhymeColorEnabled() ? colorizeRhymes(text) : text;
  let linked = colored;
  try {
    if (verseLines.length) {
      const root = path.resolve(EXPORT_ROOT);
      if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true });
      const filePath = path.join(root, "current_verse.txt");
      fs.writeFileSync(filePath, verseLines.join("\n"), "utf8");
      const fileUrl = pathToFileURL(filePath).href;
      const lines = colored.split(/\r?\n/);
      linked = lines
        .map((line, idx) => {
          const ln = String(idx + 1).padStart(2, "0");
          const url = fileUrl + "#L" + (idx + 1);
          const start = "\u001b]8;;" + url + "\u001b\\";
          const end = "\u001b]8;;\u001b\\";
          return start + ln + " | " + line + end;
        })
        .join("\n");
    }
  } catch {
    linked = colored;
  }
  const panel = boxen(colored, {
    borderStyle: "round",
    borderColor: "cyan",
    padding: { top: 0, bottom: 0, left: 1, right: 1 },
    title: "CURRENT VERSE",
    titleAlignment: "center"
  });
  const footer = chalk.gray(
    "Target: " +
      (state.lastTarget || "none") +
      "  |  Lock: " +
      (state.targetLock ? "on" : "off") +
      "  |  FX: " +
      state.fxMode
  );
  const finalPanel = linked === colored ? panel : boxen(linked, {
    borderStyle: "round",
    borderColor: "cyan",
    padding: { top: 0, bottom: 0, left: 1, right: 1 },
    title: "CURRENT VERSE",
    titleAlignment: "center"
  });
  logUpdate(finalPanel + "\n" + footer);
  stickyActive = true;
}

function buildLoraDataset(state: StudioState) {
  const system = "You are Barz CLI, a rap-writing assistant. Write original, high-quality rap lyrics with strong imagery, internal rhymes, and natural voice. Avoid corny lines.";
  const rows: Array<{ messages: Array<{ role: string; content: string }> }> = [];
  const prompt = state.config.prompt?.trim();
  if (state.songLines.length) {
    const user = prompt ? "Write a full rap song about: " + prompt : "Write a full rap song.";
    rows.push({
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
        { role: "assistant", content: state.songLines.join("\n").trim() }
      ]
    });
  }
  if (state.lastHook.trim()) {
    const theme = state.hook.theme?.trim() || prompt || "focus and hunger";
    rows.push({
      messages: [
        { role: "system", content: system },
        { role: "user", content: "Write a hook about: " + theme },
        { role: "assistant", content: state.lastHook.trim() }
      ]
    });
  }
  if (state.lastPunch.trim()) {
    const topic = state.punch.topic?.trim() || prompt || "pressure and precision";
    rows.push({
      messages: [
        { role: "system", content: system },
        { role: "user", content: "Write punchlines about: " + topic },
        { role: "assistant", content: state.lastPunch.trim() }
      ]
    });
  }
  return rows.filter((row) => row.messages[2]?.content?.trim());
}

function buildAxolotlConfig(baseModel: string, datasetPath: string, outputDir: string) {
  return [
    "base_model: " + baseModel,
    "model_type: auto",
    "tokenizer_type: auto",
    "load_in_8bit: true",
    "datasets:",
    "  - path: " + datasetPath,
    "    type: chatml",
    "    split: train",
    "val_set_size: 0.05",
    "output_dir: " + outputDir,
    "adapter: lora",
    "lora_r: 16",
    "lora_alpha: 32",
    "lora_dropout: 0.05",
    "sequence_len: 2048",
    "micro_batch_size: 2",
    "gradient_accumulation_steps: 8",
    "num_epochs: 2",
    "learning_rate: 2e-4",
    "eval_steps: 50",
    "save_steps: 50",
    "logging_steps: 10",
    "warmup_steps: 20"
  ].join("\n");
}

function buildAxolotlConfigPro(baseModel: string, datasetPath: string, outputDir: string) {
  return [
    "base_model: " + baseModel,
    "model_type: auto",
    "tokenizer_type: auto",
    "bf16: true",
    "tf32: true",
    "gradient_checkpointing: true",
    "load_in_8bit: true",
    "datasets:",
    "  - path: " + datasetPath,
    "    type: chatml",
    "    split: train",
    "val_set_size: 0.05",
    "output_dir: " + outputDir,
    "adapter: lora",
    "lora_r: 32",
    "lora_alpha: 64",
    "lora_dropout: 0.05",
    "sequence_len: 4096",
    "sample_packing: true",
    "eval_sample_packing: true",
    "micro_batch_size: 2",
    "gradient_accumulation_steps: 16",
    "num_epochs: 3",
    "learning_rate: 1.5e-4",
    "lr_scheduler: cosine",
    "warmup_ratio: 0.05",
    "weight_decay: 0.05",
    "optimizer: adamw_torch",
    "train_on_inputs: false",
    "logging_steps: 10",
    "eval_steps: 50",
    "save_steps: 50"
  ].join("\n");
}

function buildAxolotlConfigUltra(baseModel: string, datasetPath: string, outputDir: string) {
  return [
    "base_model: " + baseModel,
    "model_type: auto",
    "tokenizer_type: auto",
    "bf16: true",
    "tf32: true",
    "gradient_checkpointing: true",
    "load_in_8bit: true",
    "datasets:",
    "  - path: " + datasetPath,
    "    type: chatml",
    "    split: train",
    "val_set_size: 0.03",
    "output_dir: " + outputDir,
    "adapter: lora",
    "lora_r: 64",
    "lora_alpha: 128",
    "lora_dropout: 0.05",
    "sequence_len: 6144",
    "sample_packing: true",
    "eval_sample_packing: true",
    "micro_batch_size: 1",
    "gradient_accumulation_steps: 32",
    "num_epochs: 4",
    "learning_rate: 1e-4",
    "lr_scheduler: cosine",
    "warmup_ratio: 0.06",
    "weight_decay: 0.08",
    "optimizer: adamw_torch",
    "train_on_inputs: false",
    "logging_steps: 10",
    "eval_steps: 50",
    "save_steps: 50"
  ].join("\n");
}

function buildAxolotlConfigUltraPlus(baseModel: string, datasetPath: string, outputDir: string) {
  return [
    "base_model: " + baseModel,
    "model_type: auto",
    "tokenizer_type: auto",
    "bf16: true",
    "tf32: true",
    "gradient_checkpointing: true",
    "load_in_8bit: true",
    "datasets:",
    "  - path: " + datasetPath,
    "    type: chatml",
    "    split: train",
    "val_set_size: 0.02",
    "output_dir: " + outputDir,
    "adapter: lora",
    "lora_r: 128",
    "lora_alpha: 256",
    "lora_dropout: 0.05",
    "sequence_len: 8192",
    "sample_packing: true",
    "eval_sample_packing: true",
    "micro_batch_size: 1",
    "gradient_accumulation_steps: 48",
    "num_epochs: 5",
    "learning_rate: 8e-5",
    "lr_scheduler: cosine",
    "warmup_ratio: 0.08",
    "weight_decay: 0.1",
    "optimizer: adamw_torch",
    "train_on_inputs: false",
    "logging_steps: 10",
    "eval_steps: 50",
    "save_steps: 50"
  ].join("\n");
}

function buildAxolotlConfigUltraMax(baseModel: string, datasetPath: string, outputDir: string) {
  return [
    "base_model: " + baseModel,
    "model_type: auto",
    "tokenizer_type: auto",
    "bf16: true",
    "tf32: true",
    "gradient_checkpointing: true",
    "load_in_8bit: true",
    "datasets:",
    "  - path: " + datasetPath,
    "    type: chatml",
    "    split: train",
    "val_set_size: 0.02",
    "output_dir: " + outputDir,
    "adapter: lora",
    "lora_r: 192",
    "lora_alpha: 384",
    "lora_dropout: 0.05",
    "sequence_len: 8192",
    "sample_packing: true",
    "eval_sample_packing: true",
    "micro_batch_size: 1",
    "gradient_accumulation_steps: 64",
    "num_epochs: 6",
    "learning_rate: 6e-5",
    "lr_scheduler: cosine",
    "warmup_ratio: 0.1",
    "weight_decay: 0.12",
    "optimizer: adamw_torch",
    "train_on_inputs: false",
    "logging_steps: 10",
    "eval_steps: 50",
    "save_steps: 50"
  ].join("\n");
}

export async function runStudio(options: { model: string; project?: string }) {
  const state: StudioState = {
    config: clone(DEFAULT_CONFIG),
    hook: clone(DEFAULT_HOOK),
    punch: clone(DEFAULT_PUNCH),
    model: options.model,
    songLines: [],
    keepLines: new Set<number>(),
    lastHook: "",
    lastPunch: "",
    lastOutput: "",
    lastTarget: null,
    targetLock: true,
    fxMode: "max",
    stickyEnabled: true,
    currentVerseStart: null,
    project: null,
    projectPath: "",
    uiServer: null,
    uiUrl: "",
    uiMode: "",
    randomTimer: null,
  randomLevel: "random",
  randomCount: 1,
    usage: createTokenStats(),
    mode: "auto",
    chatHistory: []
  };

  printHeader();
  if (options.project) {
    const loaded = loadProject(options.project) || createProject(String(options.project));
    const projPath = resolveProjectPath(String(options.project));
    attachProject(state, loaded, projPath);
    syncProject(state);
    success("Project loaded: " + options.project);
  }
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true
  });

  const prompt = () => {
    renderSticky(state);
    rl.prompt(true);
  };
  rl.setPrompt(formatPrompt("barz"));
  prompt();

  const input = (rl as any).input as NodeJS.ReadStream & { setRawMode?: (mode: boolean) => void };
  readline.emitKeypressEvents(input, rl);
  if (input.isTTY && typeof input.setRawMode === "function") {
    input.setRawMode(true);
  }

  let paletteOpen = false;
  let suppressNextLine = false;
  const openPalette = async () => {
    if (paletteOpen) return;
    paletteOpen = true;
    const cmd = await openCommandPalette(rl);
    paletteOpen = false;
    if (!cmd) {
      prompt();
      return;
    }
    if (cmd.startsWith("__prefill__")) {
      prompt();
      rl.write(cmd.slice("__prefill__".length));
      return;
    }
    if (cmd) {
      prompt();
      rl.write(cmd);
    }
  };

  if (input.isTTY) {
    input.on("keypress", async (str: string) => {
      if (paletteOpen) return;
      if (str === "/" && ((rl as any).line || "").trim().length === 0) {
        rl.write(null, { ctrl: true, name: "u" });
        suppressNextLine = true;
        await openPalette();
        suppressNextLine = false;
      }
    });
  }

  rl.on("line", async (input) => {
    clearSticky();
    let line = input.trim();
    if (!line) {
      prompt();
      return;
    }
    if (suppressNextLine && line === "/") {
      suppressNextLine = false;
      prompt();
      return;
    }
    if (line === "/") {
      await openPalette();
      return;
    }
    const explicit = isExplicitCommand(line);
    if (!explicit) {
      if (state.mode === "chat") {
        await runChat(state, line);
        prompt();
        return;
      }
      const inferred = inferCommand(line, state);
      if (inferred) {
        info("Auto: " + inferred.command + "  " + chalk.gray("(" + inferred.reason + ")"));
        line = inferred.command;
      } else if (state.mode === "auto") {
        const aiInferred = await inferCommandWithAI(state, line);
        if (aiInferred) {
          info("Auto: " + aiInferred.command + "  " + chalk.gray("(" + aiInferred.reason + ")"));
          line = aiInferred.command;
        } else {
          await runChat(state, line);
          prompt();
          return;
        }
      } else {
        warn("Unknown command. Type 'help'.");
        prompt();
        return;
      }
    }
    if (state.fxMode === "max") {
      await commandPulse(line.split(/\s+/)[0]);
    } else if (isExplicitCommand(line)) {
      await commandPulse(line.split(/\s+/)[0]);
    }

    if (line === "help") {
      printHelp();
      prompt();
      return;
    }
  if (line === "config") {
    printConfig(state.config, state.model);
    prompt();
    return;
  }
    if (/^(?:ui(?:\s+.*)?|open\s+(?:full\s+ui|main\s+ui|horror(?:core)?\s+ui|ui)(?:\s+\d+)?)$/i.test(line)) {
      const rest = line.startsWith("open ")
        ? line.slice(5).trim().replace(/^(?:full|main)\s+ui\s*/i, "").replace(/^horror(?:core)?\s+ui\s*/i, "horror ").replace(/^ui\s*/i, "")
        : line.slice(2).trim();
      await openUiFromStudio(state, rest);
      prompt();
      return;
    }
    if (line.startsWith("chat")) {
      const rest = line.slice(4).trim();
      if (rest === "on") {
        state.mode = "chat";
        success("Mode: chat.");
      } else if (rest === "off") {
        state.mode = "auto";
        success("Mode: auto.");
      } else if (rest === "clear") {
        state.chatHistory = [];
        success("Chat history cleared.");
      } else if (rest) {
        await runChat(state, rest);
      } else {
        warn("Usage: chat on|off|clear or chat <message>");
      }
      prompt();
      return;
    }
    if (line.startsWith("mode ")) {
      const rest = line.slice(5).trim().toLowerCase();
      if (rest === "auto" || rest === "chat" || rest === "build") {
        state.mode = rest as StudioState["mode"];
        success("Mode: " + rest + ".");
      } else {
        warn("Usage: mode auto|chat|build");
      }
      prompt();
      return;
    }
    if (line === "models") {
      try {
        const models = await groqListModels();
        console.log(models.map((m) => m.id).join("\n") || "(no models)");
      } catch (err) {
        uiError("Models fetch failed: " + (err as Error).message);
      }
      prompt();
      return;
    }
    if (line.startsWith("set ")) {
      const rest = line.slice(4).trim();
      const spaceIdx = rest.indexOf(" ");
      if (spaceIdx === -1) {
        console.log("Usage: set <key> <value>");
        prompt();
        return;
      }
      const key = rest.slice(0, spaceIdx);
      const value = rest.slice(spaceIdx + 1).trim();
      setConfigValue(state, key, value);
      console.log("Set " + key + ".");
      syncProject(state);
      prompt();
      return;
    }
    if (line.startsWith("lane ")) {
      const parts = line.split(/\s+/);
      if ((parts[1] || "").toLowerCase() !== "set" || !parts[2]) {
        warn("Usage: lane set hit|underground|battle");
        prompt();
        return;
      }
      const laneRaw = (parts[2] || "").toLowerCase();
      if (!["hit", "underground", "battle"].includes(laneRaw)) {
        warn("Lane must be hit, underground, or battle.");
        prompt();
        return;
      }
      const lane = laneRaw as Config["lane"];
      applyLaneStudioPreset(state, lane);
      syncProject(state);
      success("Lane set: " + lane + ".");
      prompt();
      return;
    }
    if (line.startsWith("disstrack")) {
      const rest = line.slice("disstrack".length).trim();
      const parsed = parseDisstrackArgs(rest);
      if (!parsed) {
        warn("Usage: disstrack <name> [details]");
        prompt();
        return;
      }
      applyLaneStudioPreset(state, "battle");
      state.config.prompt = buildDisstrackPrompt(parsed.name, parsed.details, parsed.fields);
      state.lastTarget = "song";
      rl.pause();
      const spinner = startSpinner("Generating diss track");
      try {
        await generateSong(state, "ai");
        stopSpinner(spinner, "Diss track generated");
        rl.resume();
        printLines(state.songLines, state.keepLines);
        syncProject(state);
      } catch (err) {
        stopSpinner(spinner, "Generation failed", false);
        rl.resume();
        uiError("Generation failed: " + (err as Error).message);
      }
      prompt();
      return;
    }
    if (line.startsWith("gen ")) {
      const parsed = parseGenCommand(line);
      const target = parsed.target;
      const mode = parsed.mode;
      if (parsed.topic) {
        if (target === "song") state.config.prompt = parsed.topic;
        if (target === "hook") state.hook.theme = parsed.topic;
        if (target === "punch") state.punch.topic = parsed.topic;
      }
      try {
        if (target === "song") {
        state.lastTarget = "song";
        rl.pause();
        const spinner = startSpinner("Generating song");
        await generateSong(state, mode);
        stopSpinner(spinner, "Song generated");
        rl.resume();
        printLines(state.songLines, state.keepLines);
      } else if (target === "hook") {
        state.lastTarget = "hook";
        rl.pause();
        const spinner = startSpinner("Generating hook");
        await generateHook(state, mode);
        stopSpinner(spinner, "Hook generated");
        rl.resume();
        printTextBlock(state.lastHook);
      } else if (target === "punch") {
        state.lastTarget = "punch";
        rl.pause();
        const spinner = startSpinner("Generating punchlines");
        await generatePunch(state, mode);
        stopSpinner(spinner, "Punchlines generated");
        rl.resume();
        printTextBlock(state.lastPunch);
      } else {
        warn("Unknown gen target.");
      }
    } catch (err) {
      uiError("Generation failed: " + (err as Error).message);
    }
      prompt();
      return;
    }
    if (line.startsWith("show ") || line.startsWith("print ")) {
      const target = line.split(/\s+/)[1];
      if (target === "song") printLines(state.songLines, state.keepLines);
      else if (target === "hook") printTextBlock(state.lastHook || "(no hook)");
      else if (target === "punch") printTextBlock(state.lastPunch || "(no punchlines)");
      else printTextBlock(state.lastOutput || "(no output)");
      prompt();
      return;
    }
    if (line.startsWith("load ")) {
      const arg = line.slice(5).trim();
      if (arg === "hook" || arg === "punch" || arg === "song") {
        const filePath = defaultExportFile(arg as "hook" | "punch" | "song");
        try {
          const text = fs.readFileSync(path.resolve(filePath), "utf8");
          if (arg === "hook") {
            state.lastHook = text.trim();
            state.lastOutput = state.lastHook;
          } else if (arg === "punch") {
            state.lastPunch = text.trim();
            state.lastOutput = state.lastPunch;
          } else {
            state.songLines = text.split(/\r?\n/);
            state.keepLines.clear();
            state.currentVerseStart = findLastVerseStart(state.songLines);
            state.lastOutput = text.trim();
          }
          success("Loaded " + filePath);
          syncProject(state);
        } catch (err) {
          uiError("Load failed: " + (err as Error).message);
        }
        prompt();
        return;
      }
      const filePath = arg;
      try {
        const text = fs.readFileSync(path.resolve(filePath), "utf8");
        state.songLines = text.split(/\r?\n/);
        state.keepLines.clear();
        state.currentVerseStart = findLastVerseStart(state.songLines);
        state.lastOutput = text.trim();
        success("Loaded " + filePath);
        syncProject(state);
      } catch (err) {
        uiError("Load failed: " + (err as Error).message);
      }
      prompt();
      return;
    }
    if (line.startsWith("save ")) {
      const arg = line.slice(5).trim();
      if (arg === "hook" || arg === "punch" || arg === "song") {
        const filePath = defaultExportFile(arg as "hook" | "punch" | "song");
        try {
          if (arg === "hook") {
            fs.writeFileSync(path.resolve(filePath), state.lastHook || "", "utf8");
          } else if (arg === "punch") {
            fs.writeFileSync(path.resolve(filePath), state.lastPunch || "", "utf8");
          } else {
            fs.writeFileSync(path.resolve(filePath), state.songLines.join("\n").trim(), "utf8");
          }
          success("Saved " + filePath);
        } catch (err) {
          uiError("Save failed: " + (err as Error).message);
        }
        prompt();
        return;
      }
      const filePath = arg;
      try {
        fs.writeFileSync(path.resolve(filePath), state.songLines.join("\n").trim(), "utf8");
        success("Saved " + filePath);
      } catch (err) {
        uiError("Save failed: " + (err as Error).message);
      }
      prompt();
      return;
    }
    if (line.startsWith("export ")) {
      const filePath = line.slice(7).trim();
      try {
        const dir = path.dirname(path.resolve(filePath));
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const tagged = applySunoTags(state.songLines);
        fs.writeFileSync(path.resolve(filePath), tagged.join("\n").trim(), "utf8");
        success("Exported " + filePath);
      } catch (err) {
        uiError("Export failed: " + (err as Error).message);
      }
      prompt();
      return;
    }
    if (line.startsWith("polish")) {
      const parts = line.split(/\s+/);
      const mode = parts[1] || "local";
      let rhymeCount = 2;
      const rhymeIdx = parts.indexOf("rhyme");
      if (rhymeIdx !== -1 && parts[rhymeIdx + 1]) {
        rhymeCount = clamp(Number(parts[rhymeIdx + 1]), 1, 4);
      }
      rl.pause();
      const spinner = startSpinner("Polishing lines");
      await polishSong(state, mode, rhymeCount);
      stopSpinner(spinner, "Polish complete");
      rl.resume();
      prompt();
      return;
    }
    if (line.startsWith("fix ")) {
      const target = line.split(/\s+/)[1];
      if (target === "fillers") {
        const fixed = fixFillersInVerses(state.songLines);
        state.songLines = fixed.map((line, idx) => (isKept(state, idx) ? state.songLines[idx] : line));
        state.lastOutput = state.songLines.join("\n").trim();
        success("Fillers removed.");
        syncProject(state);
      } else if (target === "nonhuman") {
        const fixed = fixNonHumanLines(state.songLines);
        state.songLines = fixed.map((line, idx) => (isKept(state, idx) ? state.songLines[idx] : line));
        state.lastOutput = state.songLines.join("\n").trim();
        success("Non-human lines fixed.");
        syncProject(state);
      } else {
        warn("Unknown fix target.");
      }
      prompt();
      return;
    }
    if (line.startsWith("reference")) {
      const rest = line.slice("reference".length).trim();
      const parts = rest.split(/\s+/).filter(Boolean);
      const action = (parts[0] || "status").toLowerCase();
      if (action === "status") {
        const stats = referenceStats();
        console.log("Reference hashes:");
        console.log("  Path: " + stats.path);
        console.log("  Lines: " + stats.lineCount);
        console.log("  Ngrams: " + stats.ngramCount);
      } else if (action === "load") {
        const filePath = parts.slice(1).join(" ");
        if (!filePath) {
          warn("Usage: reference load <file>");
        } else {
          try {
            const raw = fs.readFileSync(path.resolve(filePath), "utf8");
            const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
            const added = addReferenceLines(lines);
            success("Reference hashes updated. Added lines: " + added.addedLines + ", ngrams: " + added.addedNgrams);
          } catch (err) {
            uiError("Reference load failed: " + (err as Error).message);
          }
        }
      } else if (action === "add") {
        const text = parts.slice(1).join(" ").trim();
        if (!text) {
          warn("Usage: reference add <text>");
        } else {
          const added = addReferenceLines([text]);
          success("Reference hashes updated. Added lines: " + added.addedLines + ", ngrams: " + added.addedNgrams);
        }
      } else if (action === "clear") {
        clearReferenceGuard();
        success("Reference hashes cleared.");
      } else if (action === "path") {
        const stats = referenceStats();
        console.log(stats.path);
      } else {
        warn("Usage: reference status|load <file>|add <text>|clear");
      }
      prompt();
      return;
    }
    if (line.startsWith("copy")) {
      const rest = line.slice(4).trim();
      const payload = resolveCopyText(state, rest || "last");
      if (!payload || !payload.text) {
        warn("Nothing to copy.");
        prompt();
        return;
      }
      const ok = await copyTextToClipboard(payload.text);
      if (ok) success("Copied " + payload.label + " to clipboard.");
      else warn("Clipboard copy failed.");
      prompt();
      return;
    }
    if (line.startsWith("score")) {
      const rest = line.slice(5).trim().toLowerCase();
      let lines: string[] = [];
      if (rest === "verse") {
        lines = extractVerseLines(state.songLines, state.currentVerseStart ?? findLastVerseStart(state.songLines));
      } else if (rest === "last") {
        if (state.lastOutput) lines = state.lastOutput.split(/\r?\n/);
      } else {
        lines = state.songLines.length ? state.songLines : (state.lastOutput ? state.lastOutput.split(/\r?\n/) : []);
      }
      if (!lines.length) {
        warn("Nothing to score.");
        prompt();
        return;
      }
      const score = computeLaneScore(lines, state.config);
      console.log(JSON.stringify(score, null, 2));
      prompt();
      return;
    }
    if (line.startsWith("preset")) {
      const rest = line.slice("preset".length).trim().toLowerCase();
      if (rest === "battle-hard" || rest === "hard") {
        applyBattleHardPreset(state);
        syncProject(state);
        success("Preset applied: battle-hard (multi-pass " + LANE_DEFAULT_MULTI_PASS.battle + ").");
      } else if (rest === "battle") {
        applyLaneStudioPreset(state, "battle");
        syncProject(state);
        success("Preset applied: battle.");
      } else if (rest === "hit") {
        applyLaneStudioPreset(state, "hit");
        syncProject(state);
        success("Preset applied: hit.");
      } else if (rest === "underground") {
        applyLaneStudioPreset(state, "underground");
        syncProject(state);
        success("Preset applied: underground.");
      } else {
        warn("Usage: preset hit|underground|battle|battle-hard");
      }
      prompt();
      return;
    }
    if (line.startsWith("rhyme ")) {
      const parts = line.split(/\s+/);
      const kind = (parts[1] || "").toLowerCase();
      if (kind !== "sentence") {
        warn("Usage: rhyme sentence [count] [topic]");
        prompt();
        return;
      }
      const maybeCount = Number(parts[2]);
      const count = Number.isFinite(maybeCount) ? maybeCount : 4;
      const topic = parts.slice(Number.isFinite(maybeCount) ? 3 : 2).join(" ").trim();
      const lines = generateRhymeSentences(count, state.config, topic);
      state.lastOutput = lines.join("\n").trim();
      printLines(lines, state.keepLines);
      prompt();
      return;
    }
    if (line.startsWith("keep")) {
      const parts = line.split(/\s+/);
      const action = (parts[1] || "list").toLowerCase();
      if (action === "list") {
        listKept(state);
        prompt();
        return;
      }
      if (action === "clear") {
        state.keepLines.clear();
        success("Keep list cleared.");
        syncProject(state);
        prompt();
        return;
      }
      let mode = "toggle";
      let indexRaw = parts[1] || "";
      if (["add", "remove", "toggle", "set", "unset"].includes(action)) {
        mode = action;
        indexRaw = parts[2] || "";
      }
      const index = Number(indexRaw) - 1;
      if (!indexRaw || Number.isNaN(index)) {
        warn("Usage: keep <n> | keep add <n> | keep remove <n> | keep list | keep clear");
        prompt();
        return;
      }
      if (index < 0 || index >= state.songLines.length) {
        warn("Line index out of range.");
        prompt();
        return;
      }
      if (mode === "add" || mode === "set") toggleKeep(state, index, true);
      else if (mode === "remove" || mode === "unset") toggleKeep(state, index, false);
      else toggleKeep(state, index);
      success("Keep " + (index + 1) + (isKept(state, index) ? " enabled." : " disabled."));
      syncProject(state);
      prompt();
      return;
    }
    if (line.startsWith("target ")) {
      const parts = line.split(/\s+/);
      const action = (parts[1] || "").toLowerCase();
      if (action === "lock") {
        const value = (parts[2] || "").toLowerCase();
        const bool = parseBool(value);
        if (bool === null) {
          warn("Usage: target lock on|off");
        } else {
          state.targetLock = bool;
          success("Target lock " + (bool ? "enabled." : "disabled."));
        }
        prompt();
        return;
      }
      if (action === "set") {
        const target = (parts[2] || "").toLowerCase();
        if (target === "song" || target === "hook" || target === "punch") {
          state.lastTarget = target;
          success("Target set to " + target + ".");
        } else {
          warn("Usage: target set song|hook|punch");
        }
        prompt();
        return;
      }
      warn("Usage: target lock on|off | target set song|hook|punch");
      prompt();
      return;
    }
    if (line.startsWith("fx ")) {
      const mode = (line.split(/\s+/)[1] || "").toLowerCase();
      if (mode !== "max" && mode !== "low") {
        warn("Usage: fx max|low");
      } else {
        state.fxMode = mode as "max" | "low";
        success("FX mode set to " + mode + ".");
      }
      prompt();
      return;
    }
    if (line.startsWith("logo")) {
      const parts = line.split(/\s+/);
      const action = (parts[1] || "preview").toLowerCase();
      if (action === "preview") {
        await showLogoPreview("Studio mode");
        prompt();
        return;
      }
      if (action === "mode") {
        const mode = (parts[2] || "").toLowerCase();
        if (!["braille", "blocks"].includes(mode)) {
          warn("Usage: logo mode braille|blocks");
        } else {
          process.env.BARZ_LOGO_MODE = mode;
          success("Logo mode set to " + mode + ".");
        }
        prompt();
        return;
      }
      if (action === "width") {
        const value = Number(parts[2] || "");
        if (!Number.isFinite(value) || value < 24) {
          warn("Usage: logo width <number>");
        } else {
          process.env.BARZ_LOGO_WIDTH = String(Math.round(value));
          success("Logo width set to " + Math.round(value) + ".");
        }
        prompt();
        return;
      }
      if (action === "threshold") {
        const value = Number(parts[2] || "");
        if (!Number.isFinite(value) || value < 0 || value > 255) {
          warn("Usage: logo threshold <0-255>");
        } else {
          process.env.BARZ_LOGO_THRESHOLD = String(Math.round(value));
          success("Logo threshold set to " + Math.round(value) + ".");
        }
        prompt();
        return;
      }
      if (action === "path") {
        const filePath = parts.slice(2).join(" ").trim();
        if (!filePath) {
          warn("Usage: logo path <file>");
        } else {
          process.env.BARZ_LOGO_PATH = filePath;
          success("Logo path set.");
        }
        prompt();
        return;
      }
      if (action === "reset") {
        delete process.env.BARZ_LOGO_WIDTH;
        delete process.env.BARZ_LOGO_THRESHOLD;
        delete process.env.BARZ_LOGO_MODE;
        delete process.env.BARZ_LOGO_PATH;
        success("Logo settings reset to defaults.");
        prompt();
        return;
      }
      warn("Usage: logo preview|mode|width|threshold|path|reset");
      prompt();
      return;
    }
    if (line.startsWith("lora ")) {
      const parts = line.split(/\s+/);
      const action = (parts[1] || "").toLowerCase();
      if (action === "export") {
        const filePath = parts.slice(2).join(" ").trim();
        if (!filePath) {
          warn("Usage: lora export <file>");
          prompt();
          return;
        }
        try {
          const rows = buildLoraDataset(state);
          if (!rows.length) {
            warn("Nothing to export. Generate a song/hook/punch first.");
            prompt();
            return;
          }
          const payload = rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
          const resolved = path.resolve(filePath);
          const dir = path.dirname(resolved);
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(resolved, payload, "utf8");
          success("LoRA dataset saved: " + resolved);
        } catch (err) {
          uiError("LoRA export failed: " + (err as Error).message);
        }
        prompt();
        return;
      }
      if (action === "tune" || action === "init") {
        const tierRaw = (parts[2] || "").toLowerCase();
        const isUltraMax = ["ultra++", "ultra-plus-plus", "ultraplusplus", "beast", "maxxx"].includes(tierRaw);
        const isUltraPlus = ["ultra+", "ultra-plus", "ultraplus", "maxx"].includes(tierRaw);
        const isPro = tierRaw === "pro" || tierRaw === "advanced";
        const isUltra = tierRaw === "ultra" || tierRaw === "max";
        const baseModel = (isPro || isUltra || isUltraPlus || isUltraMax ? parts[3] : parts[2])
          || process.env.BARZ_LORA_BASE_MODEL
          || "openai/gpt-oss-20b";
        const datasetPath = path.resolve("exports/barz_lora.jsonl");
        const configPath = path.resolve(
          isUltraMax
            ? "exports/barz_axolotl_ultra_max.yml"
            : isUltraPlus
              ? "exports/barz_axolotl_ultra_plus.yml"
              : isUltra
                ? "exports/barz_axolotl_ultra.yml"
                : isPro
                  ? "exports/barz_axolotl_pro.yml"
                  : "exports/barz_axolotl.yml"
        );
        const outputDir = path.resolve(
          isUltraMax
            ? "exports/barz_lora_ultra_max_out"
            : isUltraPlus
              ? "exports/barz_lora_ultra_plus_out"
              : isUltra
                ? "exports/barz_lora_ultra_out"
                : isPro
                  ? "exports/barz_lora_pro_out"
                  : "exports/barz_lora_out"
        );
        try {
          const rows = buildLoraDataset(state);
          if (!rows.length) {
            warn("Nothing to tune. Generate a song/hook/punch first.");
            prompt();
            return;
          }
          const payload = rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
          if (!fs.existsSync(path.dirname(datasetPath))) fs.mkdirSync(path.dirname(datasetPath), { recursive: true });
          fs.writeFileSync(datasetPath, payload, "utf8");
          const config = isUltraMax
            ? buildAxolotlConfigUltraMax(baseModel, datasetPath, outputDir)
            : isUltraPlus
              ? buildAxolotlConfigUltraPlus(baseModel, datasetPath, outputDir)
              : isUltra
                ? buildAxolotlConfigUltra(baseModel, datasetPath, outputDir)
                : isPro
                  ? buildAxolotlConfigPro(baseModel, datasetPath, outputDir)
                  : buildAxolotlConfig(baseModel, datasetPath, outputDir);
          fs.writeFileSync(configPath, config, "utf8");
          success(
            "LoRA prep complete (" +
              (isUltraMax ? "ultra++" : isUltraPlus ? "ultra+" : isUltra ? "ultra" : isPro ? "pro" : "basic") +
              ")."
          );
          info("Dataset: " + datasetPath);
          info("Config:  " + configPath);
          info("Run: axolotl train " + configPath);
        } catch (err) {
          uiError("LoRA tune prep failed: " + (err as Error).message);
        }
        prompt();
        return;
      }
      warn("Usage: lora export <file> | lora tune [pro|ultra|ultra+|ultra++] [base-model]");
      prompt();
      return;
    }
    if (line.startsWith("random")) {
      const parts = line.split(/\s+/);
      const action = (parts[1] || "once").toLowerCase();
      const levelRaw = (parts[2] || "random").toLowerCase();
      const level = (["simple", "medium", "complex", "random", "mix"].includes(levelRaw)
        ? (levelRaw as RandomLevel)
        : "random");
      if (action === "start") {
        const count = Number(parts[3] || state.randomCount || 1);
        startRandomWords(state, rl, level, count);
      } else if (action === "stop") {
        stopRandomWords(state);
        success("Random words stopped.");
      } else if (action === "once") {
        const count = Number(parts[3] || 1);
        const words = pickRandomWords(level, count);
        console.log(formatRandomWords(words));
      } else if (action === "count") {
        const count = Number(parts[2] || 1);
        if (!Number.isFinite(count) || count < 1) {
          warn("Usage: random count <n>");
        } else {
          state.randomCount = Math.min(12, Math.round(count));
          success("Random count set to " + state.randomCount + ".");
        }
      } else {
        warn("Usage: random start [level] [count] | random stop | random once [level] [count] | random count <n>");
      }
      prompt();
      return;
    }
    if (line.startsWith("project ")) {
      const parts = line.split(/\s+/);
      const action = (parts[1] || "").toLowerCase();
      const name = parts[2] || "";
      if (action === "list") {
        const names = listProjects();
        console.log(names.length ? names.join("\n") : "(no projects)");
      } else if (action === "new" || action === "init") {
        if (!name) {
          warn("Usage: project new <name>");
        } else {
          const project = createProject(name);
          const projPath = resolveProjectPath(name);
          attachProject(state, project, projPath);
          syncProject(state);
          success("Project created: " + name);
        }
      } else if (action === "load") {
        if (!name) {
          warn("Usage: project load <name>");
        } else {
          const project = loadProject(name);
          if (!project) {
            warn("Project not found.");
          } else {
            const projPath = resolveProjectPath(name);
            attachProject(state, project, projPath);
            success("Project loaded: " + name);
          }
        }
      } else if (action === "save") {
        const target = name || state.projectPath || "";
        if (!target) {
          warn("No project set. Use: project new <name>");
        } else {
          if (!state.project) {
            const project = createProject(target);
            const projPath = resolveProjectPath(target);
            attachProject(state, project, projPath);
          }
          syncProject(state);
          success("Project saved.");
        }
      } else if (action === "path") {
        if (!name) {
          warn("Usage: project path <name>");
        } else {
          console.log(resolveProjectPath(name));
        }
      } else {
        warn("Unknown project command.");
      }
      prompt();
      return;
    }
    if (line.startsWith("voice ")) {
      const parts = line.split(/\s+/);
      const filePath = parts[1];
      const target = (parts[2] || "prompt").toLowerCase();
      if (!filePath) {
        warn("Usage: voice <file> [prompt|hook|punch|append]");
        prompt();
        return;
      }
      rl.pause();
      const spinner = startSpinner("Transcribing voice");
      try {
        const text = await groqTranscribeAudio(filePath);
        stopSpinner(spinner, "Voice transcribed");
        if (!text) {
          warn("No transcription returned.");
          rl.resume();
          prompt();
          return;
        }
        if (target === "prompt") {
          state.config.prompt = text;
          success("Prompt set from voice.");
        } else if (target === "append") {
          state.config.prompt = (state.config.prompt ? state.config.prompt + " " : "") + text;
          success("Prompt appended from voice.");
        } else if (target === "hook") {
          state.hook.theme = text;
          success("Hook theme set from voice.");
        } else if (target === "punch") {
          state.punch.topic = text;
          success("Punch topic set from voice.");
        } else {
          warn("Unknown target. Use prompt|hook|punch|append.");
        }
        syncProject(state);
      } catch (err) {
        stopSpinner(spinner, "Voice failed", false);
        uiError("Voice transcription failed: " + (err as Error).message);
      }
      rl.resume();
      prompt();
      return;
    }
    if (line.startsWith("speak")) {
      const parts = line.split(/\s+/);
      const filePath = parts[1] || "speech.mp3";
      const target = (parts[2] || "last").toLowerCase();
      let text = "";
      if (target === "song") text = state.songLines.join("\n").trim();
      else if (target === "hook") text = state.lastHook;
      else if (target === "punch") text = state.lastPunch;
      else text = state.lastOutput;
      if (!text.trim()) {
        warn("Nothing to speak. Generate or load content first.");
        prompt();
        return;
      }
      rl.pause();
      const spinner = startSpinner("Generating speech");
      try {
        await elevenSpeak(text, filePath);
        stopSpinner(spinner, "Speech saved to " + filePath);
      } catch (err) {
        stopSpinner(spinner, "Speech failed", false);
        uiError("TTS failed: " + (err as Error).message);
      }
      rl.resume();
      prompt();
      return;
    }
    if (line === "diagnose") {
      diagnoseSong(state);
      prompt();
      return;
    }
    if (line.startsWith("line ")) {
      const match = line.match(/^line\s+(\d+)\s+(\w+)\s*(.*)$/i);
      if (!match) {
        console.log("Usage: line <n> set <text> | line <n> fix | line <n> ai | line <n> diag");
        prompt();
        return;
      }
      const index = Number(match[1]) - 1;
      const action = match[2].toLowerCase();
      const rest = match[3] || "";
      if (action === "set") {
        updateLine(state, index, rest);
        success("Line updated.");
      } else if (action === "fix") {
        if (index < 0 || index >= state.songLines.length) {
          warn("Line index out of range.");
        } else {
          state.songLines[index] = localPolishLine(state.songLines[index], state.config, 2);
          success("Line fixed.");
        }
      } else if (action === "ai") {
        if (index < 0 || index >= state.songLines.length) {
          warn("Line index out of range.");
        } else {
          try {
            const usageBatch: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
            const reply = await polishLineGroq(
              state.songLines[index],
              state.config,
              2,
              state.model,
              (usage) => mergeUsage(usageBatch, usage)
            );
            state.songLines[index] = sanitizeGeneratedText(reply, state.config);
            success("Line polished.");
            if (usageBatch.totalTokens > 0) {
              reportUsage(state, usageBatch);
            }
          } catch (err) {
            uiError("AI polish failed: " + (err as Error).message);
          }
        }
      } else if (action === "diag") {
        if (index < 0 || index >= state.songLines.length) {
          warn("Line index out of range.");
        } else {
          const stats = buildDuplicateStats(state.songLines);
          const syllables = buildSyllableGroupInfo(state.songLines, state.config);
          const diag = getLineDiagnostics(state.songLines[index], index, state.config, stats, syllables);
          console.log(diag.length ? diag.map((d) => d.label).join("; ") : "Clean");
        }
      } else {
        console.log("Unknown line action.");
      }
      state.lastOutput = state.songLines.join("\n").trim();
      syncProject(state);
      prompt();
      return;
    }
    if (line === "quit" || line === "exit") {
      rl.close();
      return;
    }

    warn("Unknown command. Type 'help'.");
    prompt();
  });

  rl.on("close", () => {
    if (input.isTTY && typeof input.setRawMode === "function") {
      input.setRawMode(false);
    }
    stopRandomWords(state);
    if (state.uiServer) {
      state.uiServer.close();
      state.uiServer = null;
    }
    success("Studio closed.");
    process.exit(0);
  });
}
