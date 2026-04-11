# Barz CLI LoRA Fine-Tune

Use this flow to fine-tune a local model with LoRA and then point Barz CLI at your local server.

## 1) Export training data

In Studio:
```
lora export exports/barz_lora.jsonl
```

This exports JSONL with `messages` for SFT training.

## 2) Train a LoRA (example with Axolotl)

We recommend a local or cloud GPU. Example (Axolotl, run in its own env):
```
axolotl train your_axolotl_config.yml
```

If you prefer PEFT/Transformers, adapt the JSONL and run a standard SFTTrainer flow.

## 3) Serve with LoRA attached

Run an OpenAI-compatible server (vLLM or llamacpp) using your adapter:

```
vllm serve <base-model> --lora-modules barz=./loras/barz
```

## 4) Point Barz CLI to your local server

Set these env vars:
```
set BARZ_AI_BASE_URL=http://localhost:8000/v1
set BARZ_AI_API_KEY=local
```

Now `gen song ai`, `gen hook ai`, and `polish ai` use your LoRA-tuned model.
