import { Command } from "commander";
import dotenv from "dotenv";
import fs from "fs";
import path from "path";
import {
  applySunoTags,
  buildDuplicateStats,
  buildSyllableGroupInfo,
  getLineDiagnostics,
  localGenerateHook,
  localGeneratePunchlines,
  localPolishLine,
  fixFillersInVerses,
  fixNonHumanLines
} from "./engine";
import { DEFAULT_CONFIG, DEFAULT_HOOK, DEFAULT_PUNCH } from "./defaults";
import { Config, HookContext, PunchContext } from "./types";
import { generateSongGroq, generateHookGroq, generatePunchGroq, polishLineGroq } from "./groq-generators";
import { runStudio } from "./studio";
import { showSplash, startSpinner, stopSpinner, transition, error as uiError, colorizeRhymes } from "./ui";
import { groqTranscribeAudio } from "./groq-whisper";
import { elevenSpeak } from "./elevenlabs";
import { ProjectState, createProject, loadProject, saveProject, listProjects, resolveProjectPath, makeCacheKey } from "./project-store";
import { TokenUsage, createTokenStats, addUsage, mergeUsage, getTokenBudget, inferContextLimit, checkBudget, checkContext, formatUsage, estimateCost, formatCost } from "./token-meter";
import { groqListModels } from "./groq-models";
import { getLicenseStatus, setLicenseKey, clearLicense, setLifetimeOwner, clearLifetimeOwner } from "./license";
import { applyLanePreset, buildSongBlueprint, normalizeLane } from "./lanes";
import { startBarzUi } from "./barz-ui";
import { startHorrorcoreUi } from "./horrorcore-ui";

dotenv.config();

const DEFAULT_MODEL = process.env.GROQ_CHAT_MODEL || "llama-3.3-70b-versatile";
const DEFAULT_VOICE_MODEL = process.env.GROQ_WHISPER_MODEL || "whisper-large-v3";
const DEFAULT_ELEVEN_VOICE = process.env.ELEVENLABS_VOICE_ID || "EXAVITQu4vr4xnSDxMaL";
const DEFAULT_ELEVEN_MODEL = process.env.ELEVENLABS_MODEL || "eleven_turbo_v2";
const DEFAULT_ENV_FILE = process.env.BARZ_ENV_FILE_DEFAULT
  || process.env.ACLI_ENV_FILE_DEFAULT
  || "D:\\online-store\\.env.local";

