import fs from "fs";
import path from "path";
import os from "os";
import { Config, HookContext, PunchContext } from "./types";
import { DEFAULT_CONFIG, DEFAULT_HOOK, DEFAULT_PUNCH } from "./defaults";
import { hashString } from "./engine";
import { TokenStats, createTokenStats } from "./token-meter";

export type ProjectState = {
  name: string;
  createdAt: string;
  updatedAt: string;
  config: Config;
  hook: HookContext;
  punch: PunchContext;
  songLines: string[];
  keepLines: number[];
  lastHook: string;
  lastPunch: string;
  lastOutput: string;
  cache: Record<string, string>;
  usage: TokenStats;
};

function ensureDir(dirPath: string) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

export function projectRoot(): string {
  const barzRoot = process.env.BARZ_PROJECT_ROOT
    ? path.resolve(process.env.BARZ_PROJECT_ROOT)
    : path.join(os.homedir(), ".barz", "projects");
  const legacyRoot = process.env.ACLI_PROJECT_ROOT
    ? path.resolve(process.env.ACLI_PROJECT_ROOT)
    : path.join(os.homedir(), ".acli", "projects");
  if (fs.existsSync(barzRoot)) return barzRoot;
  if (fs.existsSync(legacyRoot)) return legacyRoot;
  return barzRoot;
}

export function resolveProjectPath(nameOrPath: string): string {
  const hasSep = nameOrPath.includes("/") || nameOrPath.includes("\\");
  if (hasSep) {
    return path.resolve(nameOrPath);
  }
  const fileName = nameOrPath.endsWith(".json") ? nameOrPath : nameOrPath + ".json";
  return path.join(projectRoot(), fileName);
}

export function createProject(name: string): ProjectState {
  const now = new Date().toISOString();
  return {
    name,
    createdAt: now,
    updatedAt: now,
    config: JSON.parse(JSON.stringify(DEFAULT_CONFIG)),
    hook: JSON.parse(JSON.stringify(DEFAULT_HOOK)),
    punch: JSON.parse(JSON.stringify(DEFAULT_PUNCH)),
    songLines: [],
    keepLines: [],
    lastHook: "",
    lastPunch: "",
    lastOutput: "",
    cache: {},
    usage: createTokenStats()
  };
}

function ensureDefaults(project: ProjectState): ProjectState {
  if (!project.cache) project.cache = {};
  if (!project.usage) project.usage = createTokenStats();
  if (typeof project.usage.costUsd !== "number") project.usage.costUsd = 0;
  if (!project.config.reasoning) project.config.reasoning = {};
  if (!project.config.lane) project.config.lane = DEFAULT_CONFIG.lane;
  if (typeof project.config.originalityGuard !== "boolean") {
    project.config.originalityGuard = DEFAULT_CONFIG.originalityGuard;
  }
  if (typeof project.config.originalityThreshold !== "number") {
    project.config.originalityThreshold = DEFAULT_CONFIG.originalityThreshold;
  }
  if (!project.config.engine) {
    project.config.engine = DEFAULT_CONFIG.engine;
  }
  if (!Array.isArray(project.keepLines)) project.keepLines = [];
  return project;
}

export function loadProject(nameOrPath: string): ProjectState | null {
  const resolved = resolveProjectPath(nameOrPath);
  if (!fs.existsSync(resolved)) return null;
  const raw = fs.readFileSync(resolved, "utf8");
  const parsed = JSON.parse(raw) as ProjectState;
  return ensureDefaults(parsed);
}

export function saveProject(project: ProjectState, nameOrPath?: string): string {
  const targetName = nameOrPath || project.name;
  const resolved = resolveProjectPath(targetName);
  ensureDir(path.dirname(resolved));
  project.updatedAt = new Date().toISOString();
  fs.writeFileSync(resolved, JSON.stringify(project, null, 2), "utf8");
  return resolved;
}

export function listProjects(): string[] {
  const root = projectRoot();
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root)
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.replace(/\.json$/i, ""))
    .sort();
}

export function makeCacheKey(kind: string, payload: any): string {
  const raw = JSON.stringify(payload);
  const hash = hashString(raw || "");
  return kind + ":" + hash.toString(16);
}
