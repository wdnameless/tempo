import React, { useEffect, useState } from 'react';
import type { SpeechConfig, ShortcutActivation } from '../../services/speechSettings';
import { I18nService } from '../../services/i18n';
import { getPref, setPref } from '../../services/settings';
import { Segmented } from '../ui/Segmented';
import { Slider } from '../ui/Slider';
import { Toggle } from '../ui/Toggle';
import { HotkeyRecorder } from './HotkeyRecorder';
import { hotkeyStatus, resumeShortcuts, suspendShortcuts, type HotkeyStatus } from '../../services/stt';
export const GLOBAL_HOTKEYS_PREF_KEY = 'tempo_global_hotkeys_enabled';
export interface PttSettingsProps {
  config: SpeechConfig;
  onChange: (patch: Partial<SpeechConfig>) => void;
  disabled?: boolean;
}

export const PttSettings: React.FC<PttSettingsProps> = ({
  config,
  onChange,
  disabled = false,
}) => {
  const t = I18nService.t();

  const activationOptions = [
    {
      value: 'hold_or_toggle' as ShortcutActivation,
      label: t.settingsSpeechActivationHoldOrToggle,
    },
    {
      value: 'push_to_talk' as ShortcutActivation,
      label: t.settingsSpeechActivationPushToTalk,
    },
    {
      value: 'toggle' as ShortcutActivation,
      label: t.settingsSpeechActivationToggle,
    },
  ];

  const getActivationDescription = (mode: ShortcutActivation) => {
    switch (mode) {
      case 'hold_or_toggle':
        return t.settingsSpeechActivationHoldOrToggleDesc;
      case 'push_to_talk':
        return t.settingsSpeechActivationPushToTalkDesc;
      case 'toggle':
        return t.settingsSpeechActivationToggleDesc;
    }
  };

  return (
    <div className="space-y-4">
      {/* Activation Mode */}
      <div
        className="p-4 rounded-[10px] border space-y-3"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex flex-col gap-1">
          <div className="text-sm font-medium" style={{ color: 'var(--text)' }}>
            {t.settingsSpeechActivationMode}
          </div>
          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {getActivationDescription(config.activation)}
          </div>
        </div>

        <Segmented<ShortcutActivation>
          value={config.activation}
          options={activationOptions}
          onChange={(val) => onChange({ activation: val })}
          disabled={disabled}
        />
      </div>

      {/* Global hotkeys kill-switch */}
      <div
        className="p-4 rounded-[10px] border space-y-2"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <div className="text-sm font-medium" style={{ color: 'var(--text)' }}>
              {t.settingsSpeechGlobalHotkeys}
            </div>
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {t.settingsSpeechGlobalHotkeysHint}
            </div>
          </div>
          <GlobalHotkeysToggle disabled={disabled} />
        </div>
      </div>


      {/* Dictation Hotkey */}
      <div
        className="p-4 rounded-[10px] border space-y-2"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <div className="text-sm font-medium" style={{ color: 'var(--text)' }}>
              {t.settingsSpeechHotkey}
            </div>
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {t.settingsSpeechEnableHint}
            </div>
          </div>

          <HotkeyRecorder
            value={config.hotkey}
            onChange={(hotkey) => onChange({ hotkey })}
            placeholder={t.settingsSpeechHotkeyPlaceholder}
            disabled={disabled}
            field="transcribe"
          />
        </div>
      </div>

      {/* Cancel Hotkey */}
      <div
        className="p-4 rounded-[10px] border space-y-2"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <div className="text-sm font-medium" style={{ color: 'var(--text)' }}>
              {t.settingsSpeechCancelHotkey}
            </div>
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {t.dictationIndicatorCancel}
            </div>
          </div>

          <HotkeyRecorder
            value={config.cancelHotkey}
            onChange={(cancelHotkey) => onChange({ cancelHotkey })}
            placeholder={t.settingsSpeechCancelHotkeyPlaceholder}
            disabled={disabled}
            field="cancel"
          />
        </div>
        <HotkeyStatusRow hotkey={config.hotkey} cancelHotkey={config.cancelHotkey} />
      </div>

      {/* Hold Threshold Slider (only relevant for hold_or_toggle and push_to_talk) */}
      {config.activation !== 'toggle' && (
        <div
          className="p-4 rounded-[10px] border space-y-3"
          style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-col gap-0.5">
              <div className="text-sm font-medium" style={{ color: 'var(--text)' }}>
                {t.settingsSpeechHoldThreshold}
              </div>
              <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {t.settingsSpeechHoldThresholdDesc}
              </div>
            </div>
            <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded bg-[var(--elevated)]" style={{ color: 'var(--text)' }}>
              {config.holdThresholdMs} ms
            </span>
          </div>

          <Slider
            value={config.holdThresholdMs}
            min={100}
            max={1000}
            step={25}
            onChange={(val) => onChange({ holdThresholdMs: val })}
            minLabel="100ms"
            maxLabel="1000ms"
            disabled={disabled}
          />
        </div>
      )}
    </div>
  );
};

