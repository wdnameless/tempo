import { isTauri } from './platform';
import { invoke } from '@tauri-apps/api/core';
import { emitDataChanged, type DataTable } from './appEvents';
import { getPref, setPref, subscribePrefs } from './settings';

const SYNCED_DATA_TABLES: readonly DataTable[] = [
  'notes',
  'alarms',
  'drawings',
  'recordings',
];

const PREF_BG_SYNC_ENABLED = 'tempo_sync_bg_enabled';
const PREF_BG_SYNC_INTERVAL_SEC = 'tempo_sync_bg_interval_sec';
const MIN_BG_SYNC_INTERVAL_SEC = 15;
const MAX_BG_SYNC_INTERVAL_SEC = 3600;
const DEFAULT_BG_SYNC_INTERVAL_SEC = 60;
const MAX_BACKOFF_MS = 10 * 60 * 1000;

export interface BackgroundSyncConfig {
  enabled: boolean;
  intervalSec: number;
}

export const DEFAULT_BACKGROUND_SYNC_CONFIG: BackgroundSyncConfig = {
  enabled: false,
  intervalSec: DEFAULT_BG_SYNC_INTERVAL_SEC,
};

function clampIntervalSec(val: unknown): number {
  const n = typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN;
  if (!Number.isFinite(n)) return DEFAULT_BG_SYNC_INTERVAL_SEC;
  return Math.max(MIN_BG_SYNC_INTERVAL_SEC, Math.min(MAX_BG_SYNC_INTERVAL_SEC, Math.round(n)));
}

export function loadBackgroundSyncConfig(): BackgroundSyncConfig {
  const rawEnabled = getPref<unknown>(PREF_BG_SYNC_ENABLED, false);
  const rawInterval = getPref<unknown>(PREF_BG_SYNC_INTERVAL_SEC, DEFAULT_BG_SYNC_INTERVAL_SEC);
  return {
    enabled: rawEnabled === true,
    intervalSec: clampIntervalSec(rawInterval),
  };
}

export async function saveBackgroundSyncConfig(
  patch: Partial<BackgroundSyncConfig>,
): Promise<BackgroundSyncConfig> {
  const cur = loadBackgroundSyncConfig();
  const next: BackgroundSyncConfig = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled,
    intervalSec: patch.intervalSec !== undefined ? clampIntervalSec(patch.intervalSec) : cur.intervalSec,
  };
  await Promise.all([
    setPref(PREF_BG_SYNC_ENABLED, next.enabled),
    setPref(PREF_BG_SYNC_INTERVAL_SEC, next.intervalSec),
  ]);
  return next;
}

export function subscribeBackgroundSyncConfig(cb: (cfg: BackgroundSyncConfig) => void): () => void {
  return subscribePrefs((key) => {
    if (key === PREF_BG_SYNC_ENABLED || key === PREF_BG_SYNC_INTERVAL_SEC) {
      cb(loadBackgroundSyncConfig());
    }
  });
}

export interface SyncTransport {
  kind: 'none' | 'folder';
  folder: string | null;
}

export interface SyncStatus {
  device_id: string;
  transport: 'none' | 'folder';
  folder: string | null;
  last_sync: string | null;
  pending: number;
  media: boolean;
}

export interface SyncOutcome {
  sent: number;
  received: number;
  applied: number;
  conflicts: number;
  media_copied: number;
}

export type SyncErrorKind =
  | 'FolderMissing'
  | 'FolderNotWritable'
  | 'NoTransport'
  | 'CorruptFile'
  | 'IoError'
  | 'Unknown';

export class SyncError extends Error {
  readonly kind: SyncErrorKind;
  readonly details?: string;

  constructor(kind: SyncErrorKind, message: string, details?: string) {
    super(message);
    this.name = 'SyncError';
    this.kind = kind;
    this.details = details;
    Object.setPrototypeOf(this, SyncError.prototype);
  }
}

/**
 * Normalises raw errors thrown from Tauri IPC / sync_now into a typed SyncError.
 */
export function toSyncError(err: unknown): SyncError {
  if (err instanceof SyncError) {
    return err;
  }

  const raw = err instanceof Error ? err.message : String(err ?? '');
  const lower = raw.toLowerCase();

  if (
    lower.includes('folder_not_found') ||
    lower.includes('folder missing') ||
    lower.includes('not found') ||
    lower.includes('no such file or directory')
  ) {
    return new SyncError('FolderMissing', 'Sync folder was not found', raw);
  }

  if (
    lower.includes('folder_inaccessible') ||
    lower.includes('permission denied') ||
    lower.includes('read-only') ||
    lower.includes('not writable')
  ) {
    return new SyncError('FolderNotWritable', 'Sync folder is not writable or inaccessible', raw);
  }

  if (lower.includes('no_transport') || lower.includes('folder_not_configured')) {
    return new SyncError('NoTransport', 'Sync transport is not configured', raw);
  }

  if (lower.includes('corrupt') || lower.includes('malformed') || lower.includes('invalid json')) {
    return new SyncError('CorruptFile', 'Corrupt peer file encountered', raw);
  }

  if (lower.includes('io error') || lower.includes('failed to write') || lower.includes('failed to read')) {
    return new SyncError('IoError', 'File I/O error during sync', raw);
  }

  return new SyncError('Unknown', raw || 'Unknown sync error', raw);
}

