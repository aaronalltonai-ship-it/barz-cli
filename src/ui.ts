import chalk from "chalk";
import fs from "fs";
import path from "path";
import gradient from "gradient-string";
import figlet from "figlet";
import logUpdate from "log-update";
import ora, { Ora } from "ora";
import cliSpinners from "cli-spinners";
import boxen from "boxen";
import cliCursor from "cli-cursor";
import { splitRhymeParts, isStrongRhymeChunk, isStrongNearChunk, RhymeParts } from "./rhyme";

const IS_TTY = Boolean(process.stdout.isTTY);
const UI_ENABLED = IS_TTY && !process.env.NO_COLOR && !process.env.ACLI_PLAIN && !process.env.BARZ_PLAIN;
const MOTION_ENABLED = UI_ENABLED && !process.env.ACLI_NO_ANIM && !process.env.BARZ_NO_ANIM;
const RHYME_COLOR_ENABLED = UI_ENABLED && !process.env.ACLI_NO_RHYME_COLOR && !process.env.BARZ_NO_RHYME_COLOR;
const DEFAULT_LOGO_FALLBACK = "D:\\Downloads\\96e0c5c3-1f2c-447c-9d05-24a3a3da7f10.PNG";
const LOGO_SPIN_DEFAULT_FRAMES = 20;
const LOGO_SPIN_DEFAULT_DELAY = 45;
const ANSI_REGEX = /\x1b\[[0-9;]*m/g;
const OSC_LINK_REGEX = /\x1b]8;;[^\x1b]*\x1b\\/g;

function parseEnvBool(raw?: string): boolean | null {
  if (!raw) return null;
  const normalized = raw.toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return null;
}

function readLogoPath() {
  return process.env.BARZ_LOGO_PATH || process.env.ACLI_LOGO_PATH || DEFAULT_LOGO_FALLBACK;
}

