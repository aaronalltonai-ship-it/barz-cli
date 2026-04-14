import { exec } from "child_process";
import http from "http";
import { AddressInfo } from "net";
import { DEFAULT_CONFIG } from "./defaults";
import {
  buildStructure,
  ensureLineCount,
  enforceRapMapSyllables,
  enforceVerseSyllableGroups,
  fixFillersInVerses,
  fixNonHumanLines,
  generateSectionLocal,
  hashString,
  mulberry32,
  sanitizeGeneratedLinesArray
} from "./engine";
import { generateSongGroq } from "./groq-generators";
import { applyLanePreset, buildSongBlueprint } from "./lanes";
import { mergeUsage, TokenUsage } from "./token-meter";
import { Config } from "./types";

type HorrorcoreForm = {
  concept: string;
  darkness: number;
  paranoia: number;
  imagery: number;
  battleEdge: number;
  language: "aggressive" | "explicit" | "clean";
  ai: boolean;
  model: string;
};

type HorrorcoreUiOptions = {
  host?: string;
  port?: number;
  model?: string;
  open?: boolean;
};

type HorrorcoreResult = {
  song: string;
  styleBrief: string;
  revisionKnobs: string[];
  cliMirror: string;
  title: string;
  anchor: string;
  mode: "ai" | "local" | "local-fallback";
  model: string;
  usage: TokenUsage;
  warning?: string;
};

const DEFAULT_FORM: HorrorcoreForm = {
  concept: "basement stairwell dread, bad sleep, cracked mirrors, cold metal resolve",
  darkness: 88,
  paranoia: 84,
  imagery: 92,
  battleEdge: 38,
  language: "aggressive",
  ai: true,
  model: ""
};

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function toNumber(value: unknown, fallback: number) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function compactWhitespace(value: string) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function parseForm(body: any, defaultModel: string): HorrorcoreForm {
  return {
    concept: compactWhitespace(body?.concept || DEFAULT_FORM.concept),
    darkness: clamp(toNumber(body?.darkness, DEFAULT_FORM.darkness), 0, 100),
    paranoia: clamp(toNumber(body?.paranoia, DEFAULT_FORM.paranoia), 0, 100),
    imagery: clamp(toNumber(body?.imagery, DEFAULT_FORM.imagery), 0, 100),
    battleEdge: clamp(toNumber(body?.battleEdge, DEFAULT_FORM.battleEdge), 0, 100),
    language: body?.language === "explicit" || body?.language === "clean" ? body.language : "aggressive",
    ai: typeof body?.ai === "boolean" ? body.ai : true,
    model: compactWhitespace(body?.model || defaultModel)
  };
}

function darknessFlavor(value: number) {
  if (value >= 85) return "bleak, predatory calm";
  if (value >= 65) return "cold, menacing";
  return "shadowy, tense";
}

function paranoiaFlavor(value: number) {
  if (value >= 85) return "sleep-starved paranoia with every pipe and footstep feeling alive";
  if (value >= 65) return "constant surveillance pressure and twitchy room energy";
  return "subtle unease with distant movement in the walls";
}

function battleFlavor(value: number) {
  if (value >= 75) return "with harder direct-address and sharper expose-the-fake posture";
  if (value >= 45) return "with occasional battle-grade directness in select bars";
  return "with atmosphere leading and only light confrontation";
}

function buildStyleBrief(form: HorrorcoreForm): string {
  const language =
    form.language === "explicit"
      ? "Fully explicit if needed, but still no slurs."
      : form.language === "clean"
        ? "Keep it dark and hard without profanity."
        : "Aggressive-cleanish with minimal profanity only when it sharpens a line.";
  return [
    "Dark-cinematic horrorcore.",
    "Mid-fast pacing with dense internals, clipped consonants, and unstable-but-controlled cadence.",
    "Tone stays " + darknessFlavor(form.darkness) + ", built on basement-stairwell dread, damp concrete, cold rails, cracked glass, and buzzing lights.",
    "The atmosphere leans into " + paranoiaFlavor(form.paranoia) + ".",
    "Imagery should stay concrete and visual, favoring objects, body language, and room detail over abstract bragging.",
    "Primary lane is underground " + battleFlavor(form.battleEdge) + ".",
    language,
    "No camp, no arena slogans, no stock battle cliches, no named-artist imitation."
  ].join(" ");
}

