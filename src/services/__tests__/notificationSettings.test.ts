import { describe, it, expect, beforeEach } from 'vitest';
import {
  loadNotificationSettings,
  saveNotificationSettings,
  DEFAULT_NOTIFICATION_SETTINGS,
} from '../notificationSettings';
import { resetSettingsCacheForTesting, setPref, getPref } from '../settings';

describe('notificationSettings', () => {
  beforeEach(() => {
    resetSettingsCacheForTesting();
  });

  it('loads defaults when store is empty', () => {
    expect(loadNotificationSettings()).toEqual(DEFAULT_NOTIFICATION_SETTINGS);
    expect(DEFAULT_NOTIFICATION_SETTINGS).toEqual({
      missedDigestEnabled: true,
      missedDigestMax: 3,
      updateAutoCheck: true,
    });
  });

  it('round-trips a patch through prefs', async () => {
    await saveNotificationSettings({ missedDigestEnabled: false, missedDigestMax: 10 });
    expect(loadNotificationSettings()).toMatchObject({
      missedDigestEnabled: false,
      missedDigestMax: 10,
      updateAutoCheck: true,
    });
    expect(getPref('tempo_notif_missed_enabled', true)).toBe(false);
  });

  it('clamps the digest row count into 1..10', async () => {
    await saveNotificationSettings({ missedDigestMax: 99 });
    expect(loadNotificationSettings().missedDigestMax).toBe(10);
    await saveNotificationSettings({ missedDigestMax: 0 });
    expect(loadNotificationSettings().missedDigestMax).toBe(1);
    await saveNotificationSettings({ missedDigestMax: Number.NaN });
    expect(loadNotificationSettings().missedDigestMax).toBe(1);
    await setPref('tempo_notif_missed_max', 'abc');
    expect(loadNotificationSettings().missedDigestMax).toBe(3);
  });

  it('parses stored strings defensively', async () => {
    await setPref('tempo_notif_missed_enabled', 'false');
    await setPref('tempo_notif_missed_max', '5');
    await setPref('tempo_update_autocheck', 'yes-please');
    expect(loadNotificationSettings()).toMatchObject({
      missedDigestEnabled: false,
      missedDigestMax: 5,
      updateAutoCheck: true,
    });
  });
});
