# Proposal: pluely-module

## Why

TEMPO needs Pluely's interview-assistant capability (listen → answer feed, chats, prompts, RAG) as a native module, without GPL contamination and without a second app shell (tray/updater/shortcuts/sidecar).

## What changes

1. **Module shell (R01, R04).** New sidebar section + `interview` tab rendering `InterviewView`; new Rust module `interview` registered in the Tauri handler; namespaced tables in tempo.db.
2. **Live core (R02a, R05).** Question assembler over TEMPO STT finals + streaming answers via TEMPO AI gateway + feed UI. No sidecar, no new ports/binaries.
3. **Follow-up slices (R02b–d).** Chats+prompts, RAG upload, scoring+learning — specified in tasks.md, scheduled after slice 1 + oracle ACCEPT.

## Parity matrix (Pluely page → fate)

| Pluely | Fate |
|---|---|
| `/` (pill), live feed | R02a new InterviewView feed |
| `/chats`, `/system-prompts` | R02b slice 2 |
| RAG (resume/JD) | R02c slice 3 |
| `/responses`, scoring, learning | R02d slice 4 |
| `/audio`, `/models`, `/shortcuts`, `/screenshot`, `/dev-space`, `/settings` | reuse TEMPO equivalents, not ported |
| tray/updater/shortcuts/single-instance | TEMPO owns; Pluely shell dropped |

## Non-goals

Separate window/pill; pluely-asr sidecar; PDF parsing; cloud STT; any GPL code in tree.