function buildPromptSeed(form: HorrorcoreForm): string {
  const concept = compactWhitespace(form.concept || DEFAULT_FORM.concept);
  const anchorBits = [
    concept,
    "cracked mirrors",
    "buzzing stairwell",
    "cold metal",
    "bad sleep"
  ];
  return anchorBits.filter(Boolean).slice(0, 5).join(", ");
}

function buildHorrorcoreConfig(form: HorrorcoreForm): Config {
  const cfg: Config = cloneJson(DEFAULT_CONFIG);
  applyLanePreset(cfg, null, null, "underground");
  cfg.prompt = buildPromptSeed(form);
  cfg.energy = "intense";
  cfg.perspective = "first";
  cfg.genre = "horrorcore";
  cfg.structure = "v1-h-v2-h-outro";
  cfg.explicit = form.language !== "clean";
  cfg.originalityThreshold = 0.68;
  cfg.syllableTarget.enabled = true;
  cfg.syllableTarget.count = form.battleEdge >= 60 ? 10 : 11;
  cfg.sliders.rhymeDensity = clamp(Math.round(78 + form.battleEdge * 0.12), 72, 95);
  cfg.sliders.internalDensity = clamp(Math.round(72 + form.paranoia * 0.14), 70, 96);
  cfg.sliders.wordplayDensity = clamp(Math.round(58 + form.battleEdge * 0.18), 56, 84);
  cfg.sliders.imageryIntensity = clamp(Math.round(form.imagery), 65, 100);
  cfg.sliders.narrativeComplexity = clamp(Math.round(58 + form.paranoia * 0.14), 55, 86);
  cfg.sliders.polishIntensity = 88;
  cfg.sliders.gangsterMeter = clamp(Math.round(18 + form.battleEdge * 0.32), 14, 52);
  cfg.sliders.idiomIntensity = 6;
  cfg.sliders.homophoneIntensity = 4;
  cfg.styleSample = buildStyleBrief(form);
  return cfg;
}

function buildRevisionKnobs(form: HorrorcoreForm): string[] {
  const knobs = [
    "More unhinged: push the paranoia and room-noise imagery further without turning campy.",
    "More punchline-heavy: raise the battle edge and tighten the line endings.",
    form.language === "clean"
      ? "Rougher language: switch to aggressive-cleanish for a harder bite."
      : "Cleaner version: keep the menace and strip the profanity further."
  ];
  if (form.imagery < 88) {
    knobs.push("More visual detail: turn the imagery slider up for denser object-level scenes.");
  } else {
    knobs.push("Drier mix: reduce some imagery and let the cadence hit harder.");
  }
  return knobs;
}

function createCliMirror(form: HorrorcoreForm, cfg: Config, model: string) {
  const parts = [
    "node dist/index.js generate song",
    "--lane underground",
    "--genre horrorcore",
    "--energy intense",
    "--perspective first",
    "--structure v1-h-v2-h-outro",
    cfg.explicit ? "--explicit" : "--clean",
    "--prompt " + JSON.stringify(cfg.prompt),
    "--imagery " + String(cfg.sliders.imageryIntensity),
    "--internal " + String(cfg.sliders.internalDensity),
    "--wordplay " + String(cfg.sliders.wordplayDensity),
    "--narrative " + String(cfg.sliders.narrativeComplexity),
    "--gangster " + String(cfg.sliders.gangsterMeter),
    "--style " + JSON.stringify(buildStyleBrief(form)),
    "--model " + JSON.stringify(model)
  ];
  return parts.join(" ");
}

function buildTitle(prompt: string) {
  const cleaned = compactWhitespace(prompt || "");
  if (!cleaned) return "Untitled Draft";
  return cleaned.split(/\s+/).slice(0, 5).join(" ");
}