function readLogoWidth() {
  const raw = process.env.BARZ_LOGO_WIDTH || process.env.ACLI_LOGO_WIDTH || "";
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function readLogoMode() {
  return (process.env.BARZ_LOGO_MODE || process.env.ACLI_LOGO_MODE || "braille").toLowerCase();
}

function readLogoThreshold() {
  const raw = process.env.BARZ_LOGO_THRESHOLD || process.env.ACLI_LOGO_THRESHOLD || "";
  const num = Number(raw);
  return Number.isFinite(num) ? num : null;
}

function readLogoSpinEnabled(): boolean {
  const raw = process.env.BARZ_LOGO_SPIN || process.env.ACLI_LOGO_SPIN;
  const parsed = parseEnvBool(raw);
  if (parsed !== null) return parsed;
  return true;
}

function readLogoSpinFrames(): number {
  const raw = process.env.BARZ_LOGO_SPIN_FRAMES || process.env.ACLI_LOGO_SPIN_FRAMES || "";
  const num = Number(raw);
  if (Number.isFinite(num)) return Math.max(6, Math.min(36, Math.round(num)));
  return LOGO_SPIN_DEFAULT_FRAMES;
}

function readLogoSpinDelay(): number {
  const raw = process.env.BARZ_LOGO_SPIN_DELAY || process.env.ACLI_LOGO_SPIN_DELAY || "";
  const num = Number(raw);
  if (Number.isFinite(num)) return Math.max(20, Math.min(120, Math.round(num)));
  return LOGO_SPIN_DEFAULT_DELAY;
}

function readLogoSpinDirection(): "cw" | "ccw" {
  const raw = (process.env.BARZ_LOGO_SPIN_DIR || process.env.ACLI_LOGO_SPIN_DIR || "cw").toLowerCase();
  return raw === "ccw" ? "ccw" : "cw";
}

function readLogoSpinMode(): "blocks" | "braille" {
  const raw = (process.env.BARZ_LOGO_SPIN_MODE || process.env.ACLI_LOGO_SPIN_MODE || "blocks").toLowerCase();
  return raw === "braille" ? "braille" : "blocks";
}

const palettePrimary = gradient(["#00E0FF", "#9B5BFF", "#FF7AD9"]);
const paletteAccent = gradient(["#FEE140", "#FA709A"]);

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildWaveFrame(tick: number, width: number) {
  const chars = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█", "▇", "▆", "▅", "▄", "▃", "▂"];
  const out: string[] = [];
  for (let i = 0; i < width; i += 1) {
    const phase = (i / width) * Math.PI * 2 + tick * 0.35;
    const idx = Math.round(((Math.sin(phase) + 1) / 2) * (chars.length - 1));
    out.push(chars[idx]);
  }
  return out.join("");
}

function buildEqFrame(tick: number, bars: number, height: number) {
  const heights: number[] = [];
  for (let i = 0; i < bars; i += 1) {
    const phase = (i / bars) * Math.PI * 2 + tick * 0.6;
    const base = (Math.sin(phase) + 1) / 2;
    const jitter = (Math.sin(phase * 3 + tick * 0.7) + 1) / 2;
    const level = (0.35 + 0.55 * base + 0.25 * jitter);
    heights.push(Math.max(1, Math.min(height, Math.round(level * height))));
  }
  const lines: string[] = [];
  for (let row = height; row >= 1; row -= 1) {
    let line = "";
    for (let i = 0; i < bars; i += 1) {
      line += heights[i] >= row ? "█" : " ";
      line += " ";
    }
    lines.push(line.trimEnd());
  }
  return lines.join("\n");
}

function buildEqFrameColored(tick: number, bars: number, height: number) {
  const heights: number[] = [];
  for (let i = 0; i < bars; i += 1) {
    const phase = (i / bars) * Math.PI * 2 + tick * 0.6;
    const base = (Math.sin(phase) + 1) / 2;
    const jitter = (Math.sin(phase * 3 + tick * 0.7) + 1) / 2;
    const level = (0.35 + 0.55 * base + 0.25 * jitter);
    heights.push(Math.max(1, Math.min(height, Math.round(level * height))));
  }
  const lines: string[] = [];
  for (let row = height; row >= 1; row -= 1) {
    let line = "";
    for (let i = 0; i < bars; i += 1) {
      const active = heights[i] >= row;
      if (active && UI_ENABLED) {
        const color = EQ_COLORS[i % EQ_COLORS.length];
        line += chalk.hex(color)("█");
      } else {
        line += active ? "█" : " ";
      }
      line += " ";
    }
    lines.push(line.trimEnd());
  }
  return lines.join("\n");
}

function clampByte(value: number) {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function luminance(r: number, g: number, b: number) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

async function renderLogoBraille(image: any, cols: number, colorizePixels = true): Promise<string> {
  const customWidth = readLogoWidth();
  const widthCells = customWidth
    ? customWidth
    : Math.max(36, Math.min(120, cols - 2));
  const pixelWidth = widthCells * 2;
  const pixelHeight = Math.max(16, Math.round((image.bitmap.height / image.bitmap.width) * pixelWidth));
  const rows = Math.max(4, Math.ceil(pixelHeight / 4));
  image.resize(pixelWidth, rows * 4, image.constructor.RESIZE_BICUBIC);
  const explicitThreshold = readLogoThreshold();
  let threshold = explicitThreshold ?? 48;
  if (explicitThreshold === null) {
    let sum = 0;
    let count = 0;
    for (let y = 0; y < rows * 4; y += 1) {
      for (let x = 0; x < pixelWidth; x += 1) {
        const { r, g, b, a } = image.constructor.intToRGBA(image.getPixelColor(x, y));
        if (a < 24) continue;
        sum += luminance(r, g, b);
        count += 1;
      }
    }
    const avg = count ? sum / count : 80;
    threshold = clampByte(avg * 0.65);
  }
  const DOTS = [
    [0x01, 0x08],
    [0x02, 0x10],
    [0x04, 0x20],
    [0x40, 0x80]
  ];
  const lines: string[] = [];
  for (let row = 0; row < rows; row += 1) {
    let line = "";
    const y0 = row * 4;
    for (let col = 0; col < widthCells; col += 1) {
      const x0 = col * 2;
      let bits = 0;
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let count = 0;
      for (let dy = 0; dy < 4; dy += 1) {
        for (let dx = 0; dx < 2; dx += 1) {
        const { r, g, b, a } = image.constructor.intToRGBA(image.getPixelColor(x0 + dx, y0 + dy));
        if (a < 24) continue;
        if (luminance(r, g, b) < threshold) continue;
          bits |= DOTS[dy][dx];
          rSum += r;
          gSum += g;
          bSum += b;
          count += 1;
        }
      }
      if (!bits) {
        line += " ";
        continue;
      }
      const ch = String.fromCharCode(0x2800 + bits);
      if (UI_ENABLED && colorizePixels && count > 0) {
        const rAvg = clampByte(rSum / count);
        const gAvg = clampByte(gSum / count);
        const bAvg = clampByte(bSum / count);
        line += chalk.rgb(rAvg, gAvg, bAvg)(ch);
      } else {
        line += ch;
      }
    }
    lines.push(line);
  }
  return lines.join("\n");
}

async function renderLogoBlocks(image: any, cols: number, colorizePixels = true): Promise<string> {
  const customWidth = readLogoWidth();
  const maxWidth = customWidth
    ? customWidth
    : Math.max(32, Math.min(72, cols - 4));
  const width = Math.min(maxWidth, image.bitmap.width);
  const targetPixelHeight = Math.max(12, Math.round((image.bitmap.height / image.bitmap.width) * width));
  const height = targetPixelHeight % 2 === 0 ? targetPixelHeight : targetPixelHeight + 1;
  image.resize(width, height, image.constructor.RESIZE_BICUBIC);
  const lines: string[] = [];
  for (let y = 0; y < height; y += 2) {
    let line = "";
    for (let x = 0; x < width; x += 1) {
      const top = image.constructor.intToRGBA(image.getPixelColor(x, y));
      const bottom = image.constructor.intToRGBA(image.getPixelColor(x, y + 1));
      const topOn = top.a >= 24;
      const bottomOn = bottom.a >= 24;
      if (!topOn && !bottomOn) {
        line += " ";
        continue;
      }
      if (UI_ENABLED && colorizePixels) {
        if (topOn && bottomOn) {
          line += chalk.rgb(top.r, top.g, top.b).bgRgb(bottom.r, bottom.g, bottom.b)("▀");
        } else if (topOn) {
          line += chalk.rgb(top.r, top.g, top.b)("▀");
        } else {
          line += chalk.rgb(bottom.r, bottom.g, bottom.b)("▄");
        }
      } else {
        line += topOn && bottomOn ? "█" : topOn ? "▀" : "▄";
      }
    }
    lines.push(line);
  }
  return lines.join("\n");
}

async function renderLogoFromImage(
  image: any,
  cols: number,
  colorizePixels = true,
  modeOverride?: "blocks" | "braille"
): Promise<string> {
  const mode = modeOverride || readLogoMode();
  if (mode === "blocks") {
    return await renderLogoBlocks(image, cols, colorizePixels);
  }
  return await renderLogoBraille(image, cols, colorizePixels);
}

async function loadLogoImage(): Promise<any | null> {
  const logoPath = readLogoPath();
  if (!logoPath) return null;
  const resolved = path.resolve(logoPath);
  if (!fs.existsSync(resolved)) return null;
  try {
    const JimpModule = await import("jimp");
    const JimpAny: any = (JimpModule as any).default || JimpModule;
    return await JimpAny.read(resolved);
  } catch {
    return null;
  }
}

async function renderLogoArt(): Promise<string | null> {
  const image = await loadLogoImage();
  if (!image) return null;
  const cols = process.stdout.columns || 80;
  return await renderLogoFromImage(image, cols);
}

async function renderLogoSpinFrames(): Promise<string[] | null> {
  const image = await loadLogoImage();
  if (!image) return null;
  const cols = process.stdout.columns || 80;
  const frames = readLogoSpinFrames();
  const out: string[] = [];
  const baseWidth = image.bitmap.width;
  const baseHeight = image.bitmap.height;
  const size = Math.max(baseWidth, baseHeight);
  const JimpModule = await import("jimp");
  const JimpAny: any = (JimpModule as any).default || JimpModule;
  const square = new JimpAny(size, size, 0x00000000);
  const offsetX = Math.floor((size - baseWidth) / 2);
  const offsetY = Math.floor((size - baseHeight) / 2);
  square.composite(image, offsetX, offsetY);
  const direction = readLogoSpinDirection();
  const spinMode = readLogoSpinMode();
  for (let i = 0; i < frames; i += 1) {
    const sign = direction === "ccw" ? 1 : -1;
    const angle = sign * ((360 / frames) * i);
    const frameImage = square.clone().rotate(angle, true);
    if (typeof frameImage.contain === "function") {
      frameImage.contain(size, size);
    }
    out.push(await renderLogoFromImage(frameImage, cols, false, spinMode));
  }
  return out;
}

function stripAnsi(text: string) {
  return text.replace(OSC_LINK_REGEX, "").replace(ANSI_REGEX, "");
}

function visibleLength(line: string) {
  return stripAnsi(line).length;
}

function padVisible(line: string, width: number) {
  const pad = Math.max(0, width - visibleLength(line));
  return line + " ".repeat(pad);
}

function normalizeFrames(frames: string[], width: number) {
  if (!frames.length) return frames;
  const split = frames.map((frame) => frame.split("\n"));
  const maxLines = Math.max(...split.map((lines) => lines.length));
  const maxWidth = Math.max(width, ...split.flat().map((line) => visibleLength(line)));
  return split.map((lines) => {
    const padded = lines.map((line) => padVisible(line, maxWidth));
    while (padded.length < maxLines) padded.push(" ".repeat(maxWidth));
    return padded.join("\n");
  });
}

export async function showLogoPreview(subtitle = "Groq rap studio") {
  if (!UI_ENABLED) return;
  const logoArt = await renderLogoArt();
  if (logoArt) {
    console.log(logoArt);
    console.log(chalk.gray(subtitle));
  } else {
    printBanner("BARZ CLI", subtitle);
  }
}

function colorize(text: string) {
  if (!UI_ENABLED) return text;
  return palettePrimary.multiline ? palettePrimary.multiline(text) : palettePrimary(text);
}

function accent(text: string) {
  if (!UI_ENABLED) return text;
  return paletteAccent.multiline ? paletteAccent.multiline(text) : paletteAccent(text);
}

export function isUiEnabled() {
  return UI_ENABLED;
}

export function isRhymeColorEnabled() {
  return RHYME_COLOR_ENABLED;
}

const RHYME_COLORS = [
  "#00E0FF",
  "#9B5BFF",
  "#FF7AD9",
  "#FEE140",
  "#7CFF6B",
  "#FF8A3D",
  "#4ECDC4",
  "#FFD166"
];

const EQ_COLORS = [
  "#00E0FF",
  "#7CFF6B",
  "#FEE140",
  "#FF8A3D",
  "#9B5BFF",
  "#FF7AD9"
];

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function getRhymeChunk(parts: RhymeParts) {
  return parts.nucleus + parts.coda;
}

function rhymeColorFor(key: string) {
  const idx = hashString(key) % RHYME_COLORS.length;
  return chalk.hex(RHYME_COLORS[idx]);
}

export function colorizeRhymes(text: string) {
  if (!RHYME_COLOR_ENABLED) return text;
  const lines = text.split(/\r?\n/);
  const skipLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return true;
    if (/^\[.*\]$/.test(trimmed)) return true;
    if (/^(title:|setup:|punch:)/i.test(trimmed)) return true;
    return false;
  };
  const exactCounts: Record<string, number> = {};
  const nearCounts: Record<string, number> = {};
  const slantCounts: Record<string, number> = {};
  lines.forEach((line) => {
    if (skipLine(line)) return;
    const matches = line.match(/[A-Za-z']+/g);
    if (!matches) return;
    matches.forEach((word) => {
      const parts = splitRhymeParts(word);
      if (!parts) return;
      if (isStrongRhymeChunk(parts.exactKey)) {
        exactCounts[parts.exactKey] = (exactCounts[parts.exactKey] || 0) + 1;
      }
      if (isStrongNearChunk(parts)) {
        nearCounts[parts.nearKey] = (nearCounts[parts.nearKey] || 0) + 1;
      }
      if (parts.slantKey) {
        slantCounts[parts.slantKey] = (slantCounts[parts.slantKey] || 0) + 1;
      }
    });
  });
  const colorMap: Record<string, chalk.Chalk> = {};
  let colorIndex = 0;
  const getColor = (key: string) => {
    if (!colorMap[key]) {
      const hex = RHYME_COLORS[colorIndex % RHYME_COLORS.length];
      colorMap[key] = chalk.hex(hex);
      colorIndex += 1;
    }
    return colorMap[key];
  };
  return lines.map((line) => {
    if (skipLine(line)) return line;
    return line.replace(/[A-Za-z']+/g, (word) => {
      const parts = splitRhymeParts(word);
      if (!parts) return word;
      if (isStrongRhymeChunk(parts.exactKey) && (exactCounts[parts.exactKey] || 0) >= 2) {
        const color = getColor("exact:" + parts.exactKey);
        return parts.stem + color(getRhymeChunk(parts));
      }
      if (isStrongNearChunk(parts) && (nearCounts[parts.nearKey] || 0) >= 2) {
        const color = getColor("near:" + parts.nearKey);
        return parts.stem + color(parts.nucleus) + parts.coda;
      }
      if (parts.slantKey && (slantCounts[parts.slantKey] || 0) >= 2) {
        const color = getColor("slant:" + parts.slantKey);
        return parts.stem + color(parts.nucleus) + parts.coda;
      }
      return word;
    });
  }).join("\n");
}

export function formatPrompt(label = "barz") {
  if (!UI_ENABLED) return label + "> ";
  return palettePrimary(label) + chalk.gray("> ");
}

export function printBanner(title = "BARZ CLI", subtitle = "Groq rap studio") {
  if (!UI_ENABLED) {
    console.log(title);
    console.log(subtitle);
    return;
  }
  const art = figlet.textSync(title, { font: "Big" });
  const framed = boxen(colorize(art), {
    padding: { top: 0, bottom: 0, left: 1, right: 1 },
    margin: { top: 0, bottom: 0, left: 0, right: 0 },
    borderStyle: "round",
    borderColor: "cyan"
  });
  console.log(framed);
  console.log(chalk.gray(subtitle));
}

export async function showSplash(title = "BARZ CLI", subtitle = "Groq rap studio") {
  if (!UI_ENABLED || process.env.ACLI_NO_SPLASH || process.env.BARZ_NO_SPLASH) {
    return;
  }
  const spinEnabled = readLogoSpinEnabled();
  const spinFrames = spinEnabled ? await renderLogoSpinFrames() : null;
  const logoArt = spinFrames ? spinFrames[0] : await renderLogoArt();
  if (!MOTION_ENABLED) {
    if (logoArt) {
      console.log(logoArt);
      console.log(chalk.gray(subtitle));
      return;
    }
    printBanner(title, subtitle);
    return;
  }
  cliCursor.hide();
  try {
    const artColored = logoArt || colorize(figlet.textSync(title, { font: "Big" }));
    const bars = Math.min(20, Math.max(12, Math.floor((process.stdout.columns || 80) / 4)));
    const height = 8;
    const normalizedSpin = spinFrames ? normalizeFrames(spinFrames, process.stdout.columns || 80) : null;
    const frames = normalizedSpin ? normalizedSpin.length : 18;
    const delay = normalizedSpin ? readLogoSpinDelay() : 55;
    for (let i = 0; i < frames; i += 1) {
      const eq = buildEqFrameColored(i, bars, height);
      const artFrame = normalizedSpin ? normalizedSpin[i % normalizedSpin.length] : artColored;
      logUpdate(`${artFrame}\n${eq}\n${chalk.gray(subtitle)}`);
      await sleep(delay);
    }
    logUpdate.clear();
    if (logoArt) {
      const finalArt = normalizedSpin ? normalizedSpin[normalizedSpin.length - 1] : artColored;
      console.log(finalArt);
      console.log(chalk.gray(subtitle));
    } else {
      printBanner(title, subtitle);
    }
  } finally {
    cliCursor.show();
  }
}

export async function transition(label = "Rendering") {
  if (!MOTION_ENABLED) return;
  cliCursor.hide();
  try {
    const width = Math.min(process.stdout.columns || 70, 70);
    for (let i = 0; i < 10; i += 1) {
      const wave = buildWaveFrame(i + 5, width);
      logUpdate(`${accent(wave)}\n${chalk.gray(label)}`);
      await sleep(40);
    }
    logUpdate.clear();
  } finally {
    cliCursor.show();
  }
}

export async function commandPulse(label: string) {
  if (!MOTION_ENABLED) return;
  const bars = Math.min(16, Math.max(10, Math.floor((process.stdout.columns || 80) / 5)));
  const height = 4;
  const frames = 6;
  for (let i = 0; i < frames; i += 1) {
    const eq = buildEqFrameColored(i + 1, bars, height);
    logUpdate(chalk.gray("Executing: ") + chalk.cyan(label) + "\n" + eq);
    await sleep(45);
  }
  logUpdate.clear();
}

export function info(text: string) {
  if (!UI_ENABLED) {
    console.log(text);
    return;
  }
  console.log(chalk.cyan("▸") + " " + text);
}

export function success(text: string) {
  if (!UI_ENABLED) {
    console.log(text);
    return;
  }
  console.log(chalk.green("✔") + " " + text);
}

export function warn(text: string) {
  if (!UI_ENABLED) {
    console.log(text);
    return;
  }
  console.log(chalk.yellow("▲") + " " + text);
}

export function error(text: string) {
  if (!UI_ENABLED) {
    console.error(text);
    return;
  }
  console.error(chalk.red("✖") + " " + text);
}

export function startSpinner(text: string): Ora | null {
  if (!UI_ENABLED) return null;
  return ora({
    text,
    spinner: cliSpinners.dots,
    color: "cyan"
  }).start();
}

export function stopSpinner(spinner: Ora | null, text?: string, ok = true) {
  if (!spinner) return;
  if (ok) spinner.succeed(text || spinner.text);
  else spinner.fail(text || spinner.text);
}