function toNumber(value: unknown, fallback: number): number {
  const num = Number(value);
  return Number.isNaN(num) ? fallback : num;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function parseBool(value: string): boolean | null {
  const normalized = value.toLowerCase();
  if (["true", "on", "yes", "1"].includes(normalized)) return true;
  if (["false", "off", "no", "0"].includes(normalized)) return false;
  return null;
}

function buildConfigFromOptions(options: Record<string, any>, base?: Config): Config {
  const cfg: Config = cloneJson(base || DEFAULT_CONFIG);
  if (!cfg.reasoning) cfg.reasoning = {};
  const lane = normalizeLane(options.lane || cfg.lane || DEFAULT_CONFIG.lane, DEFAULT_CONFIG.lane);
  if (!base || options.lane) {
    applyLanePreset(cfg, null, null, lane);
  }
  cfg.lane = lane;
  if (options.prompt) cfg.prompt = String(options.prompt);
  if (options.energy) cfg.energy = options.energy;
  if (options.perspective) cfg.perspective = options.perspective;
  if (options.genre) cfg.genre = options.genre;
  if (options.structure) cfg.structure = options.structure;
  if (options.engine) cfg.engine = options.engine;
  if (options.rapmap) cfg.rapMap = String(options.rapmap);
  if (typeof options.explicit === "boolean") cfg.explicit = options.explicit;
  if (typeof options.corny === "boolean") cfg.cornyFilter = options.corny;
  if (typeof options.originality === "boolean") cfg.originalityGuard = options.originality;
  if (typeof options.originalityThreshold !== "undefined") {
    const raw = Number(options.originalityThreshold);
    if (!Number.isNaN(raw)) cfg.originalityThreshold = Math.min(1, Math.max(0.3, raw));
  }
  if (options.syllables) {
    cfg.syllableTarget.enabled = true;
    cfg.syllableTarget.count = clamp(toNumber(options.syllables, cfg.syllableTarget.count), 6, 20);
  }
  if (options.rhyme) cfg.sliders.rhymeDensity = clamp(toNumber(options.rhyme, cfg.sliders.rhymeDensity), 0, 100);
  if (options.internal) cfg.sliders.internalDensity = clamp(toNumber(options.internal, cfg.sliders.internalDensity), 0, 100);
  if (options.wordplay) cfg.sliders.wordplayDensity = clamp(toNumber(options.wordplay, cfg.sliders.wordplayDensity), 0, 100);
  if (options.imagery) cfg.sliders.imageryIntensity = clamp(toNumber(options.imagery, cfg.sliders.imageryIntensity), 0, 100);
  if (options.narrative) cfg.sliders.narrativeComplexity = clamp(toNumber(options.narrative, cfg.sliders.narrativeComplexity), 0, 100);
  if (options.polish) cfg.sliders.polishIntensity = clamp(toNumber(options.polish, cfg.sliders.polishIntensity), 0, 100);
  if (options.gangster) cfg.sliders.gangsterMeter = clamp(toNumber(options.gangster, cfg.sliders.gangsterMeter), 0, 100);
  if (typeof options.idioms !== "undefined") {
    cfg.sliders.idiomIntensity = clamp(toNumber(options.idioms, cfg.sliders.idiomIntensity), 0, 100);
  }
  if (typeof options.homophones !== "undefined") {
    cfg.sliders.homophoneIntensity = clamp(toNumber(options.homophones, cfg.sliders.homophoneIntensity), 0, 100);
  }
  if (typeof options.style !== "undefined") cfg.styleSample = String(options.style || "");
  if (typeof options.styleFile !== "undefined") cfg.styleSample = readFileText(options.styleFile);
  if (options.reasoningFormat) cfg.reasoning.format = String(options.reasoningFormat).toLowerCase() as Config["reasoning"]["format"];
  if (typeof options.includeReasoning !== "undefined") {
    const bool = parseBool(String(options.includeReasoning));
    if (bool !== null) cfg.reasoning.include = bool;
  }
  if (options.reasoningEffort) cfg.reasoning.effort = String(options.reasoningEffort).toLowerCase() as Config["reasoning"]["effort"];
  return cfg;
}

function readFileText(filePath?: string): string {
  if (!filePath) return "";
  return fs.readFileSync(path.resolve(filePath), "utf8");
}

async function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
    process.stdin.resume();
  });
}

async function loadInputText(filePath?: string): Promise<string> {
  if (filePath) return readFileText(filePath);
  if (!process.stdin.isTTY) return await readStdin();
  return "";
}

function writeOutput(text: string, outPath?: string, echoPath = false) {
  if (outPath) {
    const resolved = path.resolve(outPath);
    fs.writeFileSync(resolved, text, "utf8");
    if (echoPath) {
      console.log("Saved: " + resolved);
      console.log(text);
    }
  } else {
    process.stdout.write(text + "\n");
  }
}

function splitLines(text: string): string[] {
  return String(text || "").split(/\r?\n/);
}

function shouldDecorateOutput(options: Record<string, any>): boolean {
  return !options.json && !options.out;
}

function applyCliKeys(argv: string[]) {
  const readValue = (flag: string) => {
    const exact = argv.indexOf(flag);
    if (exact !== -1 && argv[exact + 1]) return argv[exact + 1];
    const withEq = argv.find((arg) => arg.startsWith(flag + "="));
    if (withEq) return withEq.slice(flag.length + 1);
    return "";
  };
  const groqKey = readValue("--groq-key");
  if (groqKey) process.env.GROQ_API_KEY = groqKey;
  const elevenKey = readValue("--eleven-key");
  if (elevenKey) process.env.ELEVENLABS_API_KEY = elevenKey;
}

function loadEnvFileFromArgs(argv: string[]) {
  const readValue = (flag: string) => {
    const exact = argv.indexOf(flag);
    if (exact !== -1 && argv[exact + 1]) return argv[exact + 1];
    const withEq = argv.find((arg) => arg.startsWith(flag + "="));
    if (withEq) return withEq.slice(flag.length + 1);
    return "";
  };
  const envFile = readValue("--env-file")
    || process.env.BARZ_ENV_FILE
    || process.env.ACLI_ENV_FILE
    || "";
  const resolved = envFile ? path.resolve(envFile) : path.resolve(DEFAULT_ENV_FILE);
  if (!fs.existsSync(resolved)) return;
  dotenv.config({ path: resolved, override: false });
}

