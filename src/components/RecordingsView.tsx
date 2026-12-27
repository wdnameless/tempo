import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Mic,
  Monitor,
  Play,
  Pause,
  Square,
  X,
  Trash2,
  Edit2,
  Check,
  Volume2,
  AlertCircle,
  FileAudio,
  FileVideo,
  FileText,
  Sparkles,
  Loader2,
} from 'lucide-react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { I18nService } from '../services/i18n';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  IconButton,
  Input,
  ScreenHeader,
  Segmented,
  Select,
} from './ui';
import { AudioPlayer } from './AudioPlayer';
import {
  listDevices,
  listSources,
  startRecording,
  pauseRecording,
  stopRecording,
  cancelRecording,
  recordingLevel,
  previewSource,
  recorderErrorKey,
  recorderChannels,
  setRecorderChannels,
  type DeviceInfo,
  type SourceInfo,
  type StartOptions,
  type RecorderChannels,
  type RecordingResult,
} from '../services/recorder';
import {
  listRecordings,
  saveRecording,
  renameRecording,
  deleteRecording,
  recordingBytes,
  type RecordingItem,
} from '../services/recordings';
import { assetDelete } from '../services/assets';
import {
  transcribeRecording,
  transcribePending,
} from '../services/transcribe';
import { sttErrorKey } from '../services/stt';

/**
 * Format elapsed seconds to mm:ss or hh:mm:ss.
 */
function formatDuration(sec: number): string {
  const rounded = Math.max(0, Math.floor(sec));
  const h = Math.floor(rounded / 3600);
  const m = Math.floor((rounded % 3600) / 60);
  const s = rounded % 60;
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  }
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

/**
 * Format bytes into human-readable units (B, KB, MB, GB).
 */
