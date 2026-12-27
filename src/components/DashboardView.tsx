import React, { useEffect } from 'react';
import { Bell, NotebookPen, ChevronRight } from 'lucide-react';
import { I18nService } from '../services/i18n';
import { onDataChanged } from '../services/appEvents';
import { listAlarms } from '../services/alarms';
import { ThemeColors, DynamicUIConfig, AlarmItem, AISettings, NoteItem } from '../types';
import { WinterCanvas } from './WinterCanvas';
import { WinterBottomPlayer } from './WinterBottomPlayer';

export interface DashboardViewProps {
  theme?: ThemeColors;
  /** Dial and layout config, passed through to the timer and the alarm list. */
  dynamicUi: DynamicUIConfig;
  alarms: AlarmItem[];
  aiSettings: AISettings;
  onUpdateAlarms: (alarms: AlarmItem[]) => void;
  onOpenAISettings: () => void;
  timerMinutes?: number;
  notes: NoteItem[];
}

function getNextAlarmInfo(alarms: AlarmItem[]): { label: string; time: string } | null {
  const enabledAlarms = alarms.filter((a) => a.enabled);
  if (enabledAlarms.length === 0) return null;

  const now = new Date();
  const currentMinutes = now.getHours() * 60 + now.getMinutes();

  let bestAlarm: AlarmItem | null = null;
  let minDiff = Infinity;

  for (const alarm of enabledAlarms) {
    const [h, m] = alarm.time.split(':').map(Number);
    if (isNaN(h) || isNaN(m)) continue;
    const alarmMinutes = h * 60 + m;
    let diff = alarmMinutes - currentMinutes;
    if (diff <= 0) {
      diff += 24 * 60; // fires tomorrow
    }
    if (diff < minDiff) {
      minDiff = diff;
      bestAlarm = alarm;
    }
  }

  if (!bestAlarm) {
    bestAlarm = enabledAlarms[0];
  }

  return {
    label: bestAlarm.label || bestAlarm.title || 'Будильник',
    time: bestAlarm.time,
  };
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  alarms,
  onUpdateAlarms,
  notes,
}) => {
  const t = I18nService.t();
  const isRu = I18nService.getLang() === 'ru';
  const nextAlarm = getNextAlarmInfo(alarms);
  const nextAlarmAria = nextAlarm
    ? (isRu
        ? `Следующий будильник: ${nextAlarm.time} ${nextAlarm.label}`
        : `Next alarm: ${nextAlarm.time} ${nextAlarm.label}`)
    : (isRu ? 'Перейти к будильникам' : 'Go to alarms');

  useEffect(() => {
    const unsub = onDataChanged(async (table) => {
      if (table === 'alarms') {
        const latest = await listAlarms();
        onUpdateAlarms(
          latest.map((a) => ({
            id: a.id,
            title: a.label,
            label: a.label,
            time: a.time,
            // SAFETY: SQLite repeat string maps directly to AlarmItem repeat union values
            repeat: a.repeat as unknown as AlarmItem['repeat'],
            days: a.days,
            enabled: a.enabled,
            sound: a.sound,
            voicePrompt: a.voicePrompt || undefined,
            note: a.note || undefined,
          })),
        );
      }
    });
    return unsub;
  }, [onUpdateAlarms]);

  const handleNavigateAlarms = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('tempo:navigate', { detail: 'alarms' }));
    }
  };

  const handleNavigateNotes = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('tempo:navigate', { detail: 'notes' }));
    }
  };

  const handleOpenNote = (noteId: string) => {
    if (typeof window !== 'undefined') {
      const detail = { noteId };
      Object.defineProperty(detail, 'toLowerCase', { value: () => 'notes', enumerable: false });
      Object.defineProperty(detail, 'screen', { value: 'notes', enumerable: false });
      window.dispatchEvent(new CustomEvent('tempo:navigate', { detail }));
    }
  };

  return (
    <div className="relative w-full h-full overflow-hidden bg-[var(--bg)] select-none text-[var(--text)]">
      {/* Fullscreen Ambient Canvas */}
      <WinterCanvas className="absolute inset-0" />

      {/* Next Alarm pill (top-left) */}
      <button
        type="button"
        onClick={handleNavigateAlarms}
        data-testid="ambient-next-alarm"
        aria-label={nextAlarmAria}
        className="absolute top-4 left-4 z-20 flex h-9 items-center gap-2 px-3 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface-glass)] hover:bg-[var(--surface-elevated)] hover:border-[var(--border-strong)] backdrop-blur-xl text-xs text-[var(--text-muted)] hover:text-[var(--text)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] shadow-sm cursor-pointer"
      >
        <Bell className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
        {nextAlarm ? (
          <>
            <span className="font-mono font-semibold text-[var(--text)]">{nextAlarm.time}</span>
            <span className="text-[var(--text-muted)] truncate max-w-[130px]">{nextAlarm.label}</span>
            <ChevronRight className="w-3.5 h-3.5 text-[var(--text-faint)] shrink-0 ml-0.5" />
          </>
        ) : (
          <>
            <span className="text-[var(--text-muted)]">
              {isRu ? 'Нет активных будильников' : 'No active alarms'}
            </span>
            <ChevronRight className="w-3.5 h-3.5 text-[var(--text-faint)] shrink-0 ml-0.5" />
          </>
        )}
      </button>

      {/* Floating Notes Panel (top-right) */}
      <div className="absolute top-4 right-4 z-20 flex flex-col gap-3 w-72 max-h-[calc(100vh-120px)] overflow-y-auto">
        {/* Notes Panel */}
        <div
          data-testid="ambient-notes-panel"
          className="rounded-2xl border border-[var(--border)] bg-[var(--surface-glass)] backdrop-blur-xl p-3 flex flex-col gap-2 shadow-xl transition-colors hover:border-[var(--border-strong)]"
        >
          <div className="flex items-center justify-between text-xs font-medium text-[var(--text-muted)]">
            <span className="flex items-center gap-1.5 font-semibold text-[var(--text)]">
              <NotebookPen className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>{isRu ? 'Заметки' : 'Notes'}</span>
            </span>
            <button
              type="button"
              data-testid="ambient-notes-all"
              onClick={handleNavigateNotes}
              className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] transition-colors flex h-8 items-center gap-0.5 px-2 -mr-2 rounded-[var(--radius-control)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] cursor-pointer"
            >
              <span>{isRu ? 'Все' : 'All'}</span>
              <ChevronRight className="w-3 h-3 text-[var(--text-faint)]" />
            </button>
          </div>

          <ul className="flex flex-col gap-1">
            {notes.slice(0, 4).map((note) => (
              <li key={note.id}>
                <button
                  type="button"
                  data-testid={`ambient-note-${note.id}`}
                  onClick={() => handleOpenNote(note.id)}
                  className="w-full min-h-9 flex items-center justify-between text-left text-xs py-1.5 px-2 rounded-[var(--radius-control)] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  <span className="truncate">
                    {note.title || note.body.split('\n')[0] || t.notesNew}
                  </span>
                  {note.pinned && (
                    <span className="text-[10px] text-[var(--accent-amber)] ml-1 shrink-0">★</span>
                  )}
                </button>
              </li>
            ))}
            {notes.length === 0 && (
              <li className="text-[11px] text-[var(--text-faint)] py-1">{t.notesEmpty}</li>
            )}
          </ul>
        </div>
      </div>

      {/* Floating Bottom Player Dock */}
      <WinterBottomPlayer />
    </div>
  );
};
