import fs from "fs";
import path from "path";
import os from "os";
import crypto from "crypto";

type LicenseState = {
  licenseKey?: string;
  trialStart?: string;
  trialExpires?: string;
  validUntil?: string;
  lastChecked?: string;
  plan?: string;
  deviceId?: string;
  ownerLifetime?: boolean;
  ownerUser?: string;
  ownerDeviceId?: string;
};

type LicenseResult = {
  allowed: boolean;
  source: "license" | "trial";
  trialDaysLeft?: number;
  message?: string;
};

const TRIAL_DAYS = Number(process.env.BARZ_TRIAL_DAYS || 3);
const CACHE_DAYS = Number(process.env.BARZ_LICENSE_CACHE_DAYS || 7);
const LICENSE_URL = process.env.BARZ_LICENSE_URL || "";
const LICENSE_KEY_ENV = process.env.BARZ_LICENSE_KEY || "";
const DEV_BYPASS_LICENSE = /^(1|true|yes|on)$/i.test(
  process.env.BARZ_DEV_BYPASS_LICENSE || process.env.ACLI_DEV_BYPASS_LICENSE || ""
);

let trialNoticeShown = false;

function currentUser(): string {
  try {
    return os.userInfo().username || "";
  } catch {
    return "";
  }
}

function licenseDir(): string {
  const custom = process.env.BARZ_LICENSE_DIR;
  if (custom) return path.resolve(custom);
  return path.join(os.homedir(), ".barz");
}

function licensePath(): string {
  const custom = process.env.BARZ_LICENSE_FILE;
  if (custom) return path.resolve(custom);
  return path.join(licenseDir(), "license.json");
}

