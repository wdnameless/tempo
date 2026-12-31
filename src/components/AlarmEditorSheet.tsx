import React, { useState, useEffect } from 'react';
import {
  X,
  Plus,
  Play,
  Square,
  Folder,
  Trash2,
  Bell,
  RefreshCw,
  Image as ImageIcon,
  Sparkles,
  Loader2,
  Wand2,
} from 'lucide-react';
import type { ThemeColors } from '../types';
import { I18nService } from '../services/i18n';
import {
  type Alarm,
  type AlarmRepeat,
} from '../services/alarms';
import {
  listAlarmSoundProfiles,
  previewAlarmSound,
  stopAlarmSound,
  pickAlarmSoundFile,
  type AlarmSoundProfile,
  BUILTIN_ALARM_PROFILES,
} from '../services/alarmAudio';
import { soundService } from '../services/sound';
import { isTauri } from '../services/platform';
import { Field } from './ui';
import { WEEKDAY_LABELS } from './Alarms';
import { getDefaultAlarmSound, setAlarmSoundOverride } from '../services/alarmSound';
import {
  getAlarmMedia,
  setAlarmMedia,
  pickAlarmMediaFile,
  detectMediaKind,
  resolveAlarmMediaSrc,
  generateAlarmImage,
  generateAlarmNote,
  type AlarmMediaAttachment,
} from '../services/alarmMedia';

export interface AlarmEditorSheetProps {
  isOpen: boolean;
  alarm: Alarm | null;
  onClose: () => void;
  onSave: (alarm: Alarm) => Promise<void> | void;
  onDelete?: (id: string) => Promise<void> | void;
  theme?: ThemeColors;
}

