import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Bell, BellOff, Volume2, VolumeX } from 'lucide-react';
import type { AlarmItem, ThemeColors } from '../types';
import { soundService } from '../services/sound';
import { StoreService } from '../services/store';
import { isTauri } from '../services/platform';
import { onDataChanged } from '../services/appEvents';
import { listAlarms, alarmToScheduledAlarm, toAlarm } from '../services/alarms';
import { recordAlarmEvent } from '../services/alarmEvents';
import { resolveAlarmSound } from '../services/alarmSound';
import { getAlarmMedia, resolveAlarmMediaSrc } from '../services/alarmMedia';
import { loadNotificationSettings, subscribeNotificationSettings } from '../services/notificationSettings';
/** "на 12 мин позже" — how far past its own time a missed alarm was noticed. */
function formatLate(minutes: number): string {
  if (minutes < 60) return `на ${minutes} мин позже`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `на ${hours} ч позже` : `на ${hours} ч ${rest} мин позже`;
}

/** What the backend reports when an alarm rings. */
interface FiredPayload {
  id: string;
  label: string;
  time: string;
  voice_prompt: string | null;
  note?: string | null;
  snoozed_for: number;
  late_by_minutes: number;
  consumed: boolean;
}

interface AlarmCenterProps {
  theme: ThemeColors;
  /** Every firing the backend should enforce, schedules already expanded. */
  firings: AlarmItem[];
  /** Alarm volume 0..1, mirrored to the backend ringer. */
  alarmVolume: number;
  /** Whether alarms make a sound at all; muting passes volume 0. */
  alarmEnabled: boolean;
  /** A one-shot alarm switched itself off after ringing. */
  onDisableAlarm?: (id: string) => void;
  /** Alarms whose moment passed without ringing, so they can be shown. */
  missed: MissedAlarm[];
  /** Acknowledges the missed list. */
  onDismissMissed: () => void;
  /** False until the stored schedule has been read. */
  hydrated: boolean;
  children: React.ReactNode;
}

/** An alarm whose moment passed while nothing was listening. */
export interface MissedAlarm {
  id: string;
  label: string;
  time: string;
  late_by_minutes: number;
}

/**
 * Owns alarm firing for the whole application.
 *
 * Firing used to live inside the Alarms sub-tab, which meant the schedule was
 * never pushed to the backend and the ringing UI was never mounted unless the
 * user happened to be looking at that tab — the app's own default screen had a
 * silent alarm clock. Both the sync and the ringing surface now sit above the
 * tabs, so they run whatever is on screen.
 */