function ensureDir(dirPath: string) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function loadState(): LicenseState {
  const filePath = licensePath();
  if (!fs.existsSync(filePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as LicenseState;
  } catch {
    return {};
  }
}

function saveState(state: LicenseState) {
  ensureDir(path.dirname(licensePath()));
  fs.writeFileSync(licensePath(), JSON.stringify(state, null, 2), "utf8");
}

function getAppVersion(): string {
  try {
    const pkgPath = path.join(__dirname, "..", "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    return String(pkg.version || "0.0.0");
  } catch {
    return "0.0.0";
  }
}

function computeDeviceId(state: LicenseState): string {
  if (state.deviceId) return state.deviceId;
  const seed = [
    os.hostname(),
    os.userInfo().username,
    process.platform,
    process.arch
  ].join("|");
  const hash = crypto.createHash("sha256").update(seed).digest("hex");
  state.deviceId = hash;
  saveState(state);
  return hash;
}

function isLifetimeOwner(state: LicenseState): boolean {
  if (!state.ownerLifetime) return false;
  const user = currentUser().toLowerCase();
  if (state.ownerUser && state.ownerUser.toLowerCase() !== user) return false;
  const deviceId = computeDeviceId(state);
  if (state.ownerDeviceId && state.ownerDeviceId !== deviceId) return false;
  return true;
}

function daysLeft(iso?: string): number {
  if (!iso) return 0;
  const end = new Date(iso).getTime();
  const now = Date.now();
  const diff = end - now;
  if (diff <= 0) return 0;
  return Math.ceil(diff / (1000 * 60 * 60 * 24));
}

function ensureTrial(state: LicenseState): LicenseResult {
  const now = new Date();
  if (!state.trialStart) {
    state.trialStart = now.toISOString();
    const expires = new Date(now.getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000);
    state.trialExpires = expires.toISOString();
    saveState(state);
  }
  const left = daysLeft(state.trialExpires);
  if (left <= 0) {
    return {
      allowed: false,
      source: "trial",
      message: "Trial expired. Purchase a license from ILLCOAPPIVERSE to continue."
    };
  }
  if (!trialNoticeShown) {
    trialNoticeShown = true;
    console.log("Trial active: " + left + " day(s) left. Set BARZ_LICENSE_KEY to activate.");
  }
  return { allowed: true, source: "trial", trialDaysLeft: left };
}

async function validateLicenseRemote(key: string, state: LicenseState, feature?: string): Promise<LicenseResult> {
  if (!LICENSE_URL) {
    return {
      allowed: false,
      source: "license",
      message: "License server not configured. Set BARZ_LICENSE_URL."
    };
  }
  const deviceId = computeDeviceId(state);
  const payload = {
    key,
    device_id: deviceId,
    app: "barz-cli",
    version: getAppVersion(),
    feature: feature || "core"
  };
  const response = await fetch(LICENSE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    return {
      allowed: false,
      source: "license",
      message: data?.message || "License validation failed."
    };
  }
  if (data && data.valid) {
    const cacheDays = typeof data.cacheDays === "number" ? data.cacheDays : CACHE_DAYS;
    const validUntil = data.validUntil
      ? String(data.validUntil)
      : new Date(Date.now() + cacheDays * 24 * 60 * 60 * 1000).toISOString();
    state.validUntil = validUntil;
    state.lastChecked = new Date().toISOString();
    if (data.plan) state.plan = String(data.plan);
    saveState(state);
    return { allowed: true, source: "license" };
  }
  return {
    allowed: false,
    source: "license",
    message: data?.message || "License invalid."
  };
}

export async function ensureEntitled(feature?: string): Promise<LicenseResult> {
  const state = loadState();
  if (DEV_BYPASS_LICENSE) {
    return {
      allowed: true,
      source: "license",
      message: "Development license bypass enabled."
    };
  }
  if (isLifetimeOwner(state)) {
    return {
      allowed: true,
      source: "license",
      message: "Owner lifetime entitlement active."
    };
  }
  const key = LICENSE_KEY_ENV || state.licenseKey || "";
  if (key) {
    if (state.validUntil && new Date(state.validUntil).getTime() > Date.now()) {
      return { allowed: true, source: "license" };
    }
    const result = await validateLicenseRemote(key, state, feature);
    if (result.allowed) return result;
    throw new Error(result.message || "License invalid.");
  }
  const trial = ensureTrial(state);
  if (!trial.allowed) {
    throw new Error(trial.message || "Trial expired.");
  }
  return trial;
}

export function setLicenseKey(key: string) {
  const state = loadState();
  state.licenseKey = key;
  state.validUntil = undefined;
  state.lastChecked = undefined;
  saveState(state);
}

export function clearLicense() {
  const state = loadState();
  state.licenseKey = undefined;
  state.validUntil = undefined;
  state.lastChecked = undefined;
  saveState(state);
}

export function setLifetimeOwner(user?: string) {
  const state = loadState();
  state.ownerLifetime = true;
  state.ownerUser = String(user || currentUser() || "").trim() || currentUser();
  state.ownerDeviceId = computeDeviceId(state);
  state.plan = "admin-lifetime";
  saveState(state);
}

export function clearLifetimeOwner() {
  const state = loadState();
  state.ownerLifetime = undefined;
  state.ownerUser = undefined;
  state.ownerDeviceId = undefined;
  if (state.plan === "admin-lifetime") state.plan = undefined;
  saveState(state);
}

export function getLicenseStatus() {
  const state = loadState();
  const key = LICENSE_KEY_ENV || state.licenseKey || "";
  const trialLeft = daysLeft(state.trialExpires);
  return {
    licenseKey: key ? maskKey(key) : "",
    validUntil: state.validUntil || "",
    trialExpires: state.trialExpires || "",
    trialDaysLeft: trialLeft,
    plan: state.plan || (isLifetimeOwner(state) ? "admin-lifetime" : (DEV_BYPASS_LICENSE ? "dev-bypass" : "")),
    ownerLifetime: Boolean(state.ownerLifetime),
    ownerUser: state.ownerUser || ""
  };
}

function maskKey(key: string): string {
  if (key.length <= 6) return "***";
  return key.slice(0, 3) + "..."+ key.slice(-3);
}
