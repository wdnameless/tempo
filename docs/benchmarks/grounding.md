# Grounding bench (7-controls style)

Manual harness for `os_find_element` quality: capture → WinRT OCR → match.
No ground truth on an arbitrary screen, so a human scores the JSON output
against what is actually visible. Same practice as Opensky's latency runs.

## Run

```powershell
$env:GROUNDING_BENCH_LABELS="Save,Cancel,OK,Settings"
cargo test --manifest-path src-tauri/Cargo.toml --lib grounding_bench_current_screen -- --ignored --nocapture
```

Each label prints one JSON line:
`label, found, x, y, capture_ms, ocr_ms, match_us, img:[w,h]`.

## Scoring

1. Open a known window (e.g. Tempo Settings) and list 7 visible controls.
2. Run the bench with those labels.
3. Score: hits on the right control / 7. A miss on an ambiguous label
   (two identical buttons) is a CORRECT refusal, not a failure —
   `match_ocr_target` returns `Some` only on exactly one match.
4. Append the run to `grounding.jsonl` next to this file:
   `{"date": ..., "labels": [...], "hits": n, "ocr_ms": n, "notes": "..."}`.

## Budgets (from Opensky's published runs, sanity anchors)

- OCR + match of one frame: single-digit ms after capture (matcher is
  sub-millisecond; capture + WinRT OCR dominate).
- End-to-speech-to-action is a different metric (model round-trip) and is
  NOT measured here — this bench isolates grounding only.