function loadProjectForOptions(options: Record<string, any>): ProjectState | null {
  if (!options.project) return null;
  return loadProject(options.project) || createProject(String(options.project));
}

function saveProjectForOptions(project: ProjectState | null, options: Record<string, any>) {
  if (!project || !options.project) return;
  saveProject(project, options.project);
}

function assertReasoningConfig(cfg: Config) {
  if (cfg.reasoning?.format && typeof cfg.reasoning.include === "boolean") {
    throw new Error("include_reasoning cannot be used with reasoning_format.");
  }
  if (cfg.reasoning?.format) {
    const allowed = ["parsed", "raw", "hidden"];
    if (!allowed.includes(cfg.reasoning.format)) {
      throw new Error("reasoning_format must be parsed, raw, or hidden.");
    }
  }
  if (cfg.reasoning?.effort) {
    const allowed = ["none", "default", "low", "medium", "high"];
    if (!allowed.includes(cfg.reasoning.effort)) {
      throw new Error("reasoning_effort must be none, default, low, medium, or high.");
    }
  }
}

function reportUsage(
  usage: TokenUsage,
  model: string,
  project: ProjectState | null
) {
  const contextLimit = inferContextLimit(model);
  const contextCheck = checkContext(usage, contextLimit);
  const budget = getTokenBudget();
  const { costUsd, pricing } = estimateCost(usage, model);
  const usageWithCost = pricing ? { ...usage, costUsd } : usage;
  const stats = project ? project.usage : createTokenStats();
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
    console.log(line + " - " + (budgetCheck.message || contextCheck.message));
  } else {
    console.log(line);
  }
}

// groq generators live in ./groq-generators

const program = new Command();
program
  .name("barz")
  .description("Barz CLI - Groq-powered rap writing")
  .version("0.1.0");

program.option("--model <model>", "Groq model", DEFAULT_MODEL);
program.option("--groq-key <key>", "Groq API key (optional)");
program.option("--eleven-key <key>", "ElevenLabs API key (optional)");
program.option("--env-file <path>", "Load env vars from file (optional)");

function addConfigOptions(cmd: Command) {
  return cmd
    .option("--lane <lane>", "Lane: hit|underground|battle")
    .option("--prompt <text>", "Song prompt")
    .option("--energy <energy>", "Energy: focused|intense|smooth|uplift")
    .option("--perspective <perspective>", "Perspective")
    .option("--genre <genre>", "Genre")
    .option("--structure <structure>", "Structure")
    .option("--engine <engine>", "Engine: barz|rapbots")
    .option("--rapmap <pattern>", "Rapmap (e.g., 5a 5a 6b 6b)")
    .option("--explicit", "Allow explicit language")
    .option("--clean", "Force clean language")
    .option("--corny", "Enable corny filter")
    .option("--no-corny", "Disable corny filter")
    .option("--originality", "Enable originality guard")
    .option("--no-originality", "Disable originality guard")
    .option("--originality-threshold <value>", "Originality similarity threshold (0.3-1.0)")
    .option("--syllables <count>", "Target syllables per line")
    .option("--rhyme <value>", "Rhyme density (0-100)")
    .option("--internal <value>", "Internal rhyme density (0-100)")
    .option("--wordplay <value>", "Wordplay density (0-100)")
    .option("--imagery <value>", "Imagery intensity (0-100)")
    .option("--narrative <value>", "Narrative complexity (0-100)")
    .option("--polish <value>", "Polish intensity (0-100)")
    .option("--gangster <value>", "Gangster meter (0-100)")
    .option("--idioms <value>", "Idiom intensity (0-100)")
    .option("--homophones <value>", "Homophone intensity (0-100)")
    .option("--style <text>", "Style anchor text")
    .option("--style-file <path>", "Style anchor file")
    .option("--reasoning-format <format>", "Reasoning format: parsed|raw|hidden")
    .option("--include-reasoning <bool>", "Include reasoning: true|false")
    .option("--reasoning-effort <effort>", "Reasoning effort: none|default|low|medium|high")
    .option("--project <name>", "Project name or path")
    .option("--voice <path>", "Voice input audio file (Groq Whisper)")
    .option("--voice-model <model>", "Whisper model")
    .option("--voice-lang <lang>", "Whisper language hint (optional)")
    .option("--voice-prompt <text>", "Whisper prompt hint (optional)");
}

