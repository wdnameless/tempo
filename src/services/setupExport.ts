// src/services/setupExport.ts
// Frontend entry point for the Tempo → Obsidian setup transfer.
//
// The document is assembled entirely in Rust (`src-tauri/src/setup_export.rs`),
// where the alarms, the pomodoro preferences and the resolved sound live. A
// typed shadow of that document here would be a second author of the same wire
// format — it would drift the moment either side changed a clamp or a key, and
// the frontend never reads a single field of it: it saves a file and shows the
// chosen path. So this module owns exactly one thing: the IPC call that opens
// the OS dialog and writes the setup (interfaces.md §1, §4).

import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './platform';

/**
 * Opens the OS save dialog and writes the setup document.
 * Returns the chosen path, or `null` when the user cancels the dialog —
 * cancelling is not an error and writes nothing.
 */
export async function exportSetupToFile(): Promise<string | null> {
  if (!isTauri()) return null;
  try {
    return await invoke<string | null>('setup_export_save');
  } catch (err) {
    console.error('Failed to export setup to file:', err);
    throw err;
  }
}
