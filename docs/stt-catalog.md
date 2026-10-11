# STT Model Catalog Generation

Tempo bundles an offline speech-to-text model catalog in `src-tauri/src/stt/catalog.json`, compiled directly into the binary via `include_str!`.

The catalog combines two sources:
1. **GGUF Models (Handy parity)**: Scraped from the Hugging Face organization `handy-computer`. Model cards provide capabilities and benchmark RTF/WER data; GGUF headers provide display labels; commit SHAs and per-file SHA256 checksums are pinned for verification.
2. **ONNX Extras**: Defined in `scripts/catalog_extras.json`. These 6 models (`moonshine-{tiny,small,medium}-streaming-en`, `sense-voice-int8`, `gigaam-v3`, `cohere-int8`) use pre-packaged tar.gz archives and are appended to the catalog. If any collision occurs between an extra and a Handy model by `id` or `slug`, the Handy version wins with a warning.

## Running the Generator

Prerequisites: Python 3.10+ with `huggingface_hub` and `fsspec` installed.

```bash
# Via npm
npm run catalog:gen

# Directly via Python
python scripts/gen_catalog.py

# With uv
uv run scripts/gen_catalog.py
```

### Hugging Face API Token (`HF_TOKEN`)

Anonymous requests to the Hugging Face API are rate-limited to 500 requests per 5-minute window. When regenerating the full catalog, setting `HF_TOKEN` is strongly recommended:

```bash
export HF_TOKEN="hf_..."
# or on Windows PowerShell:
$env:HF_TOKEN = "hf_..."
```

### CLI Flags

- `--out PATH`: Destination path (default: `src-tauri/src/stt/catalog.json`).
- `--extras PATH`: Path to ONNX extras file (default: `scripts/catalog_extras.json`).
- `--check`: Validation mode for CI. Does not write to disk; exits with code 1 if the regenerated catalog differs from the target file.

## When to Regenerate

- **Before releases**: To refresh benchmark metrics and ensure pinned commit SHAs are synchronized.
- **When new models or quants are added** to the `handy-computer` repository.
- **When modifying ONNX extras** in `scripts/catalog_extras.json`.