const generate = program.command("generate").description("Generate rap content");

addConfigOptions(generate.command("song")
  .description("Generate a full song")
  .option("--json", "Output JSON")
  .option("--out <file>", "Write output to file"))
  .action(async (options) => {
    const project = loadProjectForOptions(options);
    const cfg = buildConfigFromOptions(options, project ? project.config : undefined);
    if (options.clean) cfg.explicit = false;
    if (options.explicit) cfg.explicit = true;
    assertReasoningConfig(cfg);
    if (options.voice) {
      const voiceSpinner = shouldDecorateOutput(options) ? startSpinner("Transcribing voice") : null;
      try {
        const voiceText = await groqTranscribeAudio(options.voice, {
          model: options.voiceModel || DEFAULT_VOICE_MODEL,
          language: options.voiceLang,
          prompt: options.voicePrompt
        });
        cfg.prompt = voiceText || cfg.prompt;
        stopSpinner(voiceSpinner, "Voice transcribed");
      } catch (err) {
        stopSpinner(voiceSpinner, "Voice transcription failed", false);
        uiError("Voice transcription failed: " + (err as Error).message);
      }
    }
    const model = options.model || DEFAULT_MODEL;
    const decorate = shouldDecorateOutput(options);
    const spinner = decorate ? startSpinner("Generating song") : null;
    let text = "";
    const usageBatch: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    try {
      if (project) {
        const cacheKey = makeCacheKey("song", { cfg, model });
        if (project.cache[cacheKey]) {
          text = project.cache[cacheKey];
        } else {
          text = await generateSongGroq(cfg, model, (usage) => mergeUsage(usageBatch, usage));
          project.cache[cacheKey] = text;
        }
      } else {
        text = await generateSongGroq(cfg, model, (usage) => mergeUsage(usageBatch, usage));
      }
      stopSpinner(spinner, "Song ready");
    } catch (err) {
      stopSpinner(spinner, "Generation failed", false);
      uiError("Song generation failed: " + (err as Error).message);
      return;
    }
    if (decorate) await transition("Rendering output");
    const outputText = decorate ? colorizeRhymes(text) : text;
    if (usageBatch.totalTokens > 0) {
      reportUsage(usageBatch, model, project);
    }
    if (project) {
      project.config = cfg;
      project.songLines = text.split(/\r?\n/);
      project.lastOutput = text;
      saveProjectForOptions(project, options);
    }
    if (options.json) {
      writeOutput(JSON.stringify({ song: text }, null, 2), options.out);
      return;
    }
    writeOutput(outputText, options.out);
  });