function generateSongLocal(cfg: Config): string {
  const sections = buildStructure(cfg.structure);
  const blueprint = buildSongBlueprint(cfg, sections);
  const seed = hashString(cfg.prompt + Date.now());
  const rng = mulberry32(seed);
  const output: string[] = [];
  output.push("Title: " + (blueprint.titleConcept || buildTitle(cfg.prompt)));
  output.push("");
  for (const section of sections) {
    output.push("[" + section.name + "]");
    const fallback = generateSectionLocal(section, cfg, rng, blueprint);
    let lines = ensureLineCount(fallback, section.lines, fallback);
    if (/^verse/i.test(section.name)) {
      if (cfg.rapMap) {
        lines = enforceRapMapSyllables(lines, cfg, rng);
      } else if (cfg.syllableTarget.enabled) {
        lines = enforceVerseSyllableGroups(lines, cfg, rng);
      }
    }
    lines = sanitizeGeneratedLinesArray(lines, cfg);
    output.push(...lines);
    output.push("");
  }
  return output.join("\n").trim();
}

function postProcessSong(text: string): string {
  let lines = String(text || "").split(/\r?\n/);
  lines = fixFillersInVerses(lines);
  lines = fixNonHumanLines(lines);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function generateHorrorcoreSong(form: HorrorcoreForm, model: string): Promise<HorrorcoreResult> {
  const cfg = buildHorrorcoreConfig(form);
  const blueprint = buildSongBlueprint(cfg, buildStructure(cfg.structure));
  const usage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  let warning = "";
  let mode: HorrorcoreResult["mode"] = form.ai ? "ai" : "local";
  let text = "";
  if (form.ai) {
    try {
      text = await generateSongGroq(cfg, model, (batch) => mergeUsage(usage, batch));
    } catch (err) {
      warning = err instanceof Error ? err.message : String(err);
      mode = "local-fallback";
      text = generateSongLocal(cfg);
    }
  } else {
    text = generateSongLocal(cfg);
  }
  text = postProcessSong(text);
  return {
    song: text,
    styleBrief: buildStyleBrief(form),
    revisionKnobs: buildRevisionKnobs(form),
    cliMirror: createCliMirror(form, cfg, model),
    title: blueprint.titleConcept || buildTitle(cfg.prompt),
    anchor: blueprint.hookAnchor,
    mode,
    model,
    usage,
    warning
  };
}

function json(res: http.ServerResponse, status: number, payload: unknown) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function html(res: http.ServerResponse, body: string) {
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

async function readJsonBody(req: http.IncomingMessage) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1024 * 1024) {
      throw new Error("Request body too large");
    }
  }
  return raw ? JSON.parse(raw) : {};
}

function tryOpenBrowser(url: string) {
  const command = process.platform === "win32"
    ? `start "" "${url}"`
    : process.platform === "darwin"
      ? `open "${url}"`
      : `xdg-open "${url}"`;
  exec(command, () => {
    // Ignore open failures; the URL is still printed.
  });
}

