# Recon: merge + release v0.26.0

## Split (master was dirty with foreign handy-parity wave)

- Fully foreign → stash@{1}: stt/{capture,vad,dictation,mod}.rs, AudioSettings, CustomWordsSettings, i18n, speechSettings.
  My 2 clippy lines (dictation contains, mod eq_ignore_ascii_case) + 6-line speechSettings unblock dropped with them:
  they belong to the foreign context, useless without it.
- Mixed lib.rs: kept 8 CDP hunks, removed 1 foreign (always_on_microphone @1784) — owner's stash has no lib.rs,
  foreign hunk LOST unless owner re-applies (1 line + comment; flagged to user).
- Mixed SpeechPanel.tsx: re-applied only D-UI2 hunk on clean HEAD; foreign overlay-style hunk in stash@{0}.

## Gates on split tree (before merge)

- bun run check: 117/117 files, 1193/1193 tests green.
- cargo test: 374/374 (378 minus 4 foreign handy tests in stash). clippy -D warnings clean.
- tauri build --no-bundle: release tempo.exe 58MB, launched, window responds, no debug port (Docker :9998 unrelated), killed.

## Merge + release

- feat/trainer-qa-cdp-analytics: 4 atomic commits → squash 97f1834 into master + version 0.26.0
  (package.json, Cargo.toml, Cargo.lock, tauri.conf.json) → tag v0.26.0 → pushed.
- CI on merge: frontend FAILED on DrawingsView race (untouched file, loading-state timing; local 9/9).
  Fix 4c93417 (findByText) → CI success frontend+backend.
- Release v0.26.0: build+portable+sign SUCCESS, Collect artifacts FAILED — GitHub artifact quota.
  Deleted 12 old artifacts (kept 4 newest, user-approved); rerun still quota-hit (usage recalc 6–12h).
  Manual release impossible without TAURI_SIGNING_PRIVATE_KEY (would break updater latest.json chain).
- NEXT: `gh run rerun 39806186100 --failed` after quota recalc (~6–12h from 2026-10-22 19:35 UTC).

## Acceptance

- [x] Waves merged to master, foreign work preserved in stash (except 1 lib.rs hunk — see above)
- [x] Full gates green on split tree + CI green on master
- [x] Release binary built locally and smoke-verified
- [ ] GitHub Release v0.26.0 published (blocked: quota recalc, rerun cmd above)
