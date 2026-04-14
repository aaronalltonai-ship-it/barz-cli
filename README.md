# Barz CLI
Groq-powered rap writing CLI built for structured song generation, hooks, punchlines, polishing, and Suno-ready exports.

## License and Trial
Barz CLI is proprietary and licensed commercially by ILLCOAPPIVERSE.
A limited 3-day evaluation trial is permitted; continued use requires a paid license key.

## Quick Start
```bash
npm install
npm run build
node dist/index.js --help
```

Set your Groq key:
```bash
set GROQ_API_KEY=your_key_here
```

Optional ElevenLabs key for TTS:
```bash
set ELEVENLABS_API_KEY=your_key_here
```

Load keys from a specific env file:
```bash
set BARZ_ENV_FILE=D:\online-store\.env.local
node dist/index.js generate song --prompt "pressure"
```

You can also pass keys at runtime:
```bash
node dist/index.js --groq-key YOUR_GROQ_KEY --eleven-key YOUR_ELEVEN_KEY generate song --prompt "pressure"
```

## Examples
Generate a full song:
```bash
node dist/index.js generate song --prompt "pressure and precision" --structure v1-h-v2-h-outro
```

Generate a hook:
```bash
node dist/index.js generate hook --theme "quiet confidence" --bars 8
```

Generate punchlines:
```bash
node dist/index.js generate punch --topic "high stakes" --count 4
```

Polish a lyrics file:
```bash
node dist/index.js polish --file lyrics.txt --out polished.txt
```

Export with Suno tags:
```bash
node dist/index.js export --file polished.txt --out suno.txt
```

Interactive studio mode:
```bash
node dist/index.js studio
```

Horrorcore web UI:
```bash
node dist/index.js horror-ui
```

List all available Groq models (from your API account):
```bash
node dist/index.js models
```

Save a model snapshot with metadata:
```bash
node dist/index.js models --json --out models.json
```

Smart mode (no command needed):
```
type: "write a hook about late nights" -> auto runs gen hook ai
type: "make it more gangster and vivid" -> auto adjusts sliders
```

Projects (cached output + quick reload):
```bash
node dist/index.js project init my-ep
node dist/index.js generate song --project my-ep --prompt "pressure"
node dist/index.js studio --project my-ep
```

Transcribe voice input:
```bash
node dist/index.js transcribe --file take.wav
node dist/index.js generate song --voice take.wav
```

Text to speech with ElevenLabs:
```bash
node dist/index.js tts --text "This is a test line" --out line.mp3
```

## Style + Wordplay Controls
Use a style anchor (text or file) and turn up idioms/homophones:
```bash
node dist/index.js generate song --style "calm, dense, internal rhymes" --idioms 45 --homophones 40
```

Load a longer style sample from a file:
```bash
node dist/index.js generate song --style-file samples/style.txt
```

## Reasoning Controls
For reasoning models (GPT-OSS 20B/120B, Qwen 3 32B), you can set:
- `--reasoning-format parsed|raw|hidden`
- `--include-reasoning true|false` (cannot be used with `--reasoning-format`)
- `--reasoning-effort low|medium|high` (GPT-OSS) or `none|default` (Qwen 3)

## CLI Visuals
Animations and colored output are enabled when running in a TTY. You can disable:
- `BARZ_NO_ANIM=1` to turn off motion
- `BARZ_NO_SPLASH=1` to skip the splash intro
- `BARZ_PLAIN=1` to force plain text output
- `BARZ_NO_RHYME_COLOR=1` to disable rhyme coloring

## Token Tracking
The studio tracks approximate tokens and warns when usage is high.
You can tune budgets:
- `BARZ_TOKEN_BUDGET=60000`
- `BARZ_CONTEXT_LIMIT=8192`

## Cost Tracking
Cost estimates are calculated from Groq pricing (per 1M tokens) and the
approximate token counts. Defaults are embedded (as of 2026-04-09).
Override pricing with JSON:
```bash
set BARZ_MODEL_PRICING_JSON={"llama-3.3-70b-versatile":{"promptPerMillion":0.59,"completionPerMillion":0.79,"currency":"USD","source":"https://console.groq.com/docs/models","asOf":"2026-04-09"}}
```

## License + Trial
Barz CLI ships with a **3‑day trial** by default. Purchase a license from ILLCOAPPIVERSE and set:
- `BARZ_LICENSE_KEY`
- `BARZ_LICENSE_URL` (license validation endpoint)

Check status:
```bash
node dist/index.js license status
```

Set a key:
```bash
node dist/index.js license set YOUR_KEY
```

Clear a key:
```bash
node dist/index.js license clear
```

## Legal + Commercial Use
This project is designed to be sold commercially. It does not use OpenAI trademarks or proprietary assets. You are responsible for complying with Groq's terms and any licensing obligations for dependencies listed in `THIRD_PARTY_NOTICES.md`. See `LICENSE.md` for commercial terms.

## Not Affiliated
This product is not affiliated with OpenAI. Avoid using trademarks like "Codex" in your branding.
