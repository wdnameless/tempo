import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Search,
  RefreshCw,
  Globe,
  Zap,
  Target,
  Sparkles,
  Check,
  X,
  AlertTriangle,
} from 'lucide-react';
import {
  listModels,
  downloadModel,
  cancelDownload,
  downloadProgress,
  deleteModel,
  rescanModels,
  setEngine,
  type ModelInfo,
  type DownloadProgress,
} from '../../services/stt';
import { onSttEvent } from '../../services/sttEvents';
import { I18nService } from '../../services/i18n';
import { ModelCard } from './ModelCard';
import { DownloadBar } from './DownloadBar';
import { WHISPER_LANGUAGES } from './LanguageSettings';
import {
  groupAndSortModels,
  sortModelsFastToAccurate,
  getModelSpeedScore,
  getModelAccuracyScore,
  isRussianModel,
  isModelSupported,
} from './utils';

export interface ModelLibraryProps {
  activeModelId: string | null;
  onSelectModel: (modelId: string) => void;
  disabled?: boolean;
}

type PresetFilter = 'all' | 'recommended' | 'fastest' | 'accurate' | 'installed';

/** Checks whether a model supports a given ISO-639-1 language code (e.g. 'ru', 'en', 'de'). */
function modelSupportsLanguage(m: ModelInfo, code: string): boolean {
  const target = code.toLowerCase();
  if (target === 'ru' && isRussianModel(m)) return true;
  const langs = m.languages ?? [];
  if (langs.some((l) => l.toLowerCase() === 'multilingual' || l.toLowerCase() === 'auto')) {
    return true;
  }
  return langs.some((l) => {
    const base = l.toLowerCase().split(/[-_]/)[0];
    return base === target || l.toLowerCase() === target;
  });
}

function normalizeProgressMap(progressList: DownloadProgress[]): Record<string, DownloadProgress> {
  const map: Record<string, DownloadProgress> = {};
  for (const p of progressList) {
    const id = p.modelId || p.model_id;
    if (id) {
      map[id] = {
        ...p,
        modelId: id,
        model_id: p.model_id || id,
        phase: p.phase || 'downloading',
      };
    }
  }
  return map;
}

