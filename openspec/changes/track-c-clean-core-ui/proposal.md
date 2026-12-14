# Proposal: track-c-clean-core-ui

## Why
The current sidebar lists 11 top-level sections while hiding Gemini Live behind a narrow vertical "AI" tab on the right edge, making the UI feel cluttered and burying the primary voice-operator experience.

## What Changes
- Add `src/services/sidebarModules.ts` managing optional sidebar modules (default hidden in sidebar, toggleable in Settings, persisted via `StoreService`).
- Add `src/components/LiveHubView.tsx` as a clean full-screen voice-operator hub mounted under the primary `live` sidebar section.
- Refine `src/App.tsx` sidebar styling, core 5-section default (`live`, `stt`, `dashboard`, `day`, `settings`), live-active indicator dot, and reactive module toggling.
- Add a "Sidebar Modules" toggle block in `src/components/SettingsView.tsx` (General tab) with RU/EN i18n strings.
