import React, { useState, useEffect, useCallback } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import { I18nService } from '../services/i18n';
import {
  getAlarmAudioPrefs,
  setAlarmAudioPrefs,
  type AlarmAudioPrefs,
  DEFAULT_ALARM_AUDIO_PREFS,
  BUILTIN_ALARM_PROFILES,
} from '../services/alarmAudio';
import { getDefaultAlarmSound, setDefaultAlarmSound } from '../services/alarmSound';
import { Toggle } from './ui';

export interface AlarmAudioProps {
  onAudioPrefsChange?: (prefs: AlarmAudioPrefs) => void;
  className?: string;
}

export const AlarmAudio: React.FC<AlarmAudioProps> = ({ onAudioPrefsChange, className = '' }) => {
  const t = I18nService.t();
  const [prefs, setPrefs] = useState<AlarmAudioPrefs>(DEFAULT_ALARM_AUDIO_PREFS);
  const [defaultSound, setDefaultSound] = useState<string>(() => getDefaultAlarmSound());
  useEffect(() => {
    let mounted = true;
    void getAlarmAudioPrefs().then((loaded) => {
      if (mounted) setPrefs(loaded);
    });
    return () => {
      mounted = false;
    };
  }, []);

  const updatePrefs = useCallback(
    (patch: Partial<AlarmAudioPrefs>) => {
      setPrefs((prev) => {
        const next = { ...prev, ...patch };
        void setAlarmAudioPrefs(patch);
        onAudioPrefsChange?.(next);
        return next;
      });
    },
    [onAudioPrefsChange],
  );

  const handleToggleEnabled = (enabled: boolean) => {
    updatePrefs({ enabled });
  };

  const handleVolumeChange = (volume: number) => {
    updatePrefs({ volume });
  };

  const handleDefaultSoundChange = (sound: string) => {
    setDefaultSound(sound);
    setDefaultAlarmSound(sound);
    updatePrefs({ profile: sound });
  };
  return (
    <div
      className={`rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 transition-colors hover:border-[var(--border-strong)] ${className}`}
      data-testid="alarm-audio-settings"
    >
      {/* Icon & Label */}
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={() => handleToggleEnabled(!prefs.enabled)}
          className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-control)] hover:bg-[var(--surface-hover)] transition-colors text-[var(--accent)] shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          title={prefs.enabled ? t.settingsAlarmSoundEnabled : t.settingsAlarmSoundDisabled}
          aria-label={prefs.enabled ? t.settingsAlarmSoundEnabled : t.settingsAlarmSoundDisabled}
          aria-pressed={prefs.enabled}
        >
          {prefs.enabled ? (
            <Volume2 className="w-4 h-4 text-[var(--accent)]" />
          ) : (
            <VolumeX className="w-4 h-4 text-[var(--text-faint)]" />
          )}
        </button>
        <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] truncate">
          {t.settingsAlarmAudio}
        </span>
      </div>

      {/* Default sound selector */}
      <div className="flex items-center gap-2 min-w-0">
        <label htmlFor="default-alarm-sound-select" className="hidden sm:inline text-xs text-[var(--text-muted)]">
          {t.alarmsSound}:
        </label>
        <select
          id="default-alarm-sound-select"
          value={defaultSound}
          onChange={(e) => handleDefaultSoundChange(e.target.value)}
          data-testid="default-alarm-sound-select"
          aria-label={`${t.alarmsSound} (${t.alarmsRepeatOnce || 'по умолчанию'})`}
          className="h-9 max-w-[180px] bg-[var(--elevated)] hover:border-[var(--border-strong)] border border-[var(--border)] rounded-[var(--radius-control)] px-2.5 text-xs text-[var(--text)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] cursor-pointer transition-colors"
        >
          {BUILTIN_ALARM_PROFILES.map((p) => (
            <option key={p.id} value={p.id} className="bg-[var(--surface)] text-[var(--text)]">
              {p.label}
            </option>
          ))}
        </select>
      </div>
      {/* Volume slider & Toggle */}
      <div className="flex items-center gap-3 shrink-0">
        {prefs.enabled && (
          <div className="flex items-center gap-2">
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={prefs.volume}
              onChange={(e) => handleVolumeChange(parseFloat(e.target.value))}
              aria-label={t.settingsAlarmVolume}
              data-testid="slider-alarm-volume"
              className="w-20 sm:w-28 accent-[var(--accent)] cursor-pointer h-1.5 bg-[var(--surface-active)] rounded-lg"
            />
            <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)] w-8 text-right">
              {Math.round(prefs.volume * 100)}%
            </span>
          </div>
        )}
        <Toggle
          checked={prefs.enabled}
          onChange={handleToggleEnabled}
          data-testid="toggle-alarm-audio-enabled"
          aria-label={t.settingsAlarmAudio}
        />
      </div>
    </div>
  );
};