addConfigOptions(generate.command("hook")
  .description("Generate a hook")
  .option("--theme <text>", "Hook theme")
  .option("--keywords <list>", "Comma-separated keywords")
  .option("--mood <mood>", "Hook mood")
  .option("--bars <count>", "Bars")
  .option("--call-response", "Call and response")
  .option("--json", "Output JSON")
  .option("--out <file>", "Write output to file"))
  .action(async (options) => {
    const project = loadProjectForOptions(options);
    const cfg = buildConfigFromOptions(options, project ? project.config : undefined);
    if (options.clean) cfg.explicit = false;
    if (options.explicit) cfg.explicit = true;
    assertReasoningConfig(cfg);
    let voiceTheme = "";
    if (options.voice) {
      const voiceSpinner = shouldDecorateOutput(options) ? startSpinner("Transcribing voice") : null;
      try {
        voiceTheme = await groqTranscribeAudio(options.voice, {
          model: options.voiceModel || DEFAULT_VOICE_MODEL,
          language: options.voiceLang,
          prompt: options.voicePrompt
        });
        stopSpinner(voiceSpinner, "Voice transcribed");
      } catch (err) {
        stopSpinner(voiceSpinner, "Voice transcription failed", false);
        uiError("Voice transcription failed: " + (err as Error).message);
      }
    }
    const hookBase = cloneJson(project ? project.hook : DEFAULT_HOOK);
    if (!project || options.lane) {
      applyLanePreset(cfg, hookBase, null, cfg.lane);
    }
    const hookCtx: HookContext = {
      theme: voiceTheme || options.theme || hookBase.theme,
      keywords: options.keywords || hookBase.keywords || "",
      mood: options.mood || hookBase.mood,
      bars: clamp(toNumber(options.bars, hookBase.bars), 2, 16),
      callResponse: typeof options.callResponse === "boolean" ? Boolean(options.callResponse) : hookBase.callResponse
    };
    const model = options.model || DEFAULT_MODEL;
    const decorate = shouldDecorateOutput(options);
    const spinner = decorate ? startSpinner("Generating hook") : null;
    let text = "";
    const usageBatch: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    try {
      if (project) {
        const cacheKey = makeCacheKey("hook", { cfg, hookCtx, model });
        if (project.cache[cacheKey]) {
          text = project.cache[cacheKey];
        } else {
          text = await generateHookGroq(hookCtx, cfg, model, (usage) => mergeUsage(usageBatch, usage));
          project.cache[cacheKey] = text;
        }
      } else {
        text = await generateHookGroq(hookCtx, cfg, model, (usage) => mergeUsage(usageBatch, usage));
      }
      stopSpinner(spinner, "Hook ready");
    } catch (err) {
      stopSpinner(spinner, "Hook generation failed", false);
      uiError("Hook generation failed: " + (err as Error).message);
    }
    if (!text) {
      const blueprint = buildSongBlueprint({ ...cfg, prompt: hookCtx.theme || cfg.prompt }, [{ name: "Hook", lines: hookCtx.bars }]);
      text = localGenerateHook(hookCtx, cfg, blueprint);
    }
    if (decorate) await transition("Rendering output");
    const outputText = decorate ? colorizeRhymes(text) : text;
    if (usageBatch.totalTokens > 0) {
      reportUsage(usageBatch, model, project);
    }
    if (project) {
      project.config = cfg;
      project.hook = hookCtx;
      project.lastHook = text;
      project.lastOutput = text;
      saveProjectForOptions(project, options);
    }
    if (options.json) {
      writeOutput(JSON.stringify({ hook: text }, null, 2), options.out);
      return;
    }
    writeOutput(outputText, options.out);
  });

addConfigOptions(generate.command("punch")
  .description("Generate punchline setups")
  .option("--topic <text>", "Punch topic")
  .option("--keywords <list>", "Comma-separated keywords")
  .option("--setup <length>", "short|medium|long")
  .option("--count <count>", "Number of punchlines")
  .option("--angle <angle>", "Angle")
  .option("--tone <tone>", "Tone")
  .option("--json", "Output JSON")
  .option("--out <file>", "Write output to file"))
  .action(async (options) => {
    const project = loadProjectForOptions(options);
    const cfg = buildConfigFromOptions(options, project ? project.config : undefined);
    if (options.clean) cfg.explicit = false;
    if (options.explicit) cfg.explicit = true;
    assertReasoningConfig(cfg);
    let voiceTopic = "";
    if (options.voice) {
      const voiceSpinner = shouldDecorateOutput(options) ? startSpinner("Transcribing voice") : null;
      try {
        voiceTopic = await groqTranscribeAudio(options.voice, {
          model: options.voiceModel || DEFAULT_VOICE_MODEL,
          language: options.voiceLang,
          prompt: options.voicePrompt
        });
        stopSpinner(voiceSpinner, "Voice transcribed");
      } catch (err) {
        stopSpinner(voiceSpinner, "Voice transcription failed", false);
        uiError("Voice transcription failed: " + (err as Error).message);
      }
    }
    const punchBase = cloneJson(project ? project.punch : DEFAULT_PUNCH);
    if (!project || options.lane) {
      applyLanePreset(cfg, null, punchBase, cfg.lane);
    }
    const punchCtx: PunchContext = {
      topic: voiceTopic || options.topic || punchBase.topic,
      keywords: options.keywords || punchBase.keywords || "",
      setup: (options.setup || punchBase.setup || "medium") as PunchContext["setup"],
      count: clamp(toNumber(options.count, punchBase.count), 1, 12),
      angle: options.angle || punchBase.angle,
      tone: options.tone || punchBase.tone
    };
    const model = options.model || DEFAULT_MODEL;
    const decorate = shouldDecorateOutput(options);
    const spinner = decorate ? startSpinner("Generating punchlines") : null;
    let text = "";
    const usageBatch: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    try {
      if (project) {
        const cacheKey = makeCacheKey("punch", { cfg, punchCtx, model });
        if (project.cache[cacheKey]) {
          text = project.cache[cacheKey];
        } else {
          text = await generatePunchGroq(punchCtx, cfg, model, (usage) => mergeUsage(usageBatch, usage));
          project.cache[cacheKey] = text;
        }
      } else {
        text = await generatePunchGroq(punchCtx, cfg, model, (usage) => mergeUsage(usageBatch, usage));
      }
      stopSpinner(spinner, "Punchlines ready");
    } catch (err) {
      stopSpinner(spinner, "Punchline generation failed", false);
      uiError("Punchline generation failed: " + (err as Error).message);
    }
    if (!text) {
      const blueprint = buildSongBlueprint({ ...cfg, prompt: punchCtx.topic || cfg.prompt }, [{ name: "Verse 1", lines: punchCtx.count + 1 }]);
      text = localGeneratePunchlines(punchCtx, cfg, blueprint);
    }
    if (decorate) await transition("Rendering output");
    const outputText = decorate ? colorizeRhymes(text) : text;
    if (usageBatch.totalTokens > 0) {
      reportUsage(usageBatch, model, project);
    }
    if (project) {
      project.config = cfg;
      project.punch = punchCtx;
      project.lastPunch = text;
      project.lastOutput = text;
      saveProjectForOptions(project, options);
    }
    if (options.json) {
      writeOutput(JSON.stringify({ punchlines: text }, null, 2), options.out);
      return;
    }
    writeOutput(outputText, options.out);
  });