export const AlarmCenter: React.FC<AlarmCenterProps> = ({
  theme,
  firings,
  alarmVolume,
  alarmEnabled,
  onDisableAlarm,
  missed,
  onDismissMissed,
  hydrated,
  children,
}) => {
  const [ringing, setRinging] = useState<AlarmItem | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [doneChecked, setDoneChecked] = useState(false);
  const doneRecordedRef = useRef(false);
  const [missedDigestEnabled, setMissedDigestEnabled] = useState(
    () => loadNotificationSettings().missedDigestEnabled,
  );
  const [missedDigestMax, setMissedDigestMax] = useState(
    () => loadNotificationSettings().missedDigestMax,
  );
  useEffect(
    () =>
      subscribeNotificationSettings((s) => {
        setMissedDigestEnabled(s.missedDigestEnabled);
        setMissedDigestMax(s.missedDigestMax);
      }),
    [],
  );

  useEffect(() => {
    doneRecordedRef.current = false;
  }, [ringing?.id]);
  // Push the effective schedule down whenever it changes.
  //
  // Gated on hydration: before the store has been read, `firings` is the empty
  // default set, and syncing that first would burn the backend's one-time
  // catch-up chance on nothing — the restored alarms that arrived in the next
  // sync would then look newly created and be silently suppressed.
  useEffect(() => {
    if (!isTauri() || !hydrated) return;
    void invoke('sync_alarms', {
      alarms: firings.map((a) => alarmToScheduledAlarm(toAlarm(a))),
    }).catch((e) => console.warn('Failed to sync alarms to scheduler:', e));
  }, [firings, hydrated]);

  // Subscribe to data-changed signal to re-sync scheduler whenever alarms change
  useEffect(() => {
    if (!isTauri()) return;
    const unsubscribe = onDataChanged(async (table) => {
      if (table === 'alarms') {
        try {
          const latestAlarms = await listAlarms();
          await invoke('sync_alarms', {
            alarms: latestAlarms.map(alarmToScheduledAlarm),
          });
        } catch (e) {
          console.warn('Failed to re-sync alarms on data change:', e);
        }
      }
    });
    return unsubscribe;
  }, []);

  // Keep the backend's own ringer at the user's volume, so an alarm that rings
  // while the window is hidden is as loud as one that rings on screen.
  useEffect(() => {
    if (!isTauri()) return;
    const volume = StoreService.getPreference('alarmer_alarm_volume', 0.8);
    const enabled = StoreService.getPreference('alarmer_alarm_enabled', true);
    void invoke('set_alarm_audio_prefs', { volume: enabled ? volume : 0, enabled }).catch(() => {});
  }, [alarmVolume, alarmEnabled]);

  // Ring when the backend says it is time.
  useEffect(() => {
    if (!isTauri()) return;

    let unlisten: (() => void) | undefined;
    let cancelled = false;

    void listen<FiredPayload>('alarm://fired', (event) => {
      const payload = event.payload;
      void recordAlarmEvent(payload.id, payload.label, 'fired').catch(() => {});
      const matched = firings.find((a) => a.id === payload.id);
      const alarm: AlarmItem = matched
        ? {
            ...matched,
            voicePrompt: matched.voicePrompt || payload.voice_prompt || undefined,
            note: matched.note || payload.note || undefined,
          }
        : {
            id: payload.id,
            title: payload.label,
            label: payload.label,
            time: payload.time,
            days: [],
            repeat: 'days' as const,
            enabled: true,
            sound: 'gentle',
            voicePrompt: payload.voice_prompt ?? undefined,
            note: payload.note ?? undefined,
          };

      // Whoever can play owns the sound. The backend only starts its own ringer
      // when the window is hidden — and it reveals the window right after, at
      // which point this listener fires. Silencing the backend *before* starting
      // the webview ramp is what stops the alarm sounding twice: once through
      // the OS device and once through the webview, out of phase.
      void invoke('stop_alarm_sound')
        .catch(() => {})
        .then(() => {
          if (payload.consumed) onDisableAlarm?.(payload.id);

          setIsMuted(false);
          setDoneChecked(false);
          setRinging(alarm);
          // One resolution point for every ring path: an alarm that does not carry
          // its own choice rings with the app-wide default, not with 'gentle'.
          soundService.startAlarmRamp(resolveAlarmSound(alarm), alarm.id);
        });
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [firings, onDisableAlarm]);

  // An alarm that started ringing while the window was hidden is still ringing.
  // Without this, opening the window mid-ring shows a silent, calm app while the
  // backend keeps sounding the alarm.
  useEffect(() => {
    if (!isTauri()) return;
    void invoke<string | null>('ringing_alarm_id')
      .then((id) => {
        if (!id) return;
        const alarm = firings.find((a) => a.id === id);
        if (!alarm) return;

        // The window has just become visible, so the webview can play from here
        // on; letting the backend keep going would sound the alarm twice.
        void invoke('stop_alarm_sound').catch(() => {});
        setIsMuted(false);
        setDoneChecked(false);
        setRinging(alarm);
        soundService.startAlarmRamp(resolveAlarmSound(alarm), alarm.id);
      })
      .catch(() => {});
    // Deliberately keyed on mount only: this is a start-up reconciliation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stopRinging = useCallback(() => {
    soundService.stopAlarmRamp();
    setIsMuted(false);
    setDoneChecked(false);
    setRinging(null);
  }, []);

  const toggleMute = () => {
    if (!ringing) return;
    if (isMuted) {
      soundService.startAlarmRamp(resolveAlarmSound(ringing), ringing.id);
      setIsMuted(false);
    } else {
      soundService.stopAlarmRamp();
      if (isTauri()) {
        void invoke('stop_alarm_sound').catch(() => {});
      }
      setIsMuted(true);
    }
  };

  const dismiss = () => {
    soundService.playCountdownTick();
    if (isTauri() && ringing) {
      void invoke('dismiss_alarm', { id: ringing.id }).catch(() => {});
    }
    stopRinging();
  };
  const snooze = (minutes: number) => {
    soundService.playCountdownTick();
    if (ringing) {
      void recordAlarmEvent(ringing.id, ringing.label || ringing.title, 'snoozed').catch(() => {});
    }
    if (isTauri() && ringing) {
      void invoke('snooze_alarm', { id: ringing.id, minutes }).catch(() => {});
    }
    stopRinging();
  };

  const handleDoneChange = (checked: boolean) => {
    setDoneChecked(checked);
    if (!checked) return;
    if (!ringing || doneRecordedRef.current) return;
    doneRecordedRef.current = true;
    soundService.playCountdownTick();
    void recordAlarmEvent(ringing.id, ringing.label || ringing.title, 'done').catch(() => {});
    if (isTauri()) {
      void invoke('dismiss_alarm', { id: ringing.id }).catch(() => {});
    }
    stopRinging();
  };

  useEffect(() => {
    missed.forEach((m) => { void recordAlarmEvent(m.id, m.label, 'missed').catch(() => {}); });
  }, [missed]);
  const labelText = (ringing?.label || ringing?.title || '').trim();
  const voiceText = ringing?.voicePrompt?.trim() || '';
  const noteText = ringing?.note?.trim() || '';
  const norm = (s: string) => s.toLowerCase().replace(/[.,!?;:]+$/, '').trim();
  const showVoicePrompt = Boolean(
    voiceText &&
      norm(voiceText) !== norm(labelText) &&
      norm(voiceText) !== norm(noteText) &&
      (!noteText || !norm(noteText).includes(norm(voiceText))),
  );
  const showNote = Boolean(
    noteText &&
      norm(noteText) !== norm(labelText) &&
      (!showVoicePrompt || norm(noteText) !== norm(voiceText)),
  );

  return (
    <>
      {children}

      {/* An alarm that never rang is worse than one that did: the user believed
          something would remind them. The backend reports it, so it is said out
          loud rather than left in a list only the backend can see. */}
      {missedDigestEnabled && missed.length > 0 && !ringing && (
        <div
          className="fixed top-3 left-1/2 -translate-x-1/2 z-[65] max-w-[340px] w-[calc(100%-24px)] rounded-[var(--radius-card)] border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3.5 py-2.5 shadow-xl"
        >
          <div className="flex items-start gap-2">
            <BellOff size={13} className="mt-0.5 shrink-0" style={{ color: theme.subtext }} />
            <div className="flex flex-col min-w-0 flex-1">
              <span className="text-[11px] font-semibold" style={{ color: theme.text }}>
                Пропущено сегодня: {missed.length}
              </span>
              {missed.slice(0, missedDigestMax).map((alarm) => (
                <span key={alarm.id} className="text-[10px] truncate" style={{ color: theme.subtext }}>
                  {alarm.time} · {alarm.label} · {formatLate(alarm.late_by_minutes)}
                </span>
              ))}
              {missed.length > missedDigestMax && (
                <span className="text-[10px]" style={{ color: theme.subtext }}>
                  и ещё {missed.length - missedDigestMax}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={onDismissMissed}
              className="text-[10px] px-2 h-8 rounded-[var(--radius-control)] shrink-0 transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] cursor-pointer"
              style={{ color: theme.subtext }}
              title="Скрыть"
              aria-label="Скрыть список пропущенных"
            >
              Скрыть
            </button>
          </div>
        </div>
      )}


      {ringing && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Будильник: ${ringing.label || ringing.title || ringing.time}`}
          className="fixed inset-0 z-[60] flex flex-col items-center justify-center p-6 bg-[var(--bg)]/95 select-none"
          style={{
            color: theme.text || 'var(--text)',
          }}
        >
          <style>{`
            @keyframes alarmer-pulse { 0%,100% { opacity: 1; transform: scale(1); } 50% { opacity: .65; transform: scale(1.08); } }
            @media (prefers-reduced-motion: reduce) {
              .alarmer-pulse { animation: none !important; }
            }
            .alarmer-pulse { animation: alarmer-pulse 1.4s ease-in-out infinite; }
          `}</style>

          <div
            className="flex items-center justify-center w-16 h-16 rounded-full border mb-6 alarmer-pulse shadow-lg"
            style={{
              backgroundColor: 'var(--elevated)',
              borderColor: 'var(--border)',
            }}
          >
            <Bell size={30} style={{ color: theme.accent || 'var(--accent)' }} />
          </div>

          <span
            className="text-[64px] sm:text-[76px] font-mono font-bold leading-none tabular-nums tracking-tight"
            style={{ color: theme.text || 'var(--text)' }}
          >
            {ringing.time}
          </span>

          <span
            className="mt-3 text-lg sm:text-xl font-semibold text-center max-w-xl break-words px-4 leading-snug"
            style={{ color: theme.text || 'var(--text)' }}
          >
            {ringing.label || ringing.title}
          </span>

          {showVoicePrompt && (
            <span
              className="mt-2 text-xs sm:text-sm text-center max-w-xl leading-relaxed break-words px-4"
              style={{ color: theme.subtext || 'var(--text-muted)' }}
            >
              {ringing.voicePrompt}
            </span>
          )}

          {ringing && (() => {
            const media = getAlarmMedia(ringing.id);
            if (!media) return null;
            const resolved = resolveAlarmMediaSrc(media.src);
            if (!resolved) return null;
            return (
              <div
                data-testid="alarm-ringing-media"
                className="mt-4 max-w-md w-full rounded-[var(--radius-card)] overflow-hidden border border-[var(--border)] bg-[var(--surface)] shadow-lg"
              >
                {media.kind === 'video' ? (
                  <video
                    src={resolved}
                    autoPlay
                    loop
                    muted
                    playsInline
                    controls
                    className="w-full max-h-56 object-contain bg-[var(--bg)]"
                  />
                ) : (
                  <img
                    src={resolved}
                    alt={ringing.label || ringing.title || 'Alarm media'}
                    className="w-full max-h-56 object-contain bg-[var(--bg)]"
                  />
                )}
              </div>
            );
          })()}

          {showNote && (
            <div
              data-testid="alarm-ringing-instructions"
              className="mt-4 w-full max-w-xl rounded-2xl border px-4 py-3.5 text-left space-y-1.5"
              style={{
                backgroundColor: 'var(--elevated)',
                borderColor: 'var(--border)',
              }}
            >
              <div
                className="text-[10px] font-semibold uppercase tracking-wider"
                style={{ color: theme.accent || 'var(--accent)' }}
              >
                Инструкции
              </div>
              <div
                className="text-sm sm:text-base leading-relaxed whitespace-pre-line break-words select-text"
                style={{ color: theme.text || 'var(--text)' }}
              >
                {ringing.note}
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={toggleMute}
            aria-pressed={isMuted}
            aria-label={isMuted ? 'Включить звук' : 'Заглушить звук'}
            title={isMuted ? 'Включить звук' : 'Заглушить звук'}
            className="flex h-9 items-center gap-2 px-4 rounded-full text-xs font-semibold border mt-4 transition-all cursor-pointer active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            style={{
              backgroundColor: isMuted ? 'var(--elevated)' : 'transparent',
              borderColor: isMuted ? (theme.accent || 'var(--accent)') : 'var(--border)',
              color: isMuted ? (theme.accent || 'var(--accent)') : (theme.text || 'var(--text)'),
            }}
          >
            {isMuted ? (
              <VolumeX size={15} style={{ color: theme.accent || 'var(--accent)' }} />
            ) : (
              <Volume2 size={15} style={{ color: theme.text || 'var(--text)' }} />
            )}
            <span>{isMuted ? 'Звук выключен' : 'Заглушить'}</span>
          </button>

          <div className="flex items-center space-x-2.5 mt-8">
            {[5, 10, 15].map((mins) => (
              <button
                key={mins}
                type="button"
                onClick={() => snooze(mins)}
                className="h-9 px-4 rounded-[var(--radius-control)] text-xs font-semibold active:scale-95 transition-transform cursor-pointer border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                style={{
                  backgroundColor: 'var(--elevated)',
                  borderColor: 'var(--border)',
                  color: theme.text || 'var(--text)',
                }}
                title={`Отложить на ${mins} минут`}
              >
                +{mins} мин
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2.5 mt-3.5 w-full max-w-[280px]">
            <label
              className="flex-1 h-11 flex items-center justify-center gap-2 px-3 rounded-[var(--radius-control)] text-xs font-bold uppercase tracking-widest active:scale-[0.97] transition-transform cursor-pointer shadow-md border focus-within:ring-2 focus-within:ring-[var(--focus-ring)]"
              style={{
                backgroundColor: doneChecked ? (theme.accent || 'var(--accent)') : 'var(--elevated)',
                borderColor: doneChecked ? (theme.accent || 'var(--accent)') : 'var(--border)',
                color: doneChecked ? 'var(--accent-fg)' : (theme.text || 'var(--text)'),
              }}
            >
              <input
                type="checkbox"
                checked={doneChecked}
                onChange={(e) => handleDoneChange(e.target.checked)}
                className="w-4 h-4 rounded cursor-pointer accent-[var(--accent)]"
                aria-label="Сделал"
              />
              <span>Сделал</span>
            </label>
            <button
              type="button"
              onClick={dismiss}
              className="flex-1 h-11 rounded-[var(--radius-control)] text-xs font-bold uppercase tracking-widest active:scale-[0.97] transition-transform cursor-pointer border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              style={{
                backgroundColor: 'var(--elevated)',
                borderColor: 'var(--border)',
                color: theme.text || 'var(--text)',
              }}
            >
              Остановить
            </button>
          </div>
        </div>
      )}
    </>
  );
};
