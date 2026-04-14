import fs from "fs";
import path from "path";

type Stats = {
  files: number;
  rawLines: number;
  keptLines: number;
  droppedLines: number;
  slurReplacements: number;
  explicitReplacements: number;
  violenceReplacements: number;
  samples: number;
};

const args = process.argv.slice(2);
const inputPath = args[0] || "D:\\Downloads\\transcripts";
const outJsonl = args[1] || "exports/barz_lora.jsonl";
const outLines = args[2] || "exports/barz_reference_lines.txt";
const linesPerSample = Math.max(4, Math.min(24, Number(args[3] || "8")));

const SYSTEM_PROMPT =
  "You are Barz CLI, a rap-writing assistant. Write original, high-quality rap lyrics with strong imagery, internal rhymes, and natural voice. Avoid corny lines. Avoid slurs and explicit threats.";
const USER_PROMPTS = [
  "Write an original rap verse with vivid imagery and internal rhymes.",
  "Write a rap verse with tight flow and natural voice.",
  "Write a gritty rap verse with layered rhymes and strong cadence."
];

const SLUR_WORDS = [
  "fag", "faggot", "faggots", "dyke", "tranny", "trannies", "nigger", "nigga", "niggas", "niggers",
  "spic", "spics", "wetback", "wetbacks", "kike", "kikes", "chink", "chinks", "gook", "gooks",
  "coon", "coons", "raghead", "ragheads", "towelhead", "towelheads"
];
const EXPLICIT_WORDS = [
  "rape", "raped", "raping", "rapist", "cum", "cumming", "ejaculate", "ejaculating", "dick", "cock",
  "pussy", "blowjob", "blowjobs", "suck", "sucking"
];
const VIOLENCE_WORDS = [
  "kill", "killed", "killing", "murder", "murdered", "murdering", "shoot", "shot", "shooting",
  "stab", "stabbed", "stabbing", "gun", "guns", "knife", "knives", "bullet", "bullets", "blood",
  "die", "dead"
];

const SLUR_REGEX = new RegExp("\\b(" + SLUR_WORDS.join("|") + ")\\b", "ig");
const EXPLICIT_REGEX = new RegExp("\\b(" + EXPLICIT_WORDS.join("|") + ")\\b", "ig");
const VIOLENCE_REGEX = new RegExp("\\b(" + VIOLENCE_WORDS.join("|") + ")\\b", "ig");

function listFiles(entry: string): string[] {
  if (!fs.existsSync(entry)) return [];
  const stat = fs.statSync(entry);
  if (stat.isFile()) return [entry];
  const out: string[] = [];
  const items = fs.readdirSync(entry);
  items.forEach((item) => {
    const full = path.join(entry, item);
    const childStat = fs.statSync(full);
    if (childStat.isDirectory()) {
      out.push(...listFiles(full));
    } else if (childStat.isFile() && full.toLowerCase().endsWith(".txt")) {
      out.push(full);
    }
  });
  return out;
}

function splitToLines(text: string): string[] {
  const normalized = String(text || "").replace(/\r/g, "");
  const chunks = normalized.split(/\n+/).flatMap((chunk) => {
    const trimmed = chunk.trim();
    if (!trimmed) return [];
    return trimmed.split(/(?<=[.!?])\s+/);
  });
  const lines: string[] = [];
  chunks.forEach((chunk) => {
    const cleaned = chunk
      .replace(/[“”]/g, "\"")
      .replace(/[‘’]/g, "'")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) return;
    const parts = cleaned.split(/\s*[,;:]\s+/).filter(Boolean);
    parts.forEach((part) => {
      const line = part.trim();
      if (line) lines.push(line);
    });
  });
  return lines;
}

function sanitizeLine(line: string, stats: Stats): string | null {
  let cleaned = line
    .replace(/^[\"'`]+/, "")
    .replace(/[\"'`]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  if (SLUR_REGEX.test(cleaned)) {
    stats.slurReplacements += 1;
    cleaned = cleaned.replace(SLUR_REGEX, "[SLUR]");
  }
  if (EXPLICIT_REGEX.test(cleaned)) {
    stats.explicitReplacements += 1;
    cleaned = cleaned.replace(EXPLICIT_REGEX, "[EXPLICIT]");
  }
  if (VIOLENCE_REGEX.test(cleaned)) {
    stats.violenceReplacements += 1;
    cleaned = cleaned.replace(VIOLENCE_REGEX, "[REDACTED]");
  }
  cleaned = cleaned.replace(/\s+/g, " ").trim();
  const wordCount = cleaned.split(/\s+/).filter(Boolean).length;
  if (wordCount < 3) return null;
  return cleaned;
}

function chunkLines(lines: string[], size: number): string[][] {
  const out: string[][] = [];
  for (let i = 0; i + size <= lines.length; i += size) {
    out.push(lines.slice(i, i + size));
  }
  return out;
}

function buildDataset(): { rows: Array<{ messages: Array<{ role: string; content: string }> }>; lines: string[]; stats: Stats } {
  const stats: Stats = {
    files: 0,
    rawLines: 0,
    keptLines: 0,
    droppedLines: 0,
    slurReplacements: 0,
    explicitReplacements: 0,
    violenceReplacements: 0,
    samples: 0
  };
  const rows: Array<{ messages: Array<{ role: string; content: string }> }> = [];
  const keptLines: string[] = [];
  const files = listFiles(inputPath);
  stats.files = files.length;
  files.forEach((file) => {
    const raw = fs.readFileSync(file, "utf8");
    const lines = splitToLines(raw);
    stats.rawLines += lines.length;
    lines.forEach((line) => {
      const cleaned = sanitizeLine(line, stats);
      if (!cleaned) {
        stats.droppedLines += 1;
        return;
      }
      keptLines.push(cleaned);
      stats.keptLines += 1;
    });
  });

  const chunks = chunkLines(keptLines, linesPerSample);
  let promptIdx = 0;
  chunks.forEach((chunk) => {
    if (chunk.length < 4) return;
    rows.push({
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: USER_PROMPTS[promptIdx % USER_PROMPTS.length] },
        { role: "assistant", content: chunk.join("\n").trim() }
      ]
    });
    promptIdx += 1;
  });
  stats.samples = rows.length;
  return { rows, lines: keptLines, stats };
}

function ensureDir(filePath: string) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

const { rows, lines, stats } = buildDataset();
ensureDir(outJsonl);
ensureDir(outLines);
const payload = rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
fs.writeFileSync(path.resolve(outJsonl), payload, "utf8");
fs.writeFileSync(path.resolve(outLines), lines.join("\n") + "\n", "utf8");

console.log("Barz LoRA dataset built.");
console.log("Input: " + inputPath);
console.log("Files: " + stats.files);
console.log("Raw lines: " + stats.rawLines);
console.log("Kept lines: " + stats.keptLines);
console.log("Dropped lines: " + stats.droppedLines);
console.log("Slur replacements: " + stats.slurReplacements);
console.log("Explicit replacements: " + stats.explicitReplacements);
console.log("Violence replacements: " + stats.violenceReplacements);
console.log("Samples: " + stats.samples);
console.log("JSONL: " + path.resolve(outJsonl));
console.log("Reference lines: " + path.resolve(outLines));