program
  .command("polish")
  .description("Polish lines from a file or stdin")
  .option("--file <path>", "Input file")
  .option("--out <path>", "Output file")
  .option("--project <name>", "Project name or path")
  .option("--rhyme <count>", "Rhyme count per line", "2")
  .option("--ai", "Use Groq for polishing")
  .option("--json", "Output JSON")
  .action(async (options) => {
    const project = loadProjectForOptions(options);
    const cfg = buildConfigFromOptions(options, project ? project.config : undefined);
    assertReasoningConfig(cfg);
    const text = await loadInputText(options.file);
    if (!text.trim()) {
      throw new Error("No input provided. Use --file or pipe text to stdin.");
    }
    const lines = splitLines(text);
    const rhymeCount = clamp(toNumber(options.rhyme, 2), 1, 4);
    let outputLines: string[] = [];
    const usageBatch: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    if (options.ai) {
      const model = options.model || DEFAULT_MODEL;
      const decorate = shouldDecorateOutput(options);
      const spinner = decorate ? startSpinner("Polishing lines (AI)") : null;
      for (const line of lines) {
        if (!line.trim() || /^\\[.*\\]$/.test(line.trim())) {
          outputLines.push(line);
          continue;
        }
        try {
          const reply = await polishLineGroq(line, cfg, rhymeCount, model, (usage) => mergeUsage(usageBatch, usage));
          outputLines.push(reply);
        } catch {
          outputLines.push(localPolishLine(line, cfg, rhymeCount));
        }
      }
      stopSpinner(spinner, "Polish complete");
    } else {
      outputLines = lines.map((line) => {
        if (!line.trim() || /^\\[.*\\]$/.test(line.trim())) return line;
        return localPolishLine(line, cfg, rhymeCount);
      });
    }
    const outText = outputLines.join("\n").trim();
    if (shouldDecorateOutput(options)) await transition("Rendering output");
    const outputText = shouldDecorateOutput(options) ? colorizeRhymes(outText) : outText;
    if (usageBatch.totalTokens > 0) {
      reportUsage(usageBatch, options.model || DEFAULT_MODEL, project);
    }
    if (project) {
      project.config = cfg;
      project.songLines = outputLines;
      project.lastOutput = outText;
      saveProjectForOptions(project, options);
    }
    if (options.json) {
      writeOutput(JSON.stringify({ lines: outputLines }, null, 2), options.out);
    } else {
      writeOutput(outputText, options.out);
    }
  });

program
  .command("transcribe")
  .description("Transcribe audio with Groq Whisper")
  .option("--file <path>", "Audio file to transcribe")
  .option("--model <model>", "Whisper model", DEFAULT_VOICE_MODEL)
  .option("--language <lang>", "Language hint (optional)")
  .option("--prompt <text>", "Prompt hint (optional)")
  .option("--json", "Output JSON")
  .option("--out <file>", "Write output to file")
  .action(async (options) => {
    if (!options.file) {
      throw new Error("No input provided. Use --file <path>.");
    }
    const decorate = shouldDecorateOutput(options);
    const spinner = decorate ? startSpinner("Transcribing audio") : null;
    try {
      const text = await groqTranscribeAudio(options.file, {
        model: options.model || DEFAULT_VOICE_MODEL,
        language: options.language,
        prompt: options.prompt
      });
      stopSpinner(spinner, "Transcription ready");
      if (options.json) {
        writeOutput(JSON.stringify({ text }, null, 2), options.out);
      } else {
        writeOutput(text, options.out);
      }
    } catch (err) {
      stopSpinner(spinner, "Transcription failed", false);
      uiError("Transcription failed: " + (err as Error).message);
    }
  });