export const AlarmEditorSheet: React.FC<AlarmEditorSheetProps> = ({
  isOpen,
  alarm,
  onClose,
  onSave,
  onDelete,
}) => {
  const t = I18nService.t();
  const ru = I18nService.getLang() === 'ru';

  const [profiles, setProfiles] = useState<AlarmSoundProfile[]>(BUILTIN_ALARM_PROFILES);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playingSound, setPlayingSound] = useState<string | null>(null);

  // Form states initialized from alarm or defaults
  const [label, setLabel] = useState(() => alarm?.label ?? 'Утренняя разминка');
  const [time, setTime] = useState(() => alarm?.time ?? '08:00');
  const [repeat, setRepeat] = useState<AlarmRepeat>(() => alarm?.repeat ?? 'days');
  const [days, setDays] = useState<number[]>(() =>
    alarm?.days && alarm.days.length > 0 ? alarm.days : [1, 2, 3, 4, 5],
  );
  const [date, setDate] = useState<string>(() => {
    if (alarm?.date) return alarm.date;
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  });
  const [intervalMinutes, setIntervalMinutes] = useState<number>(
    () => alarm?.intervalMinutes || 60,
  );
  const [windowStart, setWindowStart] = useState<string>(
    () => alarm?.windowStart || '08:00',
  );
  const [windowEnd, setWindowEnd] = useState<string>(
    () => alarm?.windowEnd || '20:00',
  );
  const [soundMode, setSoundMode] = useState<'default' | 'custom'>(() => {
    if (!alarm) return 'default';
    return alarm.sound === 'default' ? 'default' : 'custom';
  });
  const [sound, setSound] = useState<string>(() => (alarm?.sound && alarm.sound !== 'default') ? alarm.sound : 'gentle');
  const [note, setNote] = useState<string>(() => alarm?.note || '');
  const [media, setMedia] = useState<AlarmMediaAttachment | null>(() =>
    alarm?.id ? getAlarmMedia(alarm.id) : null,
  );
  const [mediaUrlDraft, setMediaUrlDraft] = useState<string>(() =>
    alarm?.id ? getAlarmMedia(alarm.id)?.src ?? '' : '',
  );
  const [generatingImage, setGeneratingImage] = useState(false);
  const [generatingNote, setGeneratingNote] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  // Load sound profiles on mount
  useEffect(() => {
    let mounted = true;
    void listAlarmSoundProfiles().then((list) => {
      if (mounted && list && list.length > 0) {
        setProfiles(list);
      }
    });
    return () => {
      mounted = false;
    };
  }, []);

  // Handle escape key
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  // Stop preview on unmount
  useEffect(() => {
    return () => {
      void stopAlarmSound();
      soundService.stopAlarmRamp?.();
    };
  }, []);

  const toggleDay = (dayIndex: number) => {
    setDays((prev) => {
      if (prev.includes(dayIndex)) {
        if (prev.length === 1) return prev;
        return prev.filter((d) => d !== dayIndex);
      }
      return [...prev, dayIndex].sort((a, b) => a - b);
    });
  };

  const handlePlayPreview = async (soundTarget: string, isCustom = false) => {
    if (isPlaying && playingSound === soundTarget) {
      await stopAlarmSound();
      soundService.stopAlarmRamp?.();
      setIsPlaying(false);
      setPlayingSound(null);
      return;
    }

    setIsPlaying(true);
    setPlayingSound(soundTarget);

    if (isTauri()) {
      await previewAlarmSound(
        isCustom ? { customPath: soundTarget } : { profile: soundTarget },
      );
    } else if (!isCustom) {
      soundService.startAlarmRamp(soundTarget);
    }
  };

  const handlePickCustomFile = async () => {
    const selectedPath = await pickAlarmSoundFile();
    if (selectedPath) {
      setSound(selectedPath);
    }
  };

  const handleClearCustomFile = () => {
    if (isPlaying && playingSound === sound) {
      void stopAlarmSound();
      soundService.stopAlarmRamp?.();
      setIsPlaying(false);
      setPlayingSound(null);
    }
    setSound('gentle');
  };

  const handlePickMedia = async () => {
    const picked = await pickAlarmMediaFile();
    if (picked) {
      setMedia(picked);
      setMediaUrlDraft(picked.src);
      setAiError(null);
    }
  };

  const handleApplyMediaUrl = (val: string) => {
    setMediaUrlDraft(val);
    const trimmed = val.trim();
    if (!trimmed) {
      setMedia(null);
    } else {
      setMedia({
        src: trimmed,
        kind: detectMediaKind(trimmed),
        name: trimmed.split(/[/\\]/).pop() || 'Media',
      });
    }
  };

  const handleGenerateImage = async () => {
    const promptSource = [label.trim(), note.trim()].filter(Boolean).join('. ');
    if (!promptSource || generatingImage) return;
    setAiError(null);
    setGeneratingImage(true);
    try {
      const generated = await generateAlarmImage(promptSource, label.trim() || undefined);
      setMedia(generated);
      setMediaUrlDraft(generated.src);
    } catch (err: unknown) {
      setAiError(err instanceof Error ? err.message : String(err));
    } finally {
      setGeneratingImage(false);
    }
  };

  const handleGenerateNote = async () => {
    if ((!label.trim() && !note.trim()) || generatingNote) return;
    setAiError(null);
    setGeneratingNote(true);
    try {
      const drafted = await generateAlarmNote(label, note);
      if (drafted) setNote(drafted);
    } catch (err: unknown) {
      setAiError(err instanceof Error ? err.message : String(err));
    } finally {
      setGeneratingNote(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const alarmData: Alarm = {
      id: alarm?.id || `alarm_${Date.now()}`,
      label: label.trim() || t.alarmsNew,
      time,
      repeat,
      days: repeat === 'days' ? days : [],
      date: repeat === 'date' ? date : null,
      intervalMinutes: repeat === 'interval' ? Number(intervalMinutes) || 60 : null,
      windowStart: repeat === 'interval' ? windowStart : null,
      windowEnd: repeat === 'interval' ? windowEnd : null,
      enabled: alarm ? alarm.enabled : true,
      sound: soundMode === 'default' ? 'default' : (sound || 'gentle'),
      voicePrompt: alarm?.voicePrompt || note.trim() || null,
      note: note.trim() || null,
      ...(alarm?.scheduleId ? { scheduleId: alarm.scheduleId } : {}),
    };

    await onSave(alarmData);
    if (alarmData.id) {
      setAlarmSoundOverride(alarmData.id, soundMode === 'default' ? null : (sound || 'gentle'));
      await setAlarmMedia(alarmData.id, media);
    }
    onClose();
  };

  if (!isOpen) return null;

  const isCustomSound = !profiles.some((p) => p.id === sound);
  const customFileName = isCustomSound ? sound.split(/[/\\]/).pop() || sound : null;
  const canGenerateImage = Boolean(label.trim() || note.trim());

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="alarm-editor-title"
      data-testid="alarm-editor-sheet"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-[2px] select-none"
    >
      {/* Backdrop */}
      <div className="fixed inset-0" onClick={onClose} aria-hidden="true" />

      <div className="relative z-10 w-full max-w-lg max-h-[90vh] overflow-y-auto space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 shadow-2xl text-[var(--text)]">
        {/* Header */}
        <div className="flex items-center justify-between pb-2.5 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2">
            <Bell size={15} className="text-[var(--accent)]" />
            <h3 id="alarm-editor-title" className="text-sm font-semibold text-[var(--text)]">
              {alarm ? t.alarmsSave : t.alarmsNew}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.alarmsCancel}
            className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-[var(--surface-hover)] text-[var(--text-muted)] hover:text-[var(--text)] transition-colors cursor-pointer"
          >
            <X size={15} />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Row 1: Time + Repeat */}
          <div className="flex flex-col sm:flex-row gap-3">
            <Field label={t.alarmsTime} className="shrink-0 sm:w-44 min-w-[140px]">
              <input
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                required
                aria-label={t.alarmsTime}
                className="w-full h-10 bg-[var(--bg)] text-base font-mono font-semibold px-3 rounded-[var(--radius-control)] border border-[var(--border)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] text-[var(--text)]"
              />
            </Field>

            <Field label={t.alarmsNext} className="flex-1">
              <select
                value={repeat}
                onChange={(e) => setRepeat(e.target.value as AlarmRepeat)}
                title="Как часто звонить"
                aria-label={t.alarmsNext}
                className="w-full h-10 bg-[var(--bg)] text-sm px-3 rounded-[var(--radius-control)] border border-[var(--border)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] text-[var(--text)] cursor-pointer [&>option]:bg-[var(--surface)] [&>option]:text-[var(--text)]"
              >
                <option value="once">{t.alarmsRepeatOnce}</option>
                <option value="daily">{t.alarmsRepeatDaily}</option>
                <option value="days">{t.alarmsRepeatDays}</option>
                <option value="date">{t.alarmsRepeatDate}</option>
                <option value="interval">{t.alarmsRepeatInterval}</option>
              </select>
            </Field>
          </div>

          {/* Row 2: Label */}
          <Field label={t.alarmsLabel} className="w-full">
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={t.alarmsLabelPlaceholder}
              aria-label={t.alarmsLabel}
              className="w-full h-9 bg-[var(--bg)] text-sm px-3 rounded-[var(--radius-control)] border border-[var(--border)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] text-[var(--text)] placeholder-[var(--text-faint)]"
            />
          </Field>

          {/* Conditional Repeat Controls */}
          {repeat === 'days' && (
            <Field label={t.alarmsRepeatDays}>
              <div className="flex items-center gap-1.5 w-full flex-wrap sm:flex-nowrap">
                {WEEKDAY_LABELS.map((wLabel, index) => {
                  const active = days.includes(index);
                  return (
                    <button
                      key={wLabel}
                      type="button"
                      onClick={() => toggleDay(index)}
                      className="flex-1 min-w-[34px] h-9 rounded-[var(--radius-control)] text-xs font-semibold transition-colors border cursor-pointer"
                      style={{
                        backgroundColor: active ? 'var(--accent)' : 'var(--bg)',
                        color: active ? 'var(--accent-fg)' : 'var(--text-secondary)',
                        borderColor: active ? 'var(--accent)' : 'var(--border)',
                      }}
                      title={`Звонить в ${wLabel}`}
                      aria-label={`Звонить в ${wLabel}`}
                      aria-pressed={active}
                    >
                      {wLabel}
                    </button>
                  );
                })}
              </div>
            </Field>
          )}

          {repeat === 'date' && (
            <Field label={t.alarmsDate}>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                required
                aria-label={t.alarmsDate}
                className="bg-[var(--bg)] text-sm px-3 py-2 rounded-xl border border-[var(--border)] focus:outline-none focus:border-[var(--border-strong)] text-[var(--text)]"
              />
            </Field>
          )}

          {repeat === 'interval' && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <Field label={`${t.alarmsIntervalEvery} (${t.alarmsIntervalMinutes})`}>
                <input
                  type="number"
                  min="5"
                  max="1440"
                  step="5"
                  value={intervalMinutes}
                  onChange={(e) => setIntervalMinutes(Number(e.target.value) || 60)}
                  aria-label="Каждые"
                  className="w-full bg-[var(--bg)] text-sm font-mono px-3 py-2 rounded-xl border border-[var(--border)] focus:outline-none focus:border-[var(--border-strong)] text-[var(--text)]"
                />
              </Field>
              <Field label={t.alarmsWindowFrom}>
                <input
                  type="time"
                  value={windowStart}
                  onChange={(e) => setWindowStart(e.target.value)}
                  aria-label="С"
                  className="w-full bg-[var(--bg)] text-sm font-mono px-3 py-2 rounded-xl border border-[var(--border)] focus:outline-none focus:border-[var(--border-strong)] text-[var(--text)]"
                />
              </Field>
              <Field label={t.alarmsWindowTo}>
                <input
                  type="time"
                  value={windowEnd}
                  onChange={(e) => setWindowEnd(e.target.value)}
                  aria-label="До"
                  className="w-full bg-[var(--bg)] text-sm font-mono px-3 py-2 rounded-xl border border-[var(--border)] focus:outline-none focus:border-[var(--border-strong)] text-[var(--text)]"
                />
              </Field>
            </div>
          )}

          {/* Note / Description + inline AI Note & Generate Image buttons */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <label htmlFor="alarm-note-input" className="text-xs font-medium text-[var(--text-muted)]">
                {t.alarmsNote}
              </label>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="editor-generate-note-btn"
                  disabled={!canGenerateImage || generatingNote}
                  onClick={() => void handleGenerateNote()}
                  title={ru ? 'Составить описание или план тренировки с помощью ИИ' : 'Draft description with AI'}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text)] hover:border-[var(--border-strong)] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {generatingNote ? <Loader2 size={11} className="animate-spin text-[var(--accent)]" /> : <Sparkles size={11} className="text-[var(--accent)]" />}
                  <span>{ru ? 'Написать с ИИ' : 'Write with AI'}</span>
                </button>
                <button
                  type="button"
                  data-testid="editor-generate-image-btn"
                  disabled={!canGenerateImage || generatingImage}
                  onClick={() => void handleGenerateImage()}
                  title={ru ? 'Сгенерировать картинку по названию и описанию будильника' : 'Generate image for this alarm'}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[11px] font-medium text-[var(--accent)] hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {generatingImage ? <Loader2 size={11} className="animate-spin" /> : <Wand2 size={11} />}
                  <span>{generatingImage ? (ru ? 'Генерирую…' : 'Generating…') : (ru ? 'Сгенерировать картинку' : 'Generate image')}</span>
                </button>
              </div>
            </div>
            <textarea
              id="alarm-note-input"
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={
                ru
                  ? 'Опишите задачу, план тренировки или вставьте ссылку на видео…'
                  : t.alarmsNotePlaceholder
              }
              aria-label={t.alarmsNote}
              className="w-full bg-[var(--bg)] text-xs px-3 py-2 rounded-[var(--radius-control)] border border-[var(--border)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] text-[var(--text)] placeholder-[var(--text-faint)] resize-y"
            />
            {aiError && (
              <div
                role="alert"
                data-testid="editor-ai-error"
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--danger-soft)] border border-[var(--danger-border)] text-[11px] text-[var(--danger-text)]"
              >
                <span className="truncate">{aiError}</span>
                <button type="button" onClick={() => setAiError(null)} className="cursor-pointer shrink-0">
                  <X size={12} />
                </button>
              </div>
            )}
          </div>

          {/* Media Attachment (Generated / File / URL) */}
          <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium text-[var(--text-muted)] flex items-center gap-1.5">
                <ImageIcon className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>{ru ? 'Картинка / видео при звонке' : 'Alarm media'}</span>
              </label>
              <button
                type="button"
                data-testid="editor-pick-media-btn"
                onClick={() => void handlePickMedia()}
                className="px-2.5 py-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text)] hover:border-[var(--border-strong)] cursor-pointer"
              >
                {ru ? 'Выбрать файл' : 'Choose file'}
              </button>
            </div>
            <input
              type="text"
              data-testid="editor-media-url-input"
              value={mediaUrlDraft}
              onChange={(e) => handleApplyMediaUrl(e.target.value)}
              placeholder={ru ? 'Путь к файлу или URL картинки / GIF / видео…' : 'File path or image / GIF / video URL…'}
              className="w-full h-9 bg-[var(--bg)] text-xs px-3 rounded-[var(--radius-control)] border border-[var(--border)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] text-[var(--text)] placeholder-[var(--text-faint)]"
            />
            {media && (
              <div
                data-testid="editor-media-preview"
                className="flex items-center gap-3 p-2 rounded-xl bg-[var(--bg)] border border-[var(--border)]"
              >
                {media.kind === 'video' ? (
                  <video
                    src={resolveAlarmMediaSrc(media.src)}
                    muted
                    playsInline
                    className="w-20 h-14 object-cover rounded-lg bg-black/40 shrink-0"
                  />
                ) : (
                  <img
                    src={resolveAlarmMediaSrc(media.src)}
                    alt={media.name || 'Alarm media'}
                    className="w-20 h-14 object-cover rounded-lg bg-black/40 shrink-0"
                  />
                )}
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-[var(--text)] truncate">{media.name || 'Вложение'}</div>
                  <div className="text-[10px] uppercase font-mono text-[var(--text-muted)]">{media.kind}</div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setMedia(null);
                    setMediaUrlDraft('');
                  }}
                  className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--danger-text)] cursor-pointer"
                  aria-label="Удалить медиа"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>

          {/* Sound selection (compact) */}
          <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]" data-testid="editor-sound-section">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-[var(--text-muted)]">
                {t.alarmsSound}
              </label>
              <div className="flex items-center gap-1 bg-[var(--bg)] p-0.5 rounded-lg border border-[var(--border)] text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setSoundMode('default');
                    setSound('default');
                  }}
                  data-testid="editor-sound-mode-default"
                  className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer text-[11px] font-medium ${
                    soundMode === 'default'
                      ? 'bg-[var(--surface-active)] text-[var(--text)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                  }`}
                >
                  Как по умолчанию
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSoundMode('custom');
                    if (sound === 'default') setSound('gentle');
                  }}
                  data-testid="editor-sound-mode-custom"
                  className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer text-[11px] font-medium ${
                    soundMode === 'custom'
                      ? 'bg-[var(--surface-active)] text-[var(--text)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                  }`}
                >
                  Свой звук
                </button>
              </div>
            </div>

            {soundMode === 'default' && (
              <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-xs text-[var(--text-secondary)]">
                <span>Общий звук ({getDefaultAlarmSound()})</span>
                <button
                  type="button"
                  aria-label={`${t.settingsAlarmPreview} ${getDefaultAlarmSound()}`}
                  onClick={() => void handlePlayPreview(getDefaultAlarmSound(), false)}
                  className="p-1 rounded-md hover:bg-[var(--surface-active)] text-[var(--accent)] shrink-0 cursor-pointer"
                >
                  {isPlaying && playingSound === getDefaultAlarmSound() ? (
                    <Square className="w-3.5 h-3.5 fill-current" />
                  ) : (
                    <Play className="w-3.5 h-3.5 fill-current" />
                  )}
                </button>
              </div>
            )}

            {soundMode === 'custom' && (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" data-testid="editor-sound-profiles-grid">
                  {profiles.map((p) => {
                    const isSelected = sound === p.id && !isCustomSound;
                    const isCurrentPlaying = isPlaying && playingSound === p.id;
                    return (
                      <div
                        key={p.id}
                        className={`flex items-center justify-between px-2.5 py-2 rounded-xl border text-xs transition-colors cursor-pointer ${
                          isSelected
                            ? 'border-[var(--accent)] bg-[var(--accent)]/15 text-[var(--text)] font-medium'
                            : 'border-[var(--border)] bg-[var(--bg)] text-[var(--text-secondary)] hover:text-[var(--text)] hover:border-[var(--border-strong)]'
                        }`}
                        onClick={() => {
                          setSoundMode('custom');
                          setSound(p.id);
                        }}
                        data-testid={`editor-profile-${p.id}`}
                      >
                        <span className="truncate">{p.label}</span>
                        <button
                          type="button"
                          aria-label={`${t.settingsAlarmPreview} ${p.label}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handlePlayPreview(p.id, false);
                          }}
                          className="p-1 rounded-md hover:bg-[var(--surface-active)] text-[var(--accent)] shrink-0 cursor-pointer"
                        >
                          {isCurrentPlaying ? (
                            <Square className="w-3 h-3 fill-current" />
                          ) : (
                            <Play className="w-3 h-3 fill-current" />
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>

                <div className="pt-1">
                  {isCustomSound ? (
                    <div className="flex items-center gap-2 p-2 rounded-xl bg-[var(--bg)] border border-[var(--border)]">
                      <Folder className="w-4 h-4 text-[var(--accent)] shrink-0" />
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium text-[var(--text)] truncate" title={sound}>
                          {customFileName}
                        </p>
                        <p className="text-[10px] text-[var(--text-muted)] truncate" title={sound}>
                          {sound}
                        </p>
                      </div>
                      <button
                        type="button"
                        aria-label={t.settingsAlarmPreviewCustom}
                        onClick={() => void handlePlayPreview(sound, true)}
                        className="p-1.5 rounded-lg border border-[var(--border)] hover:bg-[var(--surface-hover)] text-[var(--accent)] shrink-0 cursor-pointer"
                      >
                        {isPlaying && playingSound === sound ? (
                          <Square className="w-3.5 h-3.5 fill-current" />
                        ) : (
                          <Play className="w-3.5 h-3.5 fill-current" />
                        )}
                      </button>
                      <button
                        type="button"
                        aria-label={t.settingsAlarmClearCustom}
                        onClick={handleClearCustomFile}
                        className="p-1.5 rounded-lg border border-[var(--border)] hover:bg-[var(--surface-hover)] text-[var(--text-muted)] hover:text-[var(--danger-text)] shrink-0 cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={handlePickCustomFile}
                      data-testid="editor-pick-custom-sound"
                      className="px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text)] hover:border-[var(--border-strong)] transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Folder className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>{t.settingsAlarmChooseFile}</span>
                    </button>
                  )}
                </div>
              </>
            )}
          </div>

          {/* Form Actions */}
          <div className="flex items-center justify-between pt-3 border-t border-[var(--border-subtle)]">
            <div>
              {alarm && onDelete && !alarm.scheduleId && (
                <button
                  type="button"
                  onClick={() => {
                    void onDelete(alarm.id);
                    onClose();
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-[var(--danger-text)] hover:bg-[var(--danger-soft)] border border-[var(--danger-border)] transition-colors cursor-pointer"
                  title="Удалить будильник"
                  aria-label="Удалить будильник"
                >
                  <Trash2 size={13} />
                  <span>Удалить</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="h-9 px-3.5 rounded-[var(--radius-control)] text-xs font-medium border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text)] transition-colors cursor-pointer"
              >
                {t.alarmsCancel}
              </button>
              <button
                type="submit"
                title={alarm ? 'Save' : 'Добавить будильник'}
                className="inline-flex h-9 items-center gap-1.5 px-4 rounded-[var(--radius-control)] text-xs font-semibold transition-transform active:scale-95 cursor-pointer bg-[var(--accent)] text-[var(--accent-fg)]"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                {!alarm && <Plus size={14} />}
                <span>{alarm ? t.alarmsSave : t.alarmsNew}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