function buildAppHtml(defaultModel: string): string {
  const initial = JSON.stringify({ ...DEFAULT_FORM, model: defaultModel });
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Barz Horrorcore Forge</title>
  <style>
    :root{--bg:#080808;--panel:rgba(15,15,15,.92);--line:rgba(255,255,255,.08);--text:#f4efe6;--muted:#aea495;--rust:#c45e2d;--acid:#a6dc63;--blood:#661717;--mono:"Cascadia Code","Consolas",monospace;--display:"Bahnschrift Condensed","Arial Narrow",sans-serif;--body:"Segoe UI Variable","Trebuchet MS",sans-serif}
    *{box-sizing:border-box}html,body{margin:0;min-height:100%;background:var(--bg);color:var(--text);font-family:var(--body)}
    body::before{content:"";position:fixed;inset:0;background:radial-gradient(circle at 15% 15%,rgba(196,94,45,.22),transparent 24%),radial-gradient(circle at 85% 10%,rgba(166,220,99,.12),transparent 18%),radial-gradient(circle at 50% 100%,rgba(102,23,23,.24),transparent 30%),repeating-linear-gradient(180deg,rgba(255,255,255,.02) 0,rgba(255,255,255,.02) 1px,transparent 1px,transparent 4px);pointer-events:none}
    .shell{display:grid;grid-template-columns:minmax(320px,410px) minmax(0,1fr);min-height:100vh}
    .rail{padding:28px 24px;background:linear-gradient(180deg,rgba(10,10,10,.96),rgba(10,10,10,.88));border-right:1px solid var(--line)}
    .stage{padding:28px;display:grid;gap:18px;grid-template-rows:auto auto minmax(0,1fr)}
    .eyebrow{display:inline-block;padding:6px 10px;border:1px solid rgba(255,255,255,.1);font-size:11px;letter-spacing:.22em;text-transform:uppercase;color:var(--acid);margin-bottom:12px}
    h1,h2,h3,label{margin:0;font-family:var(--display);text-transform:uppercase;letter-spacing:.05em}
    h1{font-size:clamp(42px,6vw,78px);line-height:.92;max-width:8ch}
    .brand p,.hero p,.panel p,.field-note,.knobs li{color:var(--muted);line-height:1.45}
    .brand p{max-width:33ch}
    .controls{display:grid;gap:18px}.group{border-top:1px solid var(--line);padding-top:16px}
    .field{display:grid;gap:8px;margin-bottom:14px}label{font-size:13px;color:#f3d9c9}
    textarea,input[type=text],select{width:100%;padding:14px;border:1px solid rgba(255,255,255,.08);background:rgba(255,255,255,.03);color:var(--text);font:inherit;outline:none}
    textarea{min-height:120px;resize:vertical}
    textarea:focus,input[type=text]:focus,select:focus{border-color:rgba(166,220,99,.45);background:rgba(255,255,255,.05)}
    .range-row{display:grid;grid-template-columns:1fr auto;align-items:center;gap:12px}.range-row output{font-family:var(--mono);color:var(--acid)}
    input[type=range]{width:100%;appearance:none;height:2px;background:linear-gradient(90deg,var(--rust),var(--acid));outline:none}
    input[type=range]::-webkit-slider-thumb{appearance:none;width:18px;height:18px;border-radius:50%;background:#f3e7d4;border:2px solid #111;box-shadow:0 0 0 4px rgba(166,220,99,.14)}
    .toggle{display:flex;gap:10px;align-items:center;color:var(--muted);font-size:14px}.toggle input{width:18px;height:18px;accent-color:var(--rust)}
    .row{display:flex;gap:10px;flex-wrap:wrap}.status{min-height:18px;font-size:13px;color:var(--acid);margin-top:10px}.status.warn{color:#f3bc93}
    button{border:0;cursor:pointer;padding:14px 16px;font:inherit;text-transform:uppercase;letter-spacing:.08em;transition:transform .14s ease,opacity .14s ease}
    button:hover{transform:translateY(-1px)}button:disabled{opacity:.55;cursor:wait;transform:none}.primary{background:linear-gradient(135deg,var(--rust),#9f3e1b);color:#fff4ea}.ghost{background:rgba(255,255,255,.04);color:var(--text);border:1px solid rgba(255,255,255,.1)}
    .hero,.panel{background:var(--panel);border:1px solid var(--line);box-shadow:0 20px 60px rgba(0,0,0,.34)}
    .hero{padding:24px;background:radial-gradient(circle at 85% 15%,rgba(166,220,99,.1),transparent 18%),radial-gradient(circle at 10% 85%,rgba(196,94,45,.14),transparent 20%),rgba(12,12,12,.96)}
    .hero-title{font-family:var(--display);font-size:clamp(34px,5vw,60px);line-height:.96;text-transform:uppercase;max-width:11ch}
    .meta{display:flex;flex-wrap:wrap;gap:10px}.chip{padding:9px 12px;border:1px solid rgba(255,255,255,.08);font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:#d6cebf;background:rgba(255,255,255,.03)}
    .panels{display:grid;grid-template-columns:1.2fr .8fr;gap:18px;min-height:0}.lyrics-panel{display:grid;grid-template-rows:auto minmax(0,1fr)}
    .panel-head{padding:18px 20px 10px;display:flex;justify-content:space-between;gap:12px;align-items:flex-start;border-bottom:1px solid var(--line)}
    .panel-body{padding:18px 20px 22px;min-height:0}.lyrics{margin:0;white-space:pre-wrap;font-family:var(--mono);font-size:14px;line-height:1.52;max-height:calc(100vh - 310px);overflow:auto}
    .brief{font-size:15px;line-height:1.55;color:#e6decf}.knobs{display:grid;gap:10px;margin:0;padding-left:18px}.cmd{display:block;white-space:pre-wrap;word-break:break-word;font-family:var(--mono);font-size:13px;line-height:1.5;background:rgba(0,0,0,.28);padding:14px;border-left:3px solid rgba(166,220,99,.55)}
    @media (max-width:1080px){.shell{grid-template-columns:1fr}.rail{border-right:0;border-bottom:1px solid var(--line)}.panels{grid-template-columns:1fr}.lyrics{max-height:none}}
  </style>
</head>
<body>
  <div class="shell">
    <aside class="rail">
      <div class="brand">
        <div class="eyebrow">Barz Web UI</div>
        <h1>Horrorcore Forge</h1>
        <p>Generate basement-dread horrorcore songs with Barz, tuned for concrete imagery, bad-sleep tension, and hard controlled cadence.</p>
      </div>
      <div class="controls">
        <div class="group">
          <div class="field">
            <label for="concept">Concept Seed</label>
            <textarea id="concept" placeholder="Describe the room, dread, and mood."></textarea>
            <div class="field-note">Rooms, objects, and pressure points work better than abstract slogans.</div>
          </div>
        </div>
        <div class="group">
          <div class="field"><div class="range-row"><label for="darkness">Darkness</label><output id="darkness-value">88</output></div><input id="darkness" type="range" min="0" max="100" value="88" /></div>
          <div class="field"><div class="range-row"><label for="paranoia">Paranoia</label><output id="paranoia-value">84</output></div><input id="paranoia" type="range" min="0" max="100" value="84" /></div>
          <div class="field"><div class="range-row"><label for="imagery">Imagery</label><output id="imagery-value">92</output></div><input id="imagery" type="range" min="0" max="100" value="92" /></div>
          <div class="field"><div class="range-row"><label for="battleEdge">Battle Edge</label><output id="battleEdge-value">38</output></div><input id="battleEdge" type="range" min="0" max="100" value="38" /></div>
        </div>
        <div class="group">
          <div class="field">
            <label for="language">Language</label>
            <select id="language">
              <option value="aggressive">Aggressive-cleanish</option>
              <option value="explicit">Fully explicit</option>
              <option value="clean">Radio clean</option>
            </select>
          </div>
          <div class="field"><label for="model">Model</label><input id="model" type="text" placeholder="Default model" /></div>
          <label class="toggle"><input id="ai" type="checkbox" checked /><span>Use AI generation first, then fall back locally if needed</span></label>
        </div>
        <div class="group">
          <div class="row">
            <button id="generate" class="primary">Generate Song</button>
            <button id="randomize" class="ghost" type="button">Randomize Seed</button>
          </div>
          <div class="status" id="status"></div>
        </div>
      </div>
    </aside>
    <main class="stage">
      <section class="hero">
        <div class="eyebrow">Output Direction</div>
        <div class="hero-title" id="heroTitle">Basement breathing under bad lights</div>
        <p id="heroBrief">Dark-cinematic horrorcore with concrete imagery and atmosphere-first menace.</p>
      </section>
      <div class="meta">
        <div class="chip" id="modeChip">Mode: waiting</div>
        <div class="chip" id="titleChip">Title: not generated</div>
        <div class="chip" id="anchorChip">Hook anchor: pending</div>
        <div class="chip" id="usageChip">Tokens: 0</div>
      </div>
      <div class="panels">
        <section class="panel lyrics-panel">
          <div class="panel-head">
            <div><div class="eyebrow">Lyrics</div><h2>Generated Song</h2></div>
            <div class="row">
              <button id="copyLyrics" class="ghost" type="button">Copy</button>
              <button id="downloadLyrics" class="ghost" type="button">Download</button>
            </div>
          </div>
          <div class="panel-body"><pre class="lyrics" id="lyrics">Press Generate Song to build a horrorcore draft.</pre></div>
        </section>
        <div style="display:grid;gap:18px;">
          <section class="panel"><div class="panel-head"><div><div class="eyebrow">Style Brief</div><h2>Session Tone</h2></div></div><div class="panel-body"><div class="brief" id="styleBrief"></div></div></section>
          <section class="panel"><div class="panel-head"><div><div class="eyebrow">Revision Knobs</div><h2>Next Passes</h2></div></div><div class="panel-body"><ul class="knobs" id="revisionKnobs"></ul></div></section>
          <section class="panel"><div class="panel-head"><div><div class="eyebrow">CLI Mirror</div><h2>Equivalent Command</h2></div></div><div class="panel-body"><code class="cmd" id="cliMirror">Waiting for first generation.</code></div></section>
        </div>
      </div>
    </main>
  </div>
  <script>
    const initial=${initial};
    const presets=[
      "basement stairwell dread, bad sleep, cracked mirrors, cold metal resolve",
      "moldy apartment hallway, dead bulb flicker, chain lock paranoia, distant sirens",
      "boiler room heat, rust flakes, wet concrete, no sleep, jaw locked tight",
      "laundry room shadows, busted vent, night shift exhaustion, back door rattle"
    ];
    const byId=(id)=>document.getElementById(id);
    const concept=byId("concept"), darkness=byId("darkness"), paranoia=byId("paranoia"), imagery=byId("imagery"), battleEdge=byId("battleEdge"), language=byId("language"), ai=byId("ai"), model=byId("model"), statusEl=byId("status"), generateBtn=byId("generate");
    const syncOutput=(input)=>{ byId(input.id+"-value").value=input.value; byId(input.id+"-value").textContent=input.value; };
    const collectForm=()=>({ concept:concept.value.trim(), darkness:Number(darkness.value), paranoia:Number(paranoia.value), imagery:Number(imagery.value), battleEdge:Number(battleEdge.value), language:language.value, ai:Boolean(ai.checked), model:model.value.trim() });
    function darknessFlavor(v){ if(v>=85) return "bleak, predatory calm"; if(v>=65) return "cold, menacing"; return "shadowy, tense"; }
    function paranoiaFlavor(v){ if(v>=85) return "sleep-starved paranoia"; if(v>=65) return "constant surveillance pressure"; return "uneasy room-noise tension"; }
    function battleFlavor(v){ if(v>=75) return "hard expose-the-fake directness"; if(v>=45) return "occasional battle-grade directness"; return "atmosphere-first menace"; }
    function renderLiveBrief(){
      const form=collectForm();
      const hero=(form.concept||initial.concept).split(",").slice(0,2).join(" • ").replace(/\\s+/g," ").trim();
      byId("heroTitle").textContent=hero||"Basement breathing under bad lights";
      byId("heroBrief").textContent="Dark-cinematic horrorcore with "+darknessFlavor(form.darkness)+", "+paranoiaFlavor(form.paranoia)+", and "+battleFlavor(form.battleEdge)+".";
      byId("styleBrief").textContent="Dark-cinematic horrorcore. Mid-fast pacing, dense internals, clipped consonants, basement dread, and concrete imagery. Tone stays "+darknessFlavor(form.darkness)+" with "+paranoiaFlavor(form.paranoia)+". Battle edge leans toward "+battleFlavor(form.battleEdge)+".";
    }
    function setStatus(text, warn){ statusEl.textContent=text||""; statusEl.className=warn?"status warn":"status"; }
    function renderResult(result){
      byId("lyrics").textContent=result.song||"";
      byId("styleBrief").textContent=result.styleBrief||"";
      byId("cliMirror").textContent=result.cliMirror||"";
      byId("modeChip").textContent="Mode: "+result.mode;
      byId("titleChip").textContent="Title: "+result.title;
      byId("anchorChip").textContent="Hook anchor: "+result.anchor;
      byId("usageChip").textContent="Tokens: "+((result.usage&&result.usage.totalTokens)||0);
      const knobs=byId("revisionKnobs"); knobs.innerHTML="";
      (result.revisionKnobs||[]).forEach((item)=>{ const li=document.createElement("li"); li.textContent=item; knobs.appendChild(li); });
      setStatus(result.warning ? "Generated with warning: "+result.warning : "Song generated.", Boolean(result.warning));
    }
    async function runGenerate(){
      const payload=collectForm();
      generateBtn.disabled=true; setStatus("Generating horrorcore draft...");
      try{
        const response=await fetch("/api/generate",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
        const result=await response.json();
        if(!response.ok) throw new Error(result.error||"Generation failed");
        renderResult(result);
      }catch(error){
        setStatus(String(error&&error.message?error.message:error), true);
      }finally{
        generateBtn.disabled=false;
      }
    }
    function randomizeSeed(){
      concept.value=presets[Math.floor(Math.random()*presets.length)];
      darkness.value=String(74+Math.floor(Math.random()*23));
      paranoia.value=String(62+Math.floor(Math.random()*35));
      imagery.value=String(76+Math.floor(Math.random()*25));
      battleEdge.value=String(18+Math.floor(Math.random()*46));
      [darkness,paranoia,imagery,battleEdge].forEach(syncOutput);
      renderLiveBrief(); setStatus("Seed randomized.");
    }
    async function copyLyrics(){
      const text=byId("lyrics").textContent||""; if(!text.trim()) return;
      try{ await navigator.clipboard.writeText(text); setStatus("Lyrics copied."); }catch{ setStatus("Clipboard copy failed.", true); }
    }
    function downloadLyrics(){
      const text=byId("lyrics").textContent||""; if(!text.trim()) return;
      const blob=new Blob([text],{type:"text/plain;charset=utf-8"}); const url=URL.createObjectURL(blob); const a=document.createElement("a");
      a.href=url; a.download="barz-horrorcore-song.txt"; a.click(); setTimeout(()=>URL.revokeObjectURL(url),1500); setStatus("Download started.");
    }
    concept.value=initial.concept; model.value=initial.model||""; darkness.value=String(initial.darkness); paranoia.value=String(initial.paranoia); imagery.value=String(initial.imagery); battleEdge.value=String(initial.battleEdge); language.value=initial.language; ai.checked=Boolean(initial.ai);
    [darkness,paranoia,imagery,battleEdge].forEach((input)=>{ syncOutput(input); input.addEventListener("input",()=>{ syncOutput(input); renderLiveBrief(); }); });
    concept.addEventListener("input",renderLiveBrief); language.addEventListener("change",renderLiveBrief);
    byId("generate").addEventListener("click",runGenerate); byId("randomize").addEventListener("click",randomizeSeed); byId("copyLyrics").addEventListener("click",copyLyrics); byId("downloadLyrics").addEventListener("click",downloadLyrics);
    renderLiveBrief();
  </script>
</body>
</html>`;
}

export async function startHorrorcoreUi(options: HorrorcoreUiOptions = {}) {
  const host = options.host || "127.0.0.1";
  const port = typeof options.port === "number" ? options.port : 3217;
  const defaultModel = options.model || "";
  const server = http.createServer(async (req, res) => {
    try {
      const method = req.method || "GET";
      const url = req.url || "/";
      if (method === "GET" && url === "/") {
        html(res, buildAppHtml(defaultModel));
        return;
      }
      if (method === "GET" && url === "/health") {
        json(res, 200, { ok: true, app: "barz-horrorcore-ui" });
        return;
      }
      if (method === "POST" && url === "/api/generate") {
        const body = await readJsonBody(req);
        const form = parseForm(body, defaultModel);
        const result = await generateHorrorcoreSong(form, form.model || defaultModel);
        json(res, 200, result);
        return;
      }
      json(res, 404, { error: "Not found" });
    } catch (err) {
      json(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });

  const address = server.address() as AddressInfo | null;
  const actualHost = address?.address && address.address !== "::" ? address.address : host;
  const url = "http://" + actualHost + ":" + String(address?.port || port);
  console.log("Horrorcore UI ready at " + url);
  if (options.open !== false) {
    tryOpenBrowser(url);
  }
  return { server, url };
}
