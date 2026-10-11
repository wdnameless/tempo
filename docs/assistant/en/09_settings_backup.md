# Settings, Backups, and Red Zone

## What this section does
- Themes, accent colors, sounds, and task rollover.
- Export full setup to JSON (`exportSetupToFile`).
- Data directories, speech models, and autostart toggle.
- Hotkey configuration.

## Red Zone (manual setup only)
The assistant cannot access secrets, paths, or sync:
1. Enter AI API key: Settings → AI → API Key field → Save Key. Stored locally and hidden from assistant.
2. Change data & vault folders: Settings → Storage/Sync (or notes tree). Warning: backup data before moving! App restart required afterwards.
3. Configure sync: Settings → Storage/Sync → Device Sync → select Shared Folder (`folder`), set path, toggle media, click "Sync Now".

## Typical tasks
1. Export backup: click "Export Setup" to save JSON file.
2. Change theme: in General choose theme and accent color.
3. Rebind shortcut: in Shortcuts click binding and press new keys.

## Hotkeys
- `?` — open Settings (outside text inputs).
- `⌘B` / `Ctrl+B` — toggle sidebar.

## Limitations
- Red Zone parameters (API keys, storage paths, sync) are strictly configured by the user in Settings UI.