program
  .command("tts")
  .description("Generate speech with ElevenLabs")
  .option("--text <text>", "Text to speak")
  .option("--file <path>", "Read text from file")
  .option("--out <file>", "Output audio file", "speech.mp3")
  .option("--voice <id>", "ElevenLabs voice ID", DEFAULT_ELEVEN_VOICE)
  .option("--model <model>", "ElevenLabs model", DEFAULT_ELEVEN_MODEL)
  .option("--stability <value>", "Stability 0-1")
  .option("--similarity <value>", "Similarity boost 0-1")
  .option("--style <value>", "Style 0-1")
  .option("--no-speaker-boost", "Disable speaker boost")
  .action(async (options) => {
    let text = options.text || "";
    if (!text && options.file) {
      text = readFileText(options.file);
    }
    if (!text.trim()) {
      throw new Error("No input provided. Use --text or --file.");
    }
    const decorate = shouldDecorateOutput(options);
    const spinner = decorate ? startSpinner("Generating speech") : null;
    try {
      const outPath = await elevenSpeak(text, options.out, {
        voiceId: options.voice || DEFAULT_ELEVEN_VOICE,
        model: options.model || DEFAULT_ELEVEN_MODEL,
        stability: options.stability ? Number(options.stability) : undefined,
        similarity: options.similarity ? Number(options.similarity) : undefined,
        style: options.style ? Number(options.style) : undefined,
        speakerBoost: options.speakerBoost
      });
      stopSpinner(spinner, "Speech ready");
      if (!options.out) {
        writeOutput(outPath);
      }
    } catch (err) {
      stopSpinner(spinner, "Speech failed", false);
      uiError("TTS failed: " + (err as Error).message);
    }
  });

program
  .command("models")
  .description("List available Groq models")
  .option("--json", "Output JSON with model metadata")
  .option("--out <file>", "Write output to file")
  .action(async (options) => {
    try {
      const models = await groqListModels();
      if (options.json) {
        const payload = {
          fetchedAt: new Date().toISOString(),
          models
        };
        writeOutput(JSON.stringify(payload, null, 2), options.out);
      } else {
        writeOutput(models.map((m) => m.id).join("\n"), options.out);
      }
    } catch (err) {
      uiError((err as Error).message);
    }
  });

const licenseCmd = program.command("license").description("License management");
licenseCmd.command("status").action(() => {
  const status = getLicenseStatus();
  const view = {
    licenseKey: status.licenseKey || "",
    validUntil: status.validUntil || "",
    trialExpires: status.trialExpires || "",
    trialDaysLeft: status.trialDaysLeft || 0,
    plan: status.plan || "",
    ownerLifetime: Boolean((status as any).ownerLifetime),
    ownerUser: (status as any).ownerUser || ""
  };
  writeOutput(JSON.stringify(view, null, 2));
});
licenseCmd.command("set <key>").action((key) => {
  setLicenseKey(String(key));
  writeOutput("License key saved.");
});
licenseCmd.command("owner-lifetime [user]").action((user) => {
  setLifetimeOwner(user ? String(user) : undefined);
  writeOutput("Owner lifetime enabled" + (user ? " for " + String(user) : "") + ".");
});
licenseCmd.command("clear-owner").action(() => {
  clearLifetimeOwner();
  writeOutput("Owner lifetime cleared.");
});
licenseCmd.command("clear").action(() => {
  clearLicense();
  writeOutput("License cleared.");
});

const projectCmd = program.command("project").description("Project management");
projectCmd.command("list").action(() => {
  const names = listProjects();
  if (!names.length) {
    writeOutput("No projects found.");
    return;
  }
  writeOutput(names.join("\n"));
});
projectCmd.command("init <name>").action((name) => {
  const project = createProject(String(name));
  const saved = saveProject(project, String(name));
  writeOutput("Created " + saved);
});
projectCmd.command("show <name>").action((name) => {
  const project = loadProject(String(name));
  if (!project) {
    writeOutput("Project not found.");
    return;
  }
  writeOutput(JSON.stringify(project, null, 2));
});
projectCmd.command("path <name>").action((name) => {
  writeOutput(resolveProjectPath(String(name)));
});

