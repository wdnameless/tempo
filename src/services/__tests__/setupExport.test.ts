import { describe, it, expect, beforeEach, vi } from 'vitest';
import { exportSetupToFile } from '../setupExport';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

vi.mock('../platform', () => ({
  isTauri: vi.fn(() => true),
}));

import { invoke } from '@tauri-apps/api/core';

/**
 * This module is the IPC seam only — the document itself is assembled in Rust,
 * and `src-tauri/src/setup_export.rs` owns its tests against a real SQLite
 * connection (format, version, resolved sounds, secret exclusion, all five
 * repeat kinds). What must hold here is the dialog contract: one command, the
 * chosen path comes back, a cancellation is a `null`, and a real write failure
 * is not swallowed into a success.
 */
describe('setupExport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns the chosen path when the user saves', async () => {
    vi.mocked(invoke).mockResolvedValueOnce('C:\\Users\\User\\Documents\\tempo-setup.json');

    const result = await exportSetupToFile();

    expect(invoke).toHaveBeenCalledWith('setup_export_save');
    expect(result).toBe('C:\\Users\\User\\Documents\\tempo-setup.json');
  });

  it('returns null and surfaces no error when the dialog is cancelled', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(null);

    await expect(exportSetupToFile()).resolves.toBeNull();
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('propagates a real write failure instead of reporting success', async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error('Failed to write export file'));

    await expect(exportSetupToFile()).rejects.toThrow(/Failed to write export file/);
  });
});