// In-memory fallback state for non-Tauri / mock environments
const mockStatus: SyncStatus = {
  device_id: 'mock-device-uuid',
  transport: 'none',
  folder: null,
  last_sync: null,
  pending: 0,
  media: false,
};

/**
 * Retrieves the current synchronization status from the backend.
 */
export async function getSyncStatus(): Promise<SyncStatus> {
  if (!isTauri()) {
    return { ...mockStatus };
  }
  return await invoke<SyncStatus>('sync_status');
}

/**
 * Updates the sync transport configuration (none or shared folder path).
 */
export async function setSyncTransport(
  kind: 'none' | 'folder',
  folder?: string | null
): Promise<void> {
  if (!isTauri()) {
    mockStatus.transport = kind;
    mockStatus.folder = folder ?? null;
    return;
  }
  await invoke('sync_set_transport', {
    transport: kind,
    folder: folder ?? null,
  });
}

/**
 * Enables or disables syncing of media attachment files.
 */
export async function setSyncMedia(enabled: boolean): Promise<void> {
  if (!isTauri()) {
    mockStatus.media = enabled;
    return;
  }
  await invoke('sync_set_media', { enabled });
}

let inFlightSync: Promise<SyncOutcome> | null = null;

export function isSyncInFlight(): boolean {
  return inFlightSync !== null;
}

/**
 * Executes a sync cycle against the configured transport immediately.
 * Deduplicates concurrent calls via a single-flight guard and throws SyncError on failure.
 */
export async function syncNow(): Promise<SyncOutcome> {
  if (inFlightSync) {
    return inFlightSync;
  }

  const run = async (): Promise<SyncOutcome> => {
    if (!isTauri()) {
      if (mockStatus.transport === 'none' || !mockStatus.folder) {
        throw new SyncError('NoTransport', 'Sync transport is not configured');
      }
      mockStatus.last_sync = new Date().toISOString();
      mockStatus.pending = 0;
      return {
        sent: 0,
        received: 0,
        applied: 0,
        conflicts: 0,
        media_copied: 0,
      };
    }

    try {
      const outcome = await invoke<SyncOutcome>('sync_now');
      // C1: Notify open TEMPO views whenever incoming peer entries were applied
      // so Notes/Alarms/Drawings/Recordings refresh live without restart.
      if (outcome && outcome.applied > 0) {
        for (const table of SYNCED_DATA_TABLES) {
          emitDataChanged(table);
        }
      }
      return outcome;
    } catch (err) {
      throw toSyncError(err);
    }
  };

  inFlightSync = run().finally(() => {
    inFlightSync = null;
  });
  return inFlightSync;
}

export interface BackgroundSyncLoopOptions {
  onOutcome?: (outcome: SyncOutcome) => void;
  onError?: (err: SyncError) => void;
}

/**
 * Starts an opt-in background folder-sync loop.
 * - Does nothing while `enabled` is false or transport != 'folder' or no folder is set.
 * - Re-arms immediately when background sync settings change.
 * - Applies exponential backoff on consecutive errors (capped at 10 min) and resets on success.
 */
export function startBackgroundSyncLoop(opts?: BackgroundSyncLoopOptions): () => void {
  let disposed = false;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let consecutiveErrors = 0;

  const clearTimer = () => {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  };

  const scheduleNext = (delayMs: number) => {
    clearTimer();
    if (disposed) return;
    const cfg = loadBackgroundSyncConfig();
    if (!cfg.enabled) return;
    timerId = setTimeout(() => {
      void tick();
    }, Math.max(1000, delayMs));
  };

  const tick = async () => {
    if (disposed) return;
    const cfg = loadBackgroundSyncConfig();
    if (!cfg.enabled) return;

    const baseDelayMs = cfg.intervalSec * 1000;
    if (isSyncInFlight()) {
      scheduleNext(baseDelayMs);
      return;
    }

    try {
      const status = await getSyncStatus();
      if (disposed) return;
      if (status.transport !== 'folder' || !status.folder) {
        consecutiveErrors = 0;
        scheduleNext(baseDelayMs);
        return;
      }
      const outcome = await syncNow();
      consecutiveErrors = 0;
      opts?.onOutcome?.(outcome);
      scheduleNext(baseDelayMs);
    } catch (err) {
      consecutiveErrors += 1;
      const syncErr = toSyncError(err);
      opts?.onError?.(syncErr);
      const backoffMs = Math.min(MAX_BACKOFF_MS, baseDelayMs * 2 ** Math.min(consecutiveErrors, 4));
      scheduleNext(backoffMs);
    }
  };

  const unsub = subscribeBackgroundSyncConfig((cfg) => {
    consecutiveErrors = 0;
    clearTimer();
    if (cfg.enabled && !disposed) {
      scheduleNext(cfg.intervalSec * 1000);
    }
  });

  const initial = loadBackgroundSyncConfig();
  if (initial.enabled) {
    scheduleNext(initial.intervalSec * 1000);
  }

  return () => {
    disposed = true;
    clearTimer();
    unsub();
  };
}

/**
 * Returns the count of pending local journal entries waiting to be synced.
 */
export async function syncPending(): Promise<number> {
  if (!isTauri()) {
    return mockStatus.pending;
  }
  return await invoke<number>('sync_pending');
}