program
  .command("diagnose")
  .description("Show diagnostics for each line")
  .option("--file <path>", "Input file")
  .action(async (options) => {
    const cfg = buildConfigFromOptions(options);
    const text = await loadInputText(options.file);
    if (!text.trim()) {
      throw new Error("No input provided. Use --file or pipe text to stdin.");
    }
    const lines = splitLines(text);
    const stats = buildDuplicateStats(lines);
    const syllables = buildSyllableGroupInfo(lines, cfg);
    lines.forEach((line, idx) => {
      if (!line.trim()) return;
      const diag = getLineDiagnostics(line, idx, cfg, stats, syllables);
      const label = diag.length ? diag.map((d) => d.label).join("; ") : "Clean";
      process.stdout.write("#" + (idx + 1) + " " + line + "\n  -> " + label + "\n");
    });
  });

program
  .command("fix")
  .description("Fix common issues")
  .option("--file <path>", "Input file")
  .option("--out <path>", "Output file")
  .option("--fillers", "Remove filler words")
  .option("--nonhuman", "Humanize templated lines")
  .action(async (options) => {
    const text = await loadInputText(options.file);
    if (!text.trim()) {
      throw new Error("No input provided. Use --file or pipe text to stdin.");
    }
    let lines = splitLines(text);
    if (options.fillers) lines = fixFillersInVerses(lines);
    if (options.nonhuman) lines = fixNonHumanLines(lines);
    writeOutput(lines.join("\n").trim(), options.out);
  });

program
  .command("export")
  .description("Export with Suno tags")
  .option("--file <path>", "Input file")
  .option("--out <path>", "Output file")
  .action(async (options) => {
    const text = await loadInputText(options.file);
    if (!text.trim()) {
      throw new Error("No input provided. Use --file or pipe text to stdin.");
    }
    const lines = splitLines(text);
    const tagged = applySunoTags(lines);
    writeOutput(tagged.join("\n").trim(), options.out);
  });

program
  .command("studio")
  .description("Interactive studio mode (chat + tool routing)")
  .option("--model <model>", "Groq model", DEFAULT_MODEL)
  .option("--project <name>", "Project name or path")
  .action(async (options) => {
    await runStudio({ model: options.model || DEFAULT_MODEL, project: options.project });
  });

program
  .command("ui")
  .description("Open the full local Barz web UI")
  .option("--model <model>", "Groq model", DEFAULT_MODEL)
  .option("--host <host>", "Host interface", "127.0.0.1")
  .option("--port <port>", "Port", "3218")
  .option("--no-open", "Do not auto-open the browser")
  .action(async (options) => {
    await startBarzUi({
      model: options.model || DEFAULT_MODEL,
      host: options.host || "127.0.0.1",
      port: typeof options.port !== "undefined" ? Number(options.port) : 3218,
      open: options.open
    });
  });

program
  .command("horror-ui")
  .description("Open the local horrorcore song web UI")
  .option("--model <model>", "Groq model", DEFAULT_MODEL)
  .option("--host <host>", "Host interface", "127.0.0.1")
  .option("--port <port>", "Port", "3217")
  .option("--no-open", "Do not auto-open the browser")
  .action(async (options) => {
    await startHorrorcoreUi({
      model: options.model || DEFAULT_MODEL,
      host: options.host || "127.0.0.1",
      port: options.port ? Number(options.port) : 3217,
      open: options.open
    });
  });

async function main() {
  const args = process.argv.slice(2);
  loadEnvFileFromArgs(args);
  applyCliKeys(args);
  if (args.length === 0) {
    await showSplash("BARZ CLI", "Studio mode");
    await runStudio({ model: DEFAULT_MODEL });
    return;
  }
  const isStudio = args.includes("studio");
  const skipSplash = args.includes("--json") || args.includes("--out") || args.includes("--help") || args.includes("-h");
  if (!skipSplash) {
    await showSplash("BARZ CLI", isStudio ? "Studio mode" : "Groq rap studio");
  }
  await program.parseAsync(process.argv);
}

main().catch((err) => {
  uiError(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
