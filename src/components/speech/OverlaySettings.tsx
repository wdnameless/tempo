import React, { useEffect, useState } from 'react';
import type { SpeechConfig } from '../../services/speechSettings';
import { I18nService } from '../../services/i18n';
import { outputDevices } from '../../services/stt';
import { Toggle } from '../ui/Toggle';
import { Row } from '../ui/Row';

export interface SpeechSectionProps {
  config: SpeechConfig;
  onChange: (patch: Partial<SpeechConfig>) => void;
  disabled?: boolean;
}

export type OverlaySettingsProps = SpeechSectionProps;

const selectClass =
  'px-2.5 py-1.5 rounded-md border text-xs bg-[var(--elevated)] text-[var(--text)] border-[var(--border)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)] disabled:opacity-50';

/**
 * Overlay presentation, in Handy's vocabulary: style, position, and whether the
 * system output is muted while recording.
 *
 * Style is what users actually notice — `live` is the transcript panel, `minimal`
 * the pill alone, `none` hides the overlay entirely (the in-app pill stays as the
 * fallback so a hotkey always gives feedback).
 */
export const OverlaySettings: React.FC<OverlaySettingsProps> = ({ config, onChange, disabled = false }) => {
  const t = I18nService.t();
  const [devices, setDevices] = useState<string[]>([]);

  useEffect(() => {
    let mounted = true;
    void outputDevices()
      .then((list) => {
        // The IPC bridge can resolve `undefined` (no host command, or a mocked
        // test environment); an array is the only shape this component renders.
        if (mounted) setDevices(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        if (mounted) setDevices([]);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const style = config.overlayStyle ?? 'live';
  const position = config.overlayPosition ?? 'bottom';

  return (
    <div data-testid="overlay-settings" className="space-y-4">
      <Row
        label={t.settingsSpeechOverlayStyle}
        description={t.settingsSpeechOverlayStyleHint}
        control={
          <select
            aria-label={t.settingsSpeechOverlayStyle}
            data-testid="overlay-style-select"
            value={style}
            disabled={disabled}
            onChange={(e) => onChange({ overlayStyle: e.target.value as SpeechConfig['overlayStyle'] })}
            className={selectClass}
          >
            <option value="live">{t.settingsSpeechOverlayLive}</option>
            <option value="minimal">{t.settingsSpeechOverlayMinimal}</option>
            <option value="none">{t.settingsSpeechOverlayNone}</option>
          </select>
        }
      />

      <Row
        label={t.settingsSpeechOverlayPosition}
        control={
          <select
            aria-label={t.settingsSpeechOverlayPosition}
            data-testid="overlay-position-select"
            value={position}
            // Position only means something when something is drawn.
            disabled={disabled || style === 'none'}
            onChange={(e) => onChange({ overlayPosition: e.target.value as SpeechConfig['overlayPosition'] })}
            className={selectClass}
          >
            <option value="bottom">{t.settingsSpeechOverlayBottom}</option>
            <option value="top">{t.settingsSpeechOverlayTop}</option>
          </select>
        }
      />

      <Row
        label={t.settingsSpeechMuteWhileRecording}
        description={t.settingsSpeechMuteWhileRecordingHint}
        control={
          <span data-testid="mute-while-recording-toggle">
            <Toggle
              checked={Boolean(config.muteWhileRecording)}
              disabled={disabled}
              onChange={(checked) => onChange({ muteWhileRecording: checked })}
            />
          </span>
        }
      />

      <Row
        label={t.settingsSpeechOutputDevice}
        control={
          <select
            aria-label={t.settingsSpeechOutputDevice}
            data-testid="output-device-select"
            value={config.outputDevice ?? ''}
            disabled={disabled}
            onChange={(e) => onChange({ outputDevice: e.target.value === '' ? null : e.target.value })}
            className={selectClass}
          >
            <option value="">{t.settingsSpeechOutputDefault}</option>
            {devices.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        }
      />
    </div>
  );
};

export default OverlaySettings;
