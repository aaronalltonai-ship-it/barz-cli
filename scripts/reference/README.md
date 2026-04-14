# Barz CLI Reference Prompt/Response Dataset

This builds a prompt/response JSONL for **reference use** (analysis, evaluation, or originality hashing).
It also produces a clean line file for the originality guard.

## Build from transcripts

```
npx ts-node scripts/reference/build_prompt_response.ts "D:\Downloads\transcripts"
```

Outputs:
- `exports/barz_prompt_response.jsonl`
- `exports/barz_reference_lines.txt`

## Load reference hashes

```
barz reference load exports/barz_reference_lines.txt
```

## Notes
- This script replaces slurs with `[SLUR]`, explicit sexual terms with `[EXPLICIT]`, and violent terms with `[REDACTED]`.
- Only use data you own or have permission to use.
