export type RhymeParts = {
  stem: string;
  nucleus: string;
  coda: string;
  exactKey: string;
  nearKey: string;
  slantKey: string;
  wordLen: number;
};

const VOWELS = new Set(["a", "e", "i", "o", "u", "y"]);

const SPECIAL_SUFFIXES: Array<{ suffix: string; nucleus: string; coda: string; code: string }> = [
  { suffix: "tion", nucleus: "uh", coda: "n", code: "UH" },
  { suffix: "sion", nucleus: "uh", coda: "n", code: "UH" },
  { suffix: "cion", nucleus: "uh", coda: "n", code: "UH" },
  { suffix: "ing", nucleus: "i", coda: "ng", code: "IH" },
  { suffix: "eed", nucleus: "ee", coda: "d", code: "EE" },
  { suffix: "eed", nucleus: "ee", coda: "d", code: "EE" },
  { suffix: "est", nucleus: "e", coda: "st", code: "EH" },
  { suffix: "ive", nucleus: "i", coda: "v", code: "IH" }
];

const VOWEL_CODES: Array<{ patterns: string[]; code: string }> = [
  { code: "ER", patterns: ["er", "ir", "ur", "or", "ar"] },
  { code: "I", patterns: ["igh", "ai", "ay", "ei", "ey", "ie", "i", "y"] },
  { code: "EE", patterns: ["ee", "ea", "ie", "ei", "ey", "e"] },
  { code: "AW", patterns: ["augh", "ough", "aw", "au", "aa", "a"] },
  { code: "OH", patterns: ["oa", "oe", "oh", "o", "ou", "ow"] },
  { code: "OO", patterns: ["oo", "ue", "ew", "ui", "u"] }
];

function normalizeWord(word: string): string {
  let cleaned = String(word || "").toLowerCase().replace(/[^a-z']/g, "");
  if (!cleaned) return "";
  cleaned = cleaned.replace(/'s$/i, "");
  return cleaned;
}

function isVowel(ch: string, idx: number, word: string): boolean {
  if (!VOWELS.has(ch)) return false;
  if (ch !== "y") return true;
  if (idx === 0) return false;
  const prev = word[idx - 1];
  return prev ? !VOWELS.has(prev) : false;
}

function stripSilentE(word: string): string {
  if (word.endsWith("e") && !word.endsWith("ee") && !word.endsWith("ye") && word.length > 2) {
    return word.slice(0, -1);
  }
  return word;
}

function mapVowelGroup(group: string, coda: string): string {
  const g = group.toLowerCase();
  for (const entry of VOWEL_CODES) {
    if (entry.patterns.some((pattern) => g === pattern)) {
      if (entry.code === "ER" && coda && coda.startsWith("r")) return "ER";
      return entry.code;
    }
  }
  return g.toUpperCase() || "A";
}

function normalizeCoda(raw: string): string {
  let coda = raw.toLowerCase();
  if (!coda) return "";
  coda = coda.replace(/ph/g, "f");
  coda = coda.replace(/ck/g, "k");
  coda = coda.replace(/gh$/g, "");
  coda = coda.replace(/mb$/g, "m");
  coda = coda.replace(/(t|d|th)+/g, "t");
  coda = coda.replace(/(k|c|q|g)+/g, "k");
  coda = coda.replace(/(s|z|x|sh|ch|j)+/g, "s");
  coda = coda.replace(/(v|f)+/g, "f");
  coda = coda.replace(/(m|n|ng)+/g, "n");
  coda = coda.replace(/(l|r)+/g, "r");
  coda = coda.replace(/[^a-z]/g, "");
  if (coda.length > 3) coda = coda.slice(-3);
  return coda;
}

function consonantClass(ch: string): string {
  if (!ch) return "";
  if ("bpvf".includes(ch)) return "P";
  if ("td".includes(ch)) return "T";
  if ("kgcq".includes(ch)) return "K";
  if ("szxj".includes(ch)) return "S";
  if ("mn".includes(ch)) return "N";
  if ("lr".includes(ch)) return "R";
  return ch.toUpperCase();
}

export function splitRhymeParts(word: string): RhymeParts | null {
  const cleaned = normalizeWord(word);
  if (!cleaned) return null;

  const special = SPECIAL_SUFFIXES.find((entry) => cleaned.endsWith(entry.suffix));
  if (special) {
    const stem = cleaned.slice(0, Math.max(0, cleaned.length - special.suffix.length));
    const codaKey = normalizeCoda(special.coda);
    const lastClass = consonantClass(codaKey.slice(-1));
    return {
      stem,
      nucleus: special.nucleus,
      coda: special.coda,
      exactKey: (special.code + codaKey).toLowerCase(),
      nearKey: special.code.toLowerCase(),
      slantKey: (special.code + lastClass).toLowerCase(),
      wordLen: cleaned.length
    };
  }

  const base = stripSilentE(cleaned);
  let i = base.length - 1;
  while (i >= 0 && !isVowel(base[i], i, base)) i -= 1;
  if (i < 0) {
    const tail = base.slice(Math.max(0, base.length - 2));
    return {
      stem: base.slice(0, Math.max(0, base.length - tail.length)),
      nucleus: tail,
      coda: "",
      exactKey: tail.toLowerCase(),
      nearKey: tail.toLowerCase(),
      slantKey: tail.toLowerCase(),
      wordLen: base.length
    };
  }
  let j = i;
  while (j - 1 >= 0 && isVowel(base[j - 1], j - 1, base)) j -= 1;
  const nucleusRaw = base.slice(j, i + 1);
  const stem = base.slice(0, j);
  const codaRaw = base.slice(i + 1);
  const codaKey = normalizeCoda(codaRaw);
  const vowelCode = mapVowelGroup(nucleusRaw, codaKey);
  const lastClass = consonantClass(codaKey.slice(-1));
  const exactKey = (vowelCode + codaKey).toLowerCase();
  const nearKey = vowelCode.toLowerCase();
  const slantKey = (vowelCode + lastClass).toLowerCase();
  return {
    stem,
    nucleus: nucleusRaw,
    coda: codaRaw,
    exactKey,
    nearKey,
    slantKey,
    wordLen: base.length
  };
}

export function isStrongRhymeChunk(chunk: string) {
  if (!chunk) return false;
  if (chunk.length < 2) return false;
  const hasConsonant = /[bcdfghjklmnpqrstvwxyz]/.test(chunk);
  if (!hasConsonant && chunk.length < 3) return false;
  return true;
}

export function isStrongNearChunk(parts: RhymeParts) {
  if (!parts.nearKey) return false;
  if (parts.nucleus.length >= 2) return true;
  if (parts.wordLen < 4) return false;
  if (!/[bcdfghjklmnpqrstvwxyz]/i.test(parts.coda)) return false;
  return true;
}