function GlobalHotkeysToggle({ disabled = false }: { disabled?: boolean }) {
  const t = I18nService.t();
  const [enabled, setEnabled] = useState(() => getPref<boolean>(GLOBAL_HOTKEYS_PREF_KEY, true));
  const [suspended, setSuspended] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    void hotkeyStatus().then((s) => {
      if (alive && s) {
        setSuspended(s.suspended);
        if (s.suspended) setEnabled(false);
      }
    });
    return () => {
      alive = false;
    };
  }, []);
  const onToggle = async (next: boolean) => {
    setEnabled(next);
    await setPref(GLOBAL_HOTKEYS_PREF_KEY, next);
    try {
      if (next) await resumeShortcuts();
      else await suspendShortcuts();
    } catch {
      // status row below surfaces the failure; toggle already persisted
    }
    void hotkeyStatus().then((s) => {
      if (s) setSuspended(s.suspended);
    });
  };
  return (
    <div className="flex items-center gap-2" data-testid="global-hotkeys-toggle">
      {suspended !== null && (
        <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {suspended ? t.settingsSpeechHotkeySuspended : t.settingsSpeechHotkeyActive}
        </span>
      )}
      <Toggle checked={enabled} onChange={(v) => void onToggle(v)} disabled={disabled} />
    </div>
  );
}

function HotkeyStatusRow({ hotkey, cancelHotkey }: { hotkey: string; cancelHotkey: string }) {
  const t = I18nService.t();
  const [status, setStatus] = useState<HotkeyStatus | null>(null);
  useEffect(() => {
    let alive = true;
    void hotkeyStatus().then((s) => {
      if (alive) setStatus(s);
    });
    return () => {
      alive = false;
    };
  }, [hotkey, cancelHotkey]);
  if (!status) return null;
  const rows: Array<[string, string, boolean]> = [
    [t.settingsSpeechHotkey, status.transcribe ?? hotkey, status.transcribeRegistered],
    [t.settingsSpeechCancelHotkey, status.cancel ?? cancelHotkey, status.cancelRegistered],
  ];
  return (
    <div className="flex flex-col gap-1 pt-1">
      {rows.map(([label, keys, ok]) => (
        <div key={label} className="flex items-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
          <span
            className="inline-block w-2 h-2 rounded-full"
            style={{ backgroundColor: ok ? '#22c55e' : '#ef4444' }}
          />
          <span>
            {label}: {keys || '—'} — {ok ? t.settingsSpeechHotkeyActive : t.settingsSpeechHotkeyBlocked}
          </span>
        </div>
      ))}
      {status.suspended && (
        <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {t.settingsSpeechHotkeySuspended}
        </div>
      )}
    </div>
  );
}
