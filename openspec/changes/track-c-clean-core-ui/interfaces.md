# Interfaces: track-c-clean-core-ui

## `src/services/sidebarModules.ts`
- `export type OptionalModuleId = 'calendar' | 'notes' | 'recordings' | 'player' | 'stats' | 'translate' | 'interview';`
- `export const OPTIONAL_MODULE_IDS: readonly OptionalModuleId[]`
- `export type SidebarModulesConfig = Record<OptionalModuleId, boolean>;`
- `export const DEFAULT_SIDEBAR_MODULES: SidebarModulesConfig` (all `false` for clean core)
- `export function loadSidebarModules(): SidebarModulesConfig`
- `export function saveSidebarModules(next: SidebarModulesConfig): void`
- `export function toggleSidebarModule(id: OptionalModuleId, enabled: boolean): SidebarModulesConfig`
- `export function resetSidebarModules(): SidebarModulesConfig`
- `export function subscribeSidebarModules(cb: (cfg: SidebarModulesConfig) => void): () => void`

## `src/components/LiveHubView.tsx`
- `export interface LiveHubViewProps { onOpenSettings: () => void; }`
- Starts/stops `LiveVoice.start()` / `LiveVoice.stop()`, displays session start error with retry, renders `LiveVoicePanel` in a clean spacious full-view layout with empty-state voice command hints (PC control, OMP dev task formulation, dictation).

## `src/App.tsx`
- `ScreenId` adds `'live'`.
- Default `activeTab`: keep `'live'` or `'dashboard'`? Check existing `App.test.tsx` expectations first: if `App.test.tsx` expects `dashboard` initially, either update `App.test.tsx` cleanly if intentional or default to `'live'` with clear test updates. Prefer `'live'` as default home screen of the voice-first shell (updating any single test asserting default tab if needed, while preserving every functional test!).
- Sidebar renders core 5 sections (`live`, `stt`, `dashboard`, `day`, `settings`) + enabled optional modules from `sidebarModules`.