function formatBytes(bytes?: number | null): string {
  if (bytes === undefined || bytes === null || isNaN(bytes)) {
    return '0 B';
  }
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

export function RecordingsView(): React.ReactElement {
  const t = I18nService.t();
  const isRu = I18nService.getLang() === 'ru';

  // Mode and tabs
  const [activeTab, setActiveTab] = useState<'audio' | 'screen'>('audio');

  // Audio configuration
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<string>('');
  const [channels, setChannels] = useState<RecorderChannels>(2);
  const [includeSystem, setIncludeSystem] = useState<boolean>(false);

  // Screen configuration
  const [sources, setSources] = useState<SourceInfo[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState<string>('');
  const [screenConfirmed, setScreenConfirmed] = useState<boolean>(false);
  /** The preview and the source it came from: a stale frame must never be
   *  shown next to a different source, and clearing it is a derivation. */
  const [preview, setPreview] = useState<{ sourceId: string; url: string | null } | null>(null);
  const previewDataUrl = preview?.sourceId === selectedSourceId ? preview.url : null;

  // Recording state
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [currentKind, setCurrentKind] = useState<'audio' | 'screen'>('audio');
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [audioLevel, setAudioLevel] = useState<{ peak: number; rms: number }>({ peak: 0, rms: 0 });
  /** The meter reads zero whenever nothing is being captured. */
  const level = isRecording ? audioLevel : { peak: 0, rms: 0 };
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [pendingSave, setPendingSave] = useState<{ result: RecordingResult; kind: 'audio' | 'screen' } | null>(null);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const recordingPath = useRef('');

  // Library state
  const [recordings, setRecordings] = useState<RecordingItem[]>([]);
  const [sizes, setSizes] = useState<Record<string, number>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState<string>('');
  const [playingId, setPlayingId] = useState<string | null>(null);
  // Transcription state
  const [transcribingId, setTranscribingId] = useState<string | null>(null);
  const [isTranscribingBatch, setIsTranscribingBatch] = useState<boolean>(false);
  const [batchResult, setBatchResult] = useState<{ succeeded: number; failed: number } | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});

  // Timers
  const timerRef = useRef<number | null>(null);
  const levelIntervalRef = useRef<number | null>(null);

  // Refresh hardware devices and sources
  const refreshHardware = useCallback(async () => {
    const devices = listDevices()
      .then((res) => {
        const inputs = res.inputs ?? [];
        setDevices(inputs);
        // Chosen inside the updater: reading the selection from a closure would
        // give this callback a new identity every time the user picks a device,
        // and the effect would then re-enumerate the hardware on each pick.
        setSelectedDevice((prev) => prev || (inputs.find((d) => d.is_default) ?? inputs[0])?.id || '');
      })
      .catch(() => {
        // No devices is a state this screen already renders.
      });

    const sources = listSources()
      .then((list) => {
        setSources(list ?? []);
        setSelectedSourceId((prev) => prev || (list.find((s) => s.is_primary) ?? list[0])?.id || '');
      })
      .catch(() => {
        // Same: an empty source list is rendered, not thrown.
      });

    return Promise.all([devices, sources]).then(() => undefined);
  }, []);
  // Load microphone channel configuration (mono / stereo)
  useEffect(() => {
    let isMounted = true;
    void recorderChannels()
      .then((ch) => {
        if (isMounted) setChannels(ch);
      })
      .catch(() => {});
    return () => {
      isMounted = false;
    };
  }, []);

  const handleChannelsChange = async (newChannels: RecorderChannels) => {
    setChannels(newChannels);
    try {
      await setRecorderChannels(newChannels);
    } catch (err) {
      console.error('Failed to update recorder channels:', err);
    }
  };


  // Load library recordings and fetch sizes
  const refreshLibrary = useCallback((): Promise<void> => {
    return listRecordings()
      .then((list) => {
        const items = list ?? [];
        setRecordings(items);

        // Sizes arrive per file and land as they resolve: a library with a
        // hundred recordings must not wait on a hundred stats to render.
        for (const item of items) {
          void recordingBytes(item)
            .then((b) => {
              setSizes((prev) => ({ ...prev, [item.id]: b }));
            })
            .catch(() => {
              // A file that vanished shows a dash rather than breaking the row.
            });
        }
      })
      .catch(() => {
        // An unreadable library leaves the screen as it is.
      });
  }, []);

  // Initial load and tempo:recording listener
  useEffect(() => {
    void refreshHardware();
    void refreshLibrary();

    const handleRecordingEvent = (e: Event) => {
      const custom = e as CustomEvent<{ action?: 'open' | 'changed' }>;
      if (custom.detail?.action === 'changed') {
        void refreshLibrary();
      }
    };

    window.addEventListener('tempo:recording', handleRecordingEvent);
    return () => {
      window.removeEventListener('tempo:recording', handleRecordingEvent);
    };
  }, [refreshHardware, refreshLibrary]);

  // Source preview for screen tab
  useEffect(() => {
    if (activeTab !== 'screen' || !selectedSourceId) return;

    const sourceId = selectedSourceId;
    let cancelled = false;
    let previewPath: string | null = null;
    void previewSource(sourceId)
      .then((url) => {
        if (!cancelled) {
          previewPath = url;
          setPreview({ sourceId, url });
        } else if (url && !url.startsWith('data:')) {
          void assetDelete(url).catch(() => {});
        }
      })
      .catch(() => {
        if (!cancelled) setPreview({ sourceId, url: null });
      });

    return () => {
      cancelled = true;
      if (previewPath && !previewPath.startsWith('data:')) {
        void assetDelete(previewPath).catch(() => {});
      }
    };
  }, [activeTab, selectedSourceId]);

  // Elapsed timer while recording & not paused
  useEffect(() => {
    if (isRecording && !isPaused) {
      timerRef.current = window.setInterval(() => {
        setElapsedSec((prev) => prev + 1);
      }, 1000);
    } else {
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
    }

    return () => {
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [isRecording, isPaused]);

  // Audio level polling (10 times a second) - STOPPED when not recording
  useEffect(() => {
    if (isRecording) {
      levelIntervalRef.current = window.setInterval(() => {
        void recordingLevel()
          .then((lvl) => {
            setAudioLevel(lvl);
          })
          .catch(() => {
            // Ignore polling errors
          });
      }, 100);
    } else if (levelIntervalRef.current !== null) {
      window.clearInterval(levelIntervalRef.current);
      levelIntervalRef.current = null;
    }

    return () => {
      if (levelIntervalRef.current !== null) {
        window.clearInterval(levelIntervalRef.current);
        levelIntervalRef.current = null;
      }
    };
  }, [isRecording]);

  // Handlers for recording controls
  const handleStart = async () => {
    setErrorMessage(null);

    if (activeTab === 'screen' && !screenConfirmed) {
      // A deliberate confirm, and a message that says how to give it: the
      // earlier wording described the preview and left the user stuck.
      setErrorMessage(t.recConfirmNeeded);
      return;
    }

    const options: StartOptions = {
      kind: activeTab,
      mic: selectedDevice || undefined,
      system: includeSystem,
      source_id: activeTab === 'screen' ? selectedSourceId : undefined,
    };

    try {
      const started = await startRecording(options);
      recordingPath.current = started.path;
      setIsRecording(true);
      setIsPaused(false);
      setCurrentKind(activeTab);
      setElapsedSec(0);
    } catch (err: unknown) {
      const errKey = recorderErrorKey(err, activeTab);
      setErrorMessage(t[errKey] || t.recPermissionHint);
    }
  };

  const handlePauseResume = async () => {
    try {
      const nextPaused = !isPaused;
      await pauseRecording(nextPaused);
      setIsPaused(nextPaused);
    } catch (err) {
      console.warn('Failed to toggle pause:', err);
    }
  };

  const saveStoppedRecording = async (result: RecordingResult, kind: 'audio' | 'screen') => {
    if (isSaving) return;
    setIsSaving(true);
    try {
      await saveRecording(result, kind);
      setPendingSave(null);
      setErrorMessage(null);
      await refreshLibrary();
    } catch (err) {
      console.error('Failed to save recording:', err);
      setPendingSave({ result, kind });
      setErrorMessage(
        isRu
          ? 'Запись не сохранена в библиотеку. Файл остался на диске — попробуйте сохранить ещё раз.'
          : 'Recording was not saved to the library. The file is still on disk — try saving it again.',
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleStop = async () => {
    let result: RecordingResult;
    try {
      result = await stopRecording();
    } catch (err) {
      console.error('Failed to stop recording:', err);
      setIsRecording(false);
      setIsPaused(false);
      setElapsedSec(0);
      setErrorMessage(isRu
        ? `Не удалось остановить запись. Проверьте файл, он может быть неполным: ${recordingPath.current}`
        : `Failed to stop recording. Check for a partial file at: ${recordingPath.current}`);
      return;
    }
    setIsRecording(false);
    setIsPaused(false);
    setElapsedSec(0);
    await saveStoppedRecording(result, currentKind);
  };

  const handleRetrySave = async () => {
    if (!pendingSave) return;
    await saveStoppedRecording(pendingSave.result, pendingSave.kind);
  };

  const handleCancel = async () => {
    try {
      await cancelRecording();
    } catch (err) {
      console.warn('Failed to cancel recording:', err);
    } finally {
      setIsRecording(false);
      setIsPaused(false);
      setElapsedSec(0);
    }
  };

  // Library item actions
  const handleStartRename = (item: RecordingItem) => {
    setEditingId(item.id);
    setEditTitle(item.title);
  };

  const handleSaveRename = async (id: string) => {
    if (!editTitle.trim()) {
      setEditingId(null);
      return;
    }
    try {
      await renameRecording(id, editTitle.trim());
      setEditingId(null);
      await refreshLibrary();
    } catch (err) {
      console.error('Failed to rename recording:', err);
    }
  };

  // Transcription actions
  const handleTranscribeSingle = async (rec: RecordingItem) => {
    if (transcribingId) return;
    setTranscribingId(rec.id);
    setRowErrors((prev) => {
      const next = { ...prev };
      delete next[rec.id];
      return next;
    });
    try {
      await transcribeRecording(rec.id);
      await refreshLibrary();
    } catch (err) {
      const errKey = sttErrorKey(err);
      // SAFETY: sttErrorKey returns translation keys defined in Translations
      const message = ((t as unknown as Record<string, string>)[errKey]) || t.recTranscriptFailed;
      setRowErrors((prev) => ({ ...prev, [rec.id]: message }));
    } finally {
      setTranscribingId(null);
    }
  };

  const handleTranscribePending = async () => {
    setIsTranscribingBatch(true);
    try {
      const res = await transcribePending(50);
      setBatchResult({ succeeded: res.succeeded, failed: res.failed });
      await refreshLibrary();
    } catch (err) {
      console.error('Batch transcription failed:', err);
    } finally {
      setIsTranscribingBatch(false);
    }
  };
  const handleDelete = async (id: string) => {
    const rec = recordings.find((r) => r.id === id);
    const name = rec?.title || rec?.id || 'recording';
    const msg = t.vaultConfirmDelete ? t.vaultConfirmDelete.replace('{name}', name) : `Delete "${name}"?`;
    if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(msg)) {
      return;
    }
    try {
      await deleteRecording(id);
      if (playingId === id) setPlayingId(null);
      await refreshLibrary();
    } catch (err) {
      console.error('Failed to delete recording:', err);
    }
  };

  const selectedSource = sources.find((s) => s.id === selectedSourceId);
  const monitorSources = sources.filter((s) => s.kind === 'monitor');
  const windowSources = sources.filter((s) => s.kind === 'window');

  return (
    <div data-testid="recordings-view-root" className="mx-auto flex w-full max-w-5xl flex-col gap-5 pb-10">
      <ScreenHeader title={t.navRecordings} />

      {/* Top Half: The Recorder */}
      <Card variant="surface" padding="lg" className="flex flex-col gap-5">
        {/* Tabs: Audio vs Screen */}
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] pb-3">
          <Button
            type="button"
            variant={activeTab === 'audio' ? 'primary' : 'ghost'}
            size="sm"
            disabled={isRecording}
            onClick={() => {
              setActiveTab('audio');
              setErrorMessage(null);
            }}
          >
            <Mic size={15} />
            {t.recTabAudio}
          </Button>
          <Button
            type="button"
            variant={activeTab === 'screen' ? 'primary' : 'ghost'}
            size="sm"
            disabled={isRecording}
            onClick={() => {
              setActiveTab('screen');
              setErrorMessage(null);
            }}
          >
            <Monitor size={15} />
            {t.recTabScreen}
          </Button>
        </div>
        {/* Tab Content: Audio Configuration */}
        {activeTab === 'audio' && (
          <div className="flex flex-col items-start justify-between gap-4 md:flex-row md:items-end">
            <div className="flex w-full flex-col gap-4 sm:flex-row sm:items-end md:w-auto">
              <div className="flex w-full flex-col gap-1.5 md:w-64">
                <label htmlFor="rec-device-select" className="text-body font-medium text-[var(--text-secondary)]">
                  {t.recDevice}
                </label>
                {devices.length === 0 ? (
                  <div className="flex h-9 items-center text-body text-[var(--text-muted)]">{t.recNoDevices}</div>
                ) : (
                  <Select
                    id="rec-device-select"
                    aria-label={t.recDevice}
                    disabled={isRecording}
                    value={selectedDevice}
                    onChange={(e) => setSelectedDevice(e.target.value)}
                  >
                    {devices.map((dev) => (
                      <option key={dev.id} value={dev.id}>
                        {dev.name} {dev.is_default ? `(${t.recDefaultDevice})` : ''}
                      </option>
                    ))}
                  </Select>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-body font-medium text-[var(--text-secondary)]">
                  {t.recChannels}
                </span>
                <Segmented<RecorderChannels>
                  value={channels}
                  disabled={isRecording}
                  ariaLabel={t.recChannels}
                  onChange={(val) => void handleChannelsChange(val)}
                  options={[
                    { value: 1, label: t.recChannelsMono },
                    { value: 2, label: t.recChannelsStereo },
                  ]}
                />
              </div>
            </div>

            <label
              htmlFor="rec-system-sound"
              className="flex cursor-pointer items-center gap-2 pb-1 text-body text-[var(--text)]"
            >
              <Checkbox
                id="rec-system-sound"
                disabled={isRecording}
                checked={includeSystem}
                onChange={(e) => setIncludeSystem(e.target.checked)}
              />
              <span>{t.recSystem}</span>
            </label>
          </div>
        )}

        {/* Tab Content: Screen Configuration */}
        {activeTab === 'screen' && (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col items-start justify-between gap-4 md:flex-row md:items-end">
              <div className="flex w-full flex-col gap-1.5 md:w-80">
                <label htmlFor="rec-source-select" className="text-body font-medium text-[var(--text-secondary)]">
                  {t.recSource}
                </label>
                {sources.length === 0 ? (
                  <div className="flex h-9 items-center text-body text-[var(--text-muted)]">{t.recNoSources}</div>
                ) : (
                  <Select
                    id="rec-source-select"
                    aria-label={t.recSource}
                    disabled={isRecording}
                    value={selectedSourceId}
                    onChange={(e) => {
                      setSelectedSourceId(e.target.value);
                      setScreenConfirmed(false);
                    }}
                  >
                    {monitorSources.length > 0 && (
                      <optgroup label={t.recMonitors}>
                        {monitorSources.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name} ({s.width} × {s.height})
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {windowSources.length > 0 && (
                      <optgroup label={t.recWindows}>
                        {windowSources.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name} ({s.width} × {s.height})
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </Select>
                )}
              </div>

              {selectedSource && (
                <div className="pb-2 font-mono text-meta text-[var(--text-muted)]">
                  {selectedSource.width} × {selectedSource.height} px
                </div>
              )}
            </div>

            {/* Deliberate screen confirmation gate (R45) */}
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
              <div className="flex items-center gap-3">
                {previewDataUrl ? (
                  <img
                    src={previewDataUrl}
                    alt={t.recordingsPreviewAlt}
                    className="w-36 h-20 object-cover rounded-lg border border-[var(--border)] shadow-xs"
                  />
                ) : (
                  <div className="w-36 h-20 flex items-center justify-center rounded-lg bg-[var(--surface)] border border-[var(--border)] text-[var(--text-muted)]">
                    <Monitor size={22} />
                  </div>
                )}
                <div className="flex flex-col">
                  <span className="text-sm font-medium text-[var(--text)]">
                    {selectedSource ? selectedSource.name : t.recSource}
                  </span>
                  <span className="text-xs text-[var(--text-muted)]">
                    {t.recPreviewHint}
                  </span>
                </div>
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-body font-medium text-[var(--text)]">
                <Checkbox
                  disabled={isRecording}
                  checked={screenConfirmed}
                  onChange={(e) => setScreenConfirmed(e.target.checked)}
                />
                <span>{t.recConfirmScreen}</span>
              </label>
            </div>
          </div>
        )}

        {/* Level Meter (Polled ~10x/sec while recording, stopped otherwise) */}
        <div className="flex flex-col gap-1 pt-1">
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span className="flex items-center gap-1">
              <Volume2 size={13} />
              {isRecording && !isPaused ? t.recRecording : (isRu ? 'Уровень звука' : 'Audio level')}
            </span>
            <span>{`${Math.round(level.peak * 100)}%`}</span>
          </div>
          <div className="w-full h-2 rounded-full bg-[var(--bg)] border border-[var(--border)] overflow-hidden flex">
            <div
              className="h-full bg-[var(--accent)] transition-all duration-75"
              style={{ width: `${Math.min(100, Math.max(0, level.peak * 100))}%` }}
            />
          </div>
        </div>

        {/* Error message / permissions (R45) */}
        {(errorMessage || pendingSave) && (
          <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3 text-body text-[var(--text)]">
            <AlertCircle size={16} className="shrink-0 text-[var(--danger-text)]" />
            <span className="min-w-0 flex-1">
              {errorMessage ??
                (isRu
                  ? 'Запись не сохранена в библиотеку. Файл остался на диске — попробуйте сохранить ещё раз.'
                  : 'Recording was not saved to the library. The file is still on disk — try saving it again.')}
            </span>
            {pendingSave && <span className="w-full break-all font-mono text-meta text-[var(--text-muted)] select-text">{pendingSave.result.path}</span>}
            {pendingSave && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={isSaving}
                onClick={handleRetrySave}
                className="ml-auto shrink-0"
              >
                {isRu ? 'Повторить сохранение' : 'Retry save'}
              </Button>
            )}
          </div>
        )}

        {/* Controls: Start, Pause/Resume, Stop, Cancel, Timer */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[var(--border)] pt-4">
          <div className="flex items-center gap-3">
            {isRecording && (
              <div className="flex h-9 items-center gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3 font-mono text-body font-semibold text-[var(--text)]">
                <span
                  aria-hidden="true"
                  className={`h-2.5 w-2.5 rounded-full ${
                    isPaused ? 'bg-[var(--text-muted)]' : 'bg-[var(--danger)] animate-pulse'
                  }`}
                />
                <span>{formatDuration(elapsedSec)}</span>
                {isPaused && (
                  <span className="ml-1 text-meta font-normal text-[var(--text-muted)]">
                    ({t.recPaused})
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isRecording ? (
              <Button
                type="button"
                variant="primary"
                size="md"
                onClick={handleStart}
                disabled={isSaving}
              >
                <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-[var(--accent-fg)]" />
                {t.recStart}
              </Button>
            ) : (
              <>
                <Button type="button" variant="secondary" size="md" onClick={handlePauseResume}>
                  {isPaused ? <Play size={16} /> : <Pause size={16} />}
                  {isPaused ? t.recResume : t.recPause}
                </Button>
                <Button type="button" variant="primary" size="md" onClick={handleStop}>
                  <Square size={15} />
                  {t.recStop}
                </Button>
                <Button type="button" variant="ghost" size="md" onClick={handleCancel}>
                  <X size={16} />
                  {t.recCancel}
                </Button>
              </>
            )}
          </div>
        </div>
      </Card>

      {/* Bottom Half: The Library */}
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-heading font-semibold tracking-tight text-[var(--text)]">
            {t.recLibrary}
          </h2>
          {recordings.length > 0 && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleTranscribePending}
              disabled={isTranscribingBatch || !!transcribingId}
            >
              {isTranscribingBatch ? (
                <>
                  <Loader2 size={13} className="animate-spin" />
                  {t.recTranscribe}
                </>
              ) : (
                <>
                  <Sparkles size={13} />
                  {t.recTranscribeAll}
                  {batchResult && (
                    <span className="text-meta text-[var(--text-muted)]">
                      ({batchResult.succeeded} ok / {batchResult.failed} failed)
                    </span>
                  )}
                </>
              )}
            </Button>
          )}
        </div>

        {recordings.length === 0 ? (
          <EmptyState
            className="w-full"
            icon={<FileAudio className="h-8 w-8 text-[var(--text-faint)]" />}
            title={t.recLibrary}
            description={t.recEmpty}
          />
        ) : (
          <div className="flex flex-col gap-3">
            {recordings.map((rec) => {
              const fileSrc = convertFileSrc(rec.file_path, 'tempo-media');
              const isAudio = rec.kind === 'audio';

              return (
                <Card
                  key={rec.id}
                  variant="surface"
                  padding="md"
                  className="flex flex-col gap-3"
                >
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <div className="shrink-0 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--elevated)] p-2 text-[var(--text-muted)]">
                        {isAudio ? <FileAudio size={18} /> : <FileVideo size={18} />}
                      </div>

                      {editingId === rec.id ? (
                        <div className="flex min-w-0 max-w-sm flex-1 items-center gap-1.5">
                          <Input
                            type="text"
                            aria-label={t.recRename}
                            value={editTitle}
                            onChange={(e) => setEditTitle(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void handleSaveRename(rec.id);
                              if (e.key === 'Escape') setEditingId(null);
                            }}
                            className="h-8 min-w-0 px-2 text-body"
                            autoFocus
                          />
                          <IconButton
                            icon={<Check size={16} />}
                            label={t.recRename}
                            onClick={() => void handleSaveRename(rec.id)}
                          />
                        </div>
                      ) : (
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-copy font-medium text-[var(--text)]">
                            {rec.title}
                          </span>
                          {rec.transcript_status === 'pending' && (
                            <Badge tone="warning">{t.recTranscriptPending}</Badge>
                          )}
                          {rec.transcript_status === 'done' && (
                            <Badge tone="success">{t.recTranscriptDone}</Badge>
                          )}
                          {rec.transcript_status === 'failed' && (
                            <Badge tone="danger">{t.recTranscriptFailed}</Badge>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-meta text-[var(--text-muted)]">
                      <span>{rec.kind === 'audio' ? t.recKindAudio : t.recKindScreen}</span>
                      <span aria-hidden="true">•</span>
                      <span>
                        {t.recDuration}: {formatDuration(rec.duration_sec)}
                      </span>
                      <span aria-hidden="true">•</span>
                      <span>
                        {t.recSize}: {formatBytes(sizes[rec.id])}
                      </span>

                      <div className="flex items-center gap-0.5 pl-1.5 border-l border-[var(--border)]">
                        <IconButton
                          icon={
                            transcribingId === rec.id ? (
                              <Loader2 size={14} className="animate-spin text-[var(--accent)]" />
                            ) : (
                              <Sparkles size={14} />
                            )
                          }
                          label={t.recTranscribe}
                          onClick={() => void handleTranscribeSingle(rec)}
                          disabled={transcribingId === rec.id || isTranscribingBatch}
                        />
                        <IconButton
                          icon={<Edit2 size={14} />}
                          label={t.recRename}
                          onClick={() => handleStartRename(rec)}
                        />
                        <IconButton
                          icon={<Trash2 size={14} />}
                          label={t.recDelete}
                          onClick={() => void handleDelete(rec.id)}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Inline Playback */}
                  <div className="border-t border-[var(--border)] pt-2">
                    {isAudio ? (
                      <AudioPlayer
                        src={fileSrc}
                        title={rec.title}
                        onPlay={() => setPlayingId(rec.id)}
                        onPause={() => {
                          if (playingId === rec.id) setPlayingId(null);
                        }}
                      />
                    ) : (
                      <video
                        controls
                        src={fileSrc}
                        className="max-h-80 w-full rounded-[var(--radius-control)] bg-[var(--bg)]"
                        onPlay={() => setPlayingId(rec.id)}
                        onPause={() => {
                          if (playingId === rec.id) setPlayingId(null);
                        }}
                      />
                    )}
                  </div>

                  {rowErrors[rec.id] && (
                    <div className="rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] p-2 text-meta text-[var(--danger-text)]">
                      {rowErrors[rec.id]}
                    </div>
                  )}

                  {rec.transcript ? (
                    <div className="flex flex-col gap-1.5 border-t border-[var(--border)] pt-2">
                      <div className="flex items-center gap-1.5 text-meta font-semibold text-[var(--text-muted)]">
                        <FileText size={13} />
                        <span>{t.recTranscript}</span>
                      </div>
                      <p className="select-text whitespace-pre-wrap rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-3 text-body leading-relaxed text-[var(--text)]">
                        {rec.transcript}
                      </p>
                    </div>
                  ) : null}
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
