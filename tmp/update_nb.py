import json
from pathlib import Path

out = Path(r"C:\Users\aaron\acli\output\jupyter-notebook\barz-lora-colab.ipynb")

cells = []


def md(text: str):
    cells.append(
        {"cell_type": "markdown", "metadata": {}, "source": text.splitlines(keepends=True)}
    )


def code(text: str):
    cells.append(
        {
            "cell_type": "code",
            "metadata": {},
            "execution_count": None,
            "outputs": [],
            "source": text.splitlines(keepends=True),
        }
    )


md(
    """# Barz LoRA on Colab (GPU)

Audience:
- Barz CLI users who want a custom LoRA without a local GPU.

Prereqs:
- A Google account (for Colab).
- A `barz_lora.jsonl` dataset you own or have rights to use.

Goals:
- Upload your dataset to Colab.
- Train a LoRA adapter on a GPU runtime.
- Download the adapter to use with Barz CLI.

**Important:** Only use data you own or have permission to train on.
"""
)

md(
    """## Outline
1. Check GPU + install deps
2. Upload dataset
3. Load + format dataset
4. Train LoRA (QLoRA)
5. Save + download adapter
6. Quick test
"""
)

md("## 1) Check GPU + install deps\nRun this once per session.")
code(
    """!nvidia-smi
!pip -q install -U "torch>=2.1" "transformers>=4.39" "datasets>=2.18" "peft>=0.10" "bitsandbytes>=0.42" "accelerate>=0.29" "trl>=0.8"
"""
)

md("## 2) Upload dataset\nUpload your `barz_lora.jsonl` (from Barz CLI export) or load it from Drive.")
code(
    """from google.colab import files
uploaded = files.upload()  # Upload barz_lora.jsonl
print("Uploaded:", list(uploaded.keys()))
"""
)

code(
    """# Optional: load from Google Drive instead
from google.colab import drive
drive.mount('/content/drive')
# DATA_PATH = "/content/drive/MyDrive/barz_lora.jsonl"
"""
)

md("## 3) Load + format dataset\nWe’ll render the `messages` field into a single text string using the model’s chat template.")
code(
    """from datasets import load_dataset
from transformers import AutoTokenizer

DATA_PATH = "/content/barz_lora.jsonl"  # or Drive path
BASE_MODEL = "mistralai/Mistral-7B-Instruct-v0.2"

raw = load_dataset("json", data_files=DATA_PATH, split="train")
tokenizer = AutoTokenizer.from_pretrained(BASE_MODEL, use_fast=True)

def format_example(example):
    text = tokenizer.apply_chat_template(example["messages"], tokenize=False, add_generation_prompt=False)
    return {"text": text}

ds = raw.map(format_example, remove_columns=raw.column_names)
print(ds[0]["text"][:500])
"""
)

md(
    "## 4) Train LoRA (QLoRA)\nThis uses 4-bit QLoRA to fit on Colab GPUs. If you hit OOM, reduce `max_seq_length`, `gradient_accumulation_steps`, or LoRA rank (`r`)."
)
code(
    """import torch
from transformers import AutoModelForCausalLM, TrainingArguments
from peft import LoraConfig, prepare_model_for_kbit_training
from trl import SFTTrainer

model = AutoModelForCausalLM.from_pretrained(
    BASE_MODEL,
    load_in_4bit=True,
    device_map="auto",
    torch_dtype=torch.float16
)
model = prepare_model_for_kbit_training(model)

peft_config = LoraConfig(
    r=32,
    lora_alpha=64,
    lora_dropout=0.05,
    bias="none",
    task_type="CAUSAL_LM"
)

args = TrainingArguments(
    output_dir="barz_lora_out",
    per_device_train_batch_size=1,
    gradient_accumulation_steps=8,
    num_train_epochs=2,
    learning_rate=2e-4,
    logging_steps=25,
    save_steps=200,
    bf16=True,
    optim="paged_adamw_32bit",
    report_to="none"
)

trainer = SFTTrainer(
    model=model,
    train_dataset=ds,
    dataset_text_field="text",
    max_seq_length=2048,
    args=args,
    peft_config=peft_config,
    tokenizer=tokenizer
)

trainer.train()
"""
)

md("## 5) Save + download adapter")
code(
    """trainer.model.save_pretrained("barz_lora_adapter")
tokenizer.save_pretrained("barz_lora_adapter")
!zip -r barz_lora_adapter.zip barz_lora_adapter
from google.colab import files
files.download("barz_lora_adapter.zip")
"""
)

md("## 6) Quick test")
code(
    """from transformers import pipeline

messages = [{"role":"user","content":"Write a 4-line rap verse about focus and hunger."}]
prompt = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)

pipe = pipeline("text-generation", model=trainer.model, tokenizer=tokenizer, device_map="auto")
print(pipe(prompt, max_new_tokens=80, do_sample=True, temperature=0.8)[0]["generated_text"])
"""
)

md(
    "## Exercise\nTry a different base model (e.g., another 7B) or reduce `max_seq_length` to speed up training.\n\n**Answer scaffold:** update `BASE_MODEL` and re-run sections 3–6."
)
code(
    """# BASE_MODEL = "mistralai/Mistral-7B-Instruct-v0.2"
# BASE_MODEL = "NousResearch/Nous-Hermes-2-Mistral-7B-DPO"
# Then re-run the dataset formatting + training cells.
"""
)

md(
    "## Pitfalls + extensions\n- **OOM errors:** lower `max_seq_length`, LoRA `r`, or batch size.\n- **Slow training:** reduce epochs to 1 for a quick test.\n- **Extension:** serve the adapter with vLLM and point Barz CLI at it (see `scripts/lora/README.md`)."
)

nb = {
    "cells": cells,
    "metadata": {
        "kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"},
        "language_info": {"name": "python", "version": "3"},
    },
    "nbformat": 4,
    "nbformat_minor": 5,
}

out.parent.mkdir(parents=True, exist_ok=True)
with out.open("w", encoding="utf-8") as f:
    json.dump(nb, f, indent=2)
print("Wrote", out)
