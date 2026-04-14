import json
from pathlib import Path

path = Path(r"C:\Users\aaron\acli\output\jupyter-notebook\barz-lora-colab.ipynb")

def md(text: str):
    return {"cell_type": "markdown", "metadata": {}, "source": text.splitlines(keepends=True)}

def code(text: str):
    return {
        "cell_type": "code",
        "metadata": {},
        "execution_count": None,
        "outputs": [],
        "source": text.splitlines(keepends=True),
    }

with path.open("r", encoding="utf-8") as f:
    nb = json.load(f)

cells = nb.get("cells", [])
outline_idx = None
for i, cell in enumerate(cells):
    if cell.get("cell_type") != "markdown":
        continue
    text = "".join(cell.get("source", []))
    if "## Outline" in text:
        outline_idx = i
        break

if outline_idx is None:
    outline_idx = 0

insert_cells = [
    md(
        "## 0) Clean reinstall (fix broken installs)\n"
        "If you see `ModuleNotFoundError` for `TrainingArguments` or `PreTrainedModel`, run this once, then **restart the runtime**."
    ),
    code(
        "!pip -q uninstall -y torch torchvision torchaudio transformers accelerate peft bitsandbytes trl datasets\n"
        "!pip -q install --upgrade --no-cache-dir torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu121\n"
        "!pip -q install -U transformers datasets peft bitsandbytes accelerate trl\n"
        "# After this cell: Runtime -> Restart session"
    ),
    md("If you’re on CPU runtime, replace the CUDA wheel line with:\n`--index-url https://download.pytorch.org/whl/cpu`.")
]

cells[outline_idx + 1: outline_idx + 1] = insert_cells

# Update section 1 markdown
for cell in cells:
    if cell.get("cell_type") != "markdown":
        continue
    text = "".join(cell.get("source", []))
    if "## 1) Check GPU + install deps" in text:
        cell["source"] = (
            "## 1) Check GPU + install deps\n"
            "Run this once per session. If you ran the clean reinstall above, you can skip this cell.\n"
        ).splitlines(keepends=True)
        break

nb["cells"] = cells

with path.open("w", encoding="utf-8") as f:
    json.dump(nb, f, indent=2)

print("Patched", path)