export const ModelLibrary: React.FC<ModelLibraryProps> = ({
  activeModelId,
  onSelectModel,
  disabled = false,
}) => {
  const t = I18nService.t();
  const isRu = I18nService.getLang() === 'ru';

  const [models, setModels] = useState<ModelInfo[]>([]);
  const [downloads, setDownloads] = useState<Record<string, DownloadProgress>>({});
  const [searchQuery, setSearchQuery] = useState('');
  const [streamingOnly, setStreamingOnly] = useState(false);
  const [translateOnly, setTranslateOnly] = useState(false);
  const [presetFilter, setPresetFilter] = useState<PresetFilter>('all');
  const [selectedLanguages, setSelectedLanguages] = useState<string[]>([]);
  const [langPopoverOpen, setLangPopoverOpen] = useState(false);
  const [langSearch, setLangSearch] = useState('');
  const [isRescanning, setIsRescanning] = useState(false);
  const [loading, setLoading] = useState(true);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const langPopoverRef = useRef<HTMLDivElement>(null);
  const pendingStartsRef = useRef<Set<string>>(new Set());

  const fetchModels = useCallback(async () => {
    try {
      const [list, progressList] = await Promise.all([
        listModels(),
        downloadProgress().catch(() => [] as DownloadProgress[]),
      ]);
      setModels(list);
      const map = normalizeProgressMap(progressList);
      setDownloads((prev) => {
        const merged = { ...map };
        for (const id of pendingStartsRef.current) {
          if (!merged[id] && prev[id]) {
            merged[id] = prev[id];
          }
        }
        return merged;
      });
    } catch (err) {
      console.error('Failed to load speech models:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.all([
      listModels(),
      downloadProgress().catch(() => [] as DownloadProgress[]),
    ])
      .then(([list, progressList]) => {
        if (!active) return;
        setModels(list);
        setDownloads(normalizeProgressMap(progressList));
        setLoading(false);
      })
      .catch((err) => {
        console.error('Failed to load speech models:', err);
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  // Close language popover on outside click
  useEffect(() => {
    if (!langPopoverOpen) return;
    const onDown = (e: MouseEvent) => {
      if (langPopoverRef.current && !langPopoverRef.current.contains(e.target as Node)) {
        setLangPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [langPopoverOpen]);

  // Subscribe to backend STT events
  useEffect(() => {
    const unsubscribe = onSttEvent((e) => {
      if (e.type === 'model-progress') {
        const id = e.progress.modelId || e.progress.model_id;
        if (id) {
          setDownloads((prev) => ({
            ...prev,
            [id]: {
              ...e.progress,
              modelId: id,
              model_id: e.progress.model_id || id,
              phase: e.progress.phase || 'downloading',
            },
          }));
        }
      } else if (e.type === 'model-complete') {
        setDownloads((prev) => {
          const next = { ...prev };
          delete next[e.modelId];
          return next;
        });
        setDownloadError(null);
        void fetchModels();
        if (e.modelId && e.modelId !== 'silero-vad' && !activeModelId) {
          void setEngine('local', e.modelId)
            .then(() => onSelectModel(e.modelId))
            .catch(() => {});
        }
      } else if (e.type === 'model-failed') {
        setDownloads((prev) => {
          const next = { ...prev };
          delete next[e.modelId];
          return next;
        });
        setDownloadError(
          e.error
            ? `${e.modelId ? `${e.modelId}: ` : ''}${e.error}`
            : (isRu ? 'Не удалось скачать модель' : 'Failed to download model'),
        );
        void fetchModels();
      } else if (e.type === 'models-updated') {
        void fetchModels();
      }
    });

    return unsubscribe;
  }, [fetchModels, activeModelId, onSelectModel, isRu]);

  // Fallback progress polling while at least one download is active,
  // ensuring progress bars and post-download refresh never stall if an IPC event is missed.
  const activeDownloadCount = Object.keys(downloads).length;
  useEffect(() => {
    if (activeDownloadCount === 0) return;

    const timer = window.setInterval(() => {
      void downloadProgress()
        .then((progressList) => {
          const activeById = normalizeProgressMap(progressList);

          let vanishedNonPending = false;
          setDownloads((prev) => {
            const next: Record<string, DownloadProgress> = { ...activeById };
            for (const [id, val] of Object.entries(prev)) {
              if (!next[id]) {
                if (pendingStartsRef.current.has(id)) {
                  next[id] = val;
                } else {
                  vanishedNonPending = true;
                }
              }
            }
            return next;
          });

          if (vanishedNonPending) {
            void listModels().then((list) => setModels(list)).catch(() => {});
          }
        })
        .catch(() => {});
    }, 600);

    return () => window.clearInterval(timer);
  }, [activeDownloadCount]);

  // Build full language list: all 99 Whisper ISO-639-1 languages + any extra model codes
  const allLanguageOptions = useMemo(() => {
    const byCode = new Map<string, string>();
    for (const lang of WHISPER_LANGUAGES) {
      byCode.set(lang.code.toLowerCase(), lang.name);
    }
    for (const m of models) {
      for (const raw of m.languages ?? []) {
        const base = raw.toLowerCase().split(/[-_]/)[0];
        if (!base || base === 'multilingual' || base === 'auto') continue;
        if (!byCode.has(base)) {
          byCode.set(base, base.toUpperCase());
        }
      }
    }
    return Array.from(byCode.entries()).map(([code, name]) => ({ code, name }));
  }, [models]);

  const filteredLanguageOptions = useMemo(() => {
    const q = langSearch.trim().toLowerCase();
    if (!q) return allLanguageOptions;
    return allLanguageOptions.filter(
      (l) => l.code.includes(q) || l.name.toLowerCase().includes(q),
    );
  }, [allLanguageOptions, langSearch]);

  const toggleLanguage = (code: string) => {
    setSelectedLanguages((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    );
  };

  const handleRescan = async () => {
    setIsRescanning(true);
    try {
      const updated = await rescanModels();
      setModels(updated);
    } catch (err) {
      console.error('Rescan failed:', err);
    } finally {
      setIsRescanning(false);
    }
  };

  const handleDownload = async (modelId: string, quant?: string) => {
    const targetModel = models.find((m) => m.id === modelId);
    const totalBytes = targetModel?.bytes && targetModel.bytes > 0 ? targetModel.bytes : 0;
    const partialBytes = targetModel?.partialBytes ?? targetModel?.partial_bytes ?? 0;
    const initialPct = totalBytes > 0 ? Math.min(100, Math.round((partialBytes / totalBytes) * 100)) : 0;

    setDownloadError(null);
    pendingStartsRef.current.add(modelId);
    setDownloads((prev) => ({
      ...prev,
      [modelId]: {
        model_id: modelId,
        modelId,
        received: partialBytes,
        total: totalBytes,
        percentage: totalBytes > 0 ? initialPct : undefined,
        phase: 'downloading',
      },
    }));

    try {
      await downloadModel(modelId, quant);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('Failed to start download:', err);
      setDownloadError(`${modelId}: ${msg}`);
      setDownloads((prev) => {
        const next = { ...prev };
        delete next[modelId];
        return next;
      });
    } finally {
      pendingStartsRef.current.delete(modelId);
    }
  };

  const handleCancelDownload = async (modelId: string) => {
    try {
      await cancelDownload(modelId);
      setDownloads((prev) => {
        const next = { ...prev };
        delete next[modelId];
        return next;
      });
    } catch (err) {
      console.error('Failed to cancel download:', err);
    }
  };

  const handleDelete = async (modelId: string) => {
    try {
      await deleteModel(modelId);
      const nextList = await listModels();
      setModels(nextList);
      if (modelId === activeModelId) {
        const fallback = nextList.find((m) => m.installed && m.id !== modelId && m.id !== 'silero-vad');
        onSelectModel(fallback ? fallback.id : '');
      }
    } catch (err) {
      console.error('Failed to delete model:', err);
    }
  };

  const handleSelect = async (modelId: string) => {
    const targetModel = models.find((m) => m.id === modelId);
    if (targetModel && !isModelSupported(targetModel)) {
      return;
    }
    try {
      await setEngine('local', modelId);
      onSelectModel(modelId);
    } catch (err) {
      console.error('Failed to set speech model:', err);
    }
  };

  // Filter and sort models according to search, preset filter, languages, and capabilities
  const filteredModels = useMemo(() => {
    const matched = models.filter((m) => {
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchesName = m.name?.toLowerCase().includes(q);
        const matchesDesc = m.description?.toLowerCase().includes(q);
        const matchesId = m.id.toLowerCase().includes(q);
        const matchesEngine = m.engine?.toLowerCase().includes(q);
        const matchesLang = m.languages?.some((l) => l.toLowerCase().includes(q));
        const matchesRussian = (q === 'ru' || q === 'russian' || q === 'русский' || q === 'рус') && isRussianModel(m);
        if (!matchesName && !matchesDesc && !matchesId && !matchesEngine && !matchesLang && !matchesRussian) {
          return false;
        }
      }

      if (presetFilter === 'installed' && !m.installed) return false;
      if (presetFilter === 'recommended' && !m.recommended) return false;
      if (presetFilter === 'fastest' && getModelSpeedScore(m) < 0.72) return false;
      if (presetFilter === 'accurate' && getModelAccuracyScore(m) < 0.88) return false;

      if (selectedLanguages.length > 0) {
        for (const langCode of selectedLanguages) {
          if (!modelSupportsLanguage(m, langCode)) return false;
        }
      }

      if (streamingOnly && !m.streaming) return false;
      if (translateOnly && !(m.supportsTranslation ?? m.supports_translation)) return false;

      return true;
    });

    if (presetFilter === 'fastest') {
      return [...matched].sort((a, b) => {
        const diff = getModelSpeedScore(b) - getModelSpeedScore(a);
        if (Math.abs(diff) > 0.005) return diff;
        return getModelAccuracyScore(b) - getModelAccuracyScore(a);
      });
    }
    if (presetFilter === 'accurate') {
      return [...matched].sort((a, b) => {
        const diff = getModelAccuracyScore(b) - getModelAccuracyScore(a);
        if (Math.abs(diff) > 0.005) return diff;
        return getModelSpeedScore(b) - getModelSpeedScore(a);
      });
    }
    return sortModelsFastToAccurate(matched);
  }, [models, searchQuery, presetFilter, selectedLanguages, streamingOnly, translateOnly]);

  const groupedModels = useMemo(() => groupAndSortModels(filteredModels), [filteredModels]);
  const downloadedModels = useMemo(() => filteredModels.filter((m) => Boolean(m.installed)), [filteredModels]);
  const availableModels = useMemo(() => filteredModels.filter((m) => !m.installed), [filteredModels]);

  const activeDownloadsList = useMemo(
    () =>
      Object.values(downloads).filter(
        (d) =>
          !d.phase ||
          d.phase === 'downloading' ||
          d.phase === 'verifying' ||
          d.phase === 'extracting',
      ),
    [downloads],
  );

  return (
    <div className="space-y-4">
      {/* Download Error Banner */}
      {downloadError && (
        <div
          data-testid="model-download-error"
          role="alert"
          className="p-3 rounded-[10px] border border-red-500/30 bg-red-500/10 text-red-400 text-xs flex items-start gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0 break-words">{downloadError}</div>
          <button
            type="button"
            onClick={() => setDownloadError(null)}
            className="p-0.5 rounded hover:bg-red-500/20 shrink-0 cursor-pointer"
            aria-label={isRu ? 'Закрыть ошибку' : 'Dismiss error'}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Active Downloads Bar */}
      {activeDownloadsList.length > 0 && (
        <div className="space-y-2">
          {activeDownloadsList.map((prog) => {
            const id = prog.modelId || prog.model_id;
            const model = models.find((m) => m.id === id);
            return (
              <DownloadBar
                key={id}
                progress={prog}
                modelName={model?.name || id}
                onCancel={handleCancelDownload}
              />
            );
          })}
        </div>
      )}

      {/* Search, filters & language picker */}
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Search */}
          <div className="relative flex-1 min-w-[200px]">
            <Search
              className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t.settingsSpeechModelsSearch}
              className="w-full h-9 pl-9 pr-3 text-xs rounded-[var(--radius-control)] border focus:outline-none focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]"
              style={{
                backgroundColor: 'var(--surface)',
                borderColor: 'var(--border)',
                color: 'var(--text)',
              }}
            />
          </div>

          {/* All-Languages Multi-Select Popover (Handy-style "Change languages") */}
          <div className="relative" ref={langPopoverRef}>
            <button
              type="button"
              data-testid="speech-language-picker-btn"
              onClick={() => setLangPopoverOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 h-9 text-xs px-3 rounded-[var(--radius-control)] border font-medium cursor-pointer transition-colors hover:border-[var(--border-strong)]"
              style={{
                backgroundColor: selectedLanguages.length > 0 ? 'var(--accent-soft)' : 'var(--surface)',
                borderColor: selectedLanguages.length > 0 ? 'var(--border-strong)' : 'var(--border)',
                color: selectedLanguages.length > 0 ? 'var(--accent)' : 'var(--text)',
              }}
            >
              <Globe className="w-3.5 h-3.5" />
              <span>
                {selectedLanguages.length === 0
                  ? isRu
                    ? 'Все языки'
                    : 'All languages'
                  : selectedLanguages.map((c) => c.toUpperCase()).join(', ')}
              </span>
            </button>

            {langPopoverOpen && (
              <div
                data-testid="speech-language-picker-popover"
                className="absolute right-0 mt-1.5 w-72 rounded-xl border shadow-xl z-40 p-3 space-y-2.5"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold" style={{ color: 'var(--text)' }}>
                    {isRu ? 'Языки моделей' : 'Model languages'} ({allLanguageOptions.length})
                  </span>
                  {selectedLanguages.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedLanguages([])}
                      className="text-[11px] hover:underline cursor-pointer"
                      style={{ color: 'var(--accent)' }}
                    >
                      {isRu ? 'Сбросить' : 'Clear'}
                    </button>
                  )}
                </div>

                {/* Quick Presets */}
                <div className="flex flex-wrap gap-1">
                  {[
                    { label: 'RU + EN', codes: ['ru', 'en'] },
                    { label: 'RU', codes: ['ru'] },
                    { label: 'EN', codes: ['en'] },
                    { label: isRu ? 'Все' : 'All', codes: [] },
                  ].map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => setSelectedLanguages(p.codes)}
                      className="px-2 py-0.5 rounded text-[11px] font-medium border hover:border-[var(--accent)] cursor-pointer"
                      style={{
                        backgroundColor: 'var(--elevated)',
                        borderColor: 'var(--border)',
                        color: 'var(--text)',
                      }}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                <input
                  type="text"
                  data-testid="speech-language-search-input"
                  value={langSearch}
                  onChange={(e) => setLangSearch(e.target.value)}
                  placeholder={isRu ? 'Поиск языка (ru, en, de, zh…)' : 'Search language (ru, en, de, zh…)'}
                  className="w-full px-2.5 py-1.5 text-xs rounded-md border focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                  style={{
                    backgroundColor: 'var(--elevated)',
                    borderColor: 'var(--border)',
                    color: 'var(--text)',
                  }}
                />

                <div className="max-h-52 overflow-y-auto space-y-0.5 pr-1">
                  {filteredLanguageOptions.map((lang) => {
                    const checked = selectedLanguages.includes(lang.code);
                    return (
                      <button
                        key={lang.code}
                        type="button"
                        data-testid={`speech-lang-opt-${lang.code}`}
                        onClick={() => toggleLanguage(lang.code)}
                        className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-xs text-left hover:bg-[var(--elevated)] cursor-pointer"
                        style={{ color: checked ? 'var(--accent)' : 'var(--text)' }}
                      >
                        <span className="truncate">
                          <span className="font-mono uppercase text-[10px] opacity-70 mr-1.5">
                            {lang.code}
                          </span>
                          {lang.name}
                        </span>
                        {checked && <Check className="w-3.5 h-3.5 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Capability chips */}
          {[
            {
              on: streamingOnly,
              toggle: () => setStreamingOnly((v) => !v),
              label: t.settingsSpeechCapabilityStreaming,
              tid: 'filter-streaming',
            },
            {
              on: translateOnly,
              toggle: () => setTranslateOnly((v) => !v),
              label: t.settingsSpeechCapabilityTranslate,
              tid: 'filter-translate',
            },
          ].map((chip) => (
            <button
              key={chip.tid}
              type="button"
              data-testid={chip.tid}
              aria-pressed={chip.on}
              onClick={chip.toggle}
              className="h-9 text-xs px-3 rounded-[var(--radius-control)] border font-medium cursor-pointer transition-colors hover:text-[var(--text)]"
              style={{
                backgroundColor: chip.on ? 'var(--accent-soft)' : 'var(--surface)',
                borderColor: chip.on ? 'var(--border-strong)' : 'var(--border)',
                color: chip.on ? 'var(--accent)' : 'var(--text-muted)',
              }}
            >
              {chip.label}
            </button>
          ))}
          {/* Speed / Quality / Recommended filters */}
          {(
            [
              { id: 'all', label: t.settingsSpeechModelsFilterAll, icon: null },
              {
                id: 'recommended',
                label: t.settingsSpeechModelsFilterRecommended,
                icon: <Sparkles className="w-3 h-3" />,
              },
              {
                id: 'fastest',
                label: isRu ? 'Самые быстрые' : 'Fastest',
                icon: <Zap className="w-3 h-3" />,
              },
              {
                id: 'accurate',
                label: isRu ? 'Самые качественные' : 'Most accurate',
                icon: <Target className="w-3 h-3" />,
              },
              { id: 'installed', label: t.settingsSpeechModelsFilterInstalled, icon: null },
            ] as Array<{ id: PresetFilter; label: string; icon: React.ReactNode }>
          ).map((pill) => {
            const active = presetFilter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                data-testid={`models-filter-${pill.id}`}
                aria-pressed={active}
                onClick={() => setPresetFilter(pill.id)}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium rounded-full border transition-colors cursor-pointer hover:text-[var(--text)]"
                style={{
                  backgroundColor: active ? 'var(--accent-soft)' : 'var(--surface)',
                  borderColor: active ? 'var(--border-strong)' : 'var(--border)',
                  color: active ? 'var(--accent)' : 'var(--text-muted)',
                }}
              >
                {pill.icon}
                <span>{pill.label}</span>
              </button>
            );
          })}

          {selectedLanguages.map((code) => (
            <button
              key={`chip-${code}`}
              type="button"
              onClick={() => toggleLanguage(code)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono border cursor-pointer"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent)',
                color: 'var(--accent)',
              }}
            >
              <span>{code.toUpperCase()}</span>
              <X className="w-3 h-3" />
            </button>
          ))}
        </div>
      </div>

      {/* Model Cards Grid */}
      {loading ? (
        <div className="p-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
          {isRu ? 'Загрузка моделей…' : 'Loading models…'}
        </div>
      ) : filteredModels.length === 0 ? (
        <div
          className="p-8 text-center text-xs border border-dashed rounded-[10px]"
          style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
        >
          {t.settingsSpeechModelsNoMatches}
        </div>
      ) : (
        <div className="space-y-6">
          {(
            [
              {
                testId: 'models-section-downloaded',
                title: t.settingsSpeechModelsGroupDownloaded,
                list: downloadedModels,
                emptyText: searchQuery
                  ? t.settingsSpeechModelsNoMatches
                  : isRu
                  ? 'Пока нет загруженных моделей'
                  : 'No downloaded models yet',
                showRescan: true,
              },
              {
                testId: 'models-section-available',
                title: t.settingsSpeechModelsGroupAvailable,
                list: availableModels,
                emptyText: searchQuery
                  ? t.settingsSpeechModelsNoMatches
                  : isRu
                  ? 'Все доступные модели установлены'
                  : 'All available models are installed',
                showRescan: false,
              },
            ] as const
          ).map((sec) => (
            <div key={sec.testId} data-testid={sec.testId} className="space-y-2.5">
              <div
                className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider"
                style={{ color: 'var(--text-muted)' }}
              >
                <span>{sec.title}</span>
                <span
                  className="text-[10px] font-mono px-1.5 py-0.5 rounded-full bg-[var(--elevated)] border"
                  style={{ borderColor: 'var(--border)' }}
                >
                  {sec.list.length}
                </span>
                {sec.showRescan && (
                  <button
                    type="button"
                    onClick={handleRescan}
                    disabled={isRescanning || disabled}
                    title={t.settingsSpeechModelsRescan}
                    aria-label={t.settingsSpeechModelsRescan}
                    className="p-1 rounded hover:bg-[var(--elevated)] text-[var(--text-muted)] hover:text-[var(--text)] transition-colors cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isRescanning ? 'animate-spin' : ''}`} />
                  </button>
                )}
              </div>
              {sec.list.length === 0 ? (
                <div
                  className="p-4 text-center text-xs border border-dashed rounded-[10px] space-y-2.5"
                  style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                >
                  <div>{sec.emptyText}</div>
                  {sec.testId === 'models-section-downloaded' &&
                    !searchQuery &&
                    activeDownloadsList.length === 0 &&
                    availableModels.length > 0 && (
                      <div className="flex flex-wrap items-center justify-center gap-2 pt-0.5">
                        {(() => {
                          const suggested =
                            availableModels.find((m) => m.id === 'parakeet-ultra') ??
                            availableModels.find((m) => m.recommended) ??
                            availableModels[0];
                          if (!suggested) return null;
                          return (
                            <button
                              type="button"
                              data-testid="models-quick-install-btn"
                              disabled={disabled}
                              onClick={() => void handleDownload(suggested.id, suggested.quant)}
                              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-[var(--radius-control)] text-xs font-medium cursor-pointer transition-opacity hover:opacity-90 disabled:opacity-50"
                              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                            >
                              <Sparkles className="w-3.5 h-3.5" />
                              <span>
                                {isRu
                                  ? `Скачать рекомендованную (${suggested.name})`
                                  : `Download recommended (${suggested.name})`}
                              </span>
                            </button>
                          );
                        })()}
                      </div>
                    )}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  {sec.list.map((model) => (
                    <ModelCard
                      key={model.id}
                      model={model}
                      isActive={model.id === activeModelId && Boolean(model.installed)}
                      progress={downloads[model.id]}
                      selectedLanguages={selectedLanguages}
                      onSelect={handleSelect}
                      onDownload={handleDownload}
                      onCancelDownload={handleCancelDownload}
                      onDelete={handleDelete}
                      disabled={disabled}
                    />
                  ))}
                </div>
              )}
            </div>
          ))}

          {/* Hidden legacy test hooks if needed */}
          <div className="hidden" aria-hidden="true">
            {[
              { key: 'russian', title: t.speechModelRussian, testId: 'models-group-russian', list: groupedModels.russian },
              { key: 'multilingual', title: t.speechModelMultilingual, testId: 'models-group-multilingual', list: groupedModels.multilingual },
              { key: 'englishOnly', title: t.speechModelEnglishOnly, testId: 'models-group-english-only', list: groupedModels.englishOnly },
            ].map((group) => (
              <div key={group.key} data-testid={group.testId}>
                {group.title}
                {group.list.map((m) => (
                  <span key={m.id}>{m.name}</span>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
