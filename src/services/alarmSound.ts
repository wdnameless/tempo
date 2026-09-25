import type { Alarm, AlarmPreview } from './alarms';
import type { Translations } from './i18n';
import { StoreService, normalizeLegacyAlarmSounds, LEGACY_SOUND_NORMALIZED_PREF } from './store';
export { normalizeLegacyAlarmSounds, LEGACY_SOUND_NORMALIZED_PREF };

export const DEFAULT_SOUND_PREF = 'tempo_alarm_sound_default';
export const SOUND_OVERRIDE_PREF = (alarmId: string) => `tempo_alarm_sound_override_${alarmId}`;
export const FALLBACK_ALARM_SOUND = 'gentle';

const BUILTIN_IDS: Record<string, true> = {
  gentle: true,
  chime: true,
  arpeggio: true,
  bell: true,
  radar: true,
  energetic: true,
  beep: true,
};

export function isKnownSound(sound: string | null | undefined): boolean {
  if (!sound || typeof sound !== 'string') return false;
  const trimmed = sound.trim();
  if (!trimmed) return false;
  if (BUILTIN_IDS[trimmed]) return true;
  // Custom audio file paths (contains slashes or file extension)
  if (/[\\/.]/.test(trimmed)) return true;
  return false;
}

export function getDefaultAlarmSound(): string {
  const customDefault = StoreService.getPreference<string>(DEFAULT_SOUND_PREF, '');
  if (isKnownSound(customDefault)) return customDefault;

  const legacyProfile = StoreService.getPreference<string>('tempo_alarm_sound_profile', '');
  if (isKnownSound(legacyProfile)) return legacyProfile;

  return FALLBACK_ALARM_SOUND;
}

export function setDefaultAlarmSound(sound: string): void {
  StoreService.setPreference(DEFAULT_SOUND_PREF, sound);
  StoreService.setPreference('tempo_alarm_sound_profile', sound);
}

export function getAlarmSoundOverride(alarmId: string): string | null {
  if (!alarmId) return null;
  const pref = StoreService.getPreference<string>(SOUND_OVERRIDE_PREF(alarmId), '');
  return isKnownSound(pref) ? pref : null;
}

export function setAlarmSoundOverride(alarmId: string, sound: string | null): void {
  if (!alarmId) return;
  StoreService.setPreference(SOUND_OVERRIDE_PREF(alarmId), sound || '');
}

/**
 * Single resolution point for every ring path.
 * If alarm has an explicit override (or SOUND_OVERRIDE_PREF), the override wins.
 * If sound is 'default' or not overridden, the default sound applies.
 * Unknown sound / id falls back safely to default or fallback sound ('gentle').
 */
export function resolveAlarmSound(alarm?: Pick<Alarm, 'id' | 'sound'> | null): string {
  const defaultSound = getDefaultAlarmSound();

  if (!alarm) return defaultSound;

  const prefOverride = alarm.id ? getAlarmSoundOverride(alarm.id) : null;
  const rawSound = alarm.sound?.trim();

  // If explicit sound property is provided on the alarm object
  if (rawSound && rawSound !== 'default') {
    if (isKnownSound(rawSound)) {
      return rawSound;
    }
    // Unknown sound provided -> falls back to default or FALLBACK_ALARM_SOUND
    return isKnownSound(defaultSound) ? defaultSound : FALLBACK_ALARM_SOUND;
  }

  // If alarm sound is 'default' or unset, check if an override pref exists for this alarm id
  if (prefOverride && isKnownSound(prefOverride)) {
    return prefOverride;
  }

  // Default applies
  return isKnownSound(defaultSound) ? defaultSound : FALLBACK_ALARM_SOUND;
}

/**
 * Human countdown for alarm hero display:
 * «через 2 ч 15 мин», «сейчас», or «Пропущен» if in the past.
 */
export function formatCountdown(
  nextIso: string | undefined,
  now: Date,
  t?: Translations,
): string {
  if (!nextIso) return '';
  const target = new Date(nextIso);
  const targetMs = target.getTime();
  if (isNaN(targetMs)) return '';

  const nowMs = now.getTime();
  const diffMs = targetMs - nowMs;

  const isRu = t?.alarmsToday ? t.alarmsToday === 'Сегодня' : true;

  // Past boundary
  if (diffMs < 0) {
    return t?.alarmsSkipped || (isRu ? 'Пропущен' : 'Missed');
  }

  // Soon boundary: within 60 seconds
  if (diffMs < 60_000) {
    return isRu ? 'сейчас' : 'now';
  }

  // Minutes / hours / days
  const totalMinutes = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;

  if (isRu) {
    if (days > 0) {
      const parts = [`${days} д`];
      if (hours > 0) parts.push(`${hours} ч`);
      return `через ${parts.join(' ')}`;
    }
    if (hours > 0) {
      const parts = [`${hours} ч`];
      if (minutes > 0) parts.push(`${minutes} мин`);
      return `через ${parts.join(' ')}`;
    }
    return `через ${minutes} мин`;
  } else {
    if (days > 0) {
      const parts = [`${days} d`];
      if (hours > 0) parts.push(`${hours} h`);
      return `in ${parts.join(' ')}`;
    }
    if (hours > 0) {
      const parts = [`${hours} h`];
      if (minutes > 0) parts.push(`${minutes} min`);
      return `in ${parts.join(' ')}`;
    }
    return `in ${minutes} min`;
  }
}

/**
 * Sort alarms so the soonest-ringing alarms come first.
 * Derived (schedule) rows are preserved and sorted naturally.
 * Inactive or unscheduled alarms follow active scheduled ones.
 */
export function sortByNextRing(
  alarms: Alarm[],
  previews: Record<string, AlarmPreview>,
  now: Date = new Date(),
): Alarm[] {
  const nowMs = now.getTime();

  return [...alarms].sort((a, b) => {
    const previewA = previews[a.id];
    const previewB = previews[b.id];

    // Find the next upcoming ring (not past)
    const nextIsoA = a.enabled
      ? previewA?.next?.find((iso) => {
          const t = new Date(iso).getTime();
          return !isNaN(t) && t >= nowMs - 30_000;
        }) ?? previewA?.next?.[0]
      : undefined;

    const nextIsoB = b.enabled
      ? previewB?.next?.find((iso) => {
          const t = new Date(iso).getTime();
          return !isNaN(t) && t >= nowMs - 30_000;
        }) ?? previewB?.next?.[0]
      : undefined;

    const timeA = nextIsoA ? new Date(nextIsoA).getTime() : Infinity;
    const timeB = nextIsoB ? new Date(nextIsoB).getTime() : Infinity;

    if (timeA !== timeB) {
      return timeA - timeB;
    }

    // Secondary: enabled first
    if (a.enabled !== b.enabled) {
      return a.enabled ? -1 : 1;
    }

    // Tertiary: configured time string
    const timeComp = a.time.localeCompare(b.time);
    if (timeComp !== 0) return timeComp;

    // Stable tie breaker
    const labelComp = a.label.localeCompare(b.label);
    if (labelComp !== 0) return labelComp;

    return a.id.localeCompare(b.id);
  });
}
