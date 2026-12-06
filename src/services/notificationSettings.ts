import { getPref, setPref, subscribePrefs } from './settings';

export interface NotificationSettings {
  /** Show the "missed today" digest card. */
  missedDigestEnabled: boolean;
  /** Rows shown in the digest card (1..10). */
  missedDigestMax: number;
  /** Check for updates automatically on startup. */
  updateAutoCheck: boolean;
}

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  missedDigestEnabled: true,
  missedDigestMax: 3,
  updateAutoCheck: true,
};

export const PREF_NOTIF_MISSED_ENABLED = 'tempo_notif_missed_enabled';
export const PREF_NOTIF_MISSED_MAX = 'tempo_notif_missed_max';
export const PREF_UPDATE_AUTOCHECK = 'tempo_update_autocheck';

function parseBoolean(val: unknown, fallback: boolean): boolean {
  if (typeof val === 'boolean') return val;
  if (val === 'true') return true;
  if (val === 'false') return false;
  return fallback;
}

function parseCount(val: unknown, fallback: number): number {
  const n =
    typeof val === 'number' ? val : typeof val === 'string' ? parseInt(val.trim(), 10) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(10, Math.max(1, Math.round(n)));
}

export function loadNotificationSettings(): NotificationSettings {
  return {
    missedDigestEnabled: parseBoolean(
      getPref(PREF_NOTIF_MISSED_ENABLED, undefined),
      DEFAULT_NOTIFICATION_SETTINGS.missedDigestEnabled,
    ),
    missedDigestMax: parseCount(
      getPref(PREF_NOTIF_MISSED_MAX, undefined),
      DEFAULT_NOTIFICATION_SETTINGS.missedDigestMax,
    ),
    updateAutoCheck: parseBoolean(
      getPref(PREF_UPDATE_AUTOCHECK, undefined),
      DEFAULT_NOTIFICATION_SETTINGS.updateAutoCheck,
    ),
  };
}

export async function saveNotificationSettings(
  patch: Partial<NotificationSettings>,
): Promise<void> {
  const current = loadNotificationSettings();
  const writes: Promise<void>[] = [];
  if (patch.missedDigestEnabled !== undefined) {
    writes.push(
      setPref(
        PREF_NOTIF_MISSED_ENABLED,
        parseBoolean(patch.missedDigestEnabled, current.missedDigestEnabled),
      ),
    );
  }
  if (patch.missedDigestMax !== undefined) {
    writes.push(
      setPref(
        PREF_NOTIF_MISSED_MAX,
        parseCount(patch.missedDigestMax, current.missedDigestMax),
      ),
    );
  }
  if (patch.updateAutoCheck !== undefined) {
    writes.push(
      setPref(
        PREF_UPDATE_AUTOCHECK,
        parseBoolean(patch.updateAutoCheck, current.updateAutoCheck),
      ),
    );
  }
  await Promise.all(writes);
}

export function subscribeNotificationSettings(
  cb: (s: NotificationSettings) => void,
): () => void {
  return subscribePrefs((key) => {
    if (
      key === PREF_NOTIF_MISSED_ENABLED ||
      key === PREF_NOTIF_MISSED_MAX ||
      key === PREF_UPDATE_AUTOCHECK
    ) {
      cb(loadNotificationSettings());
    }
  });
}
