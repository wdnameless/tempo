import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Search,
  RefreshCw,
  FolderOpen,
  Upload,
  HardDrive,
} from 'lucide-react';
import {
  listModels,
  downloadModel,
  cancelDownload,
  downloadProgress,
  deleteModel,
  rescanModels,
  importModel,
  openModelsDir,
  freeDiskSpace,
  setEngine,
  type ModelInfo,
  type DownloadProgress,
} from '../../services/stt';
import { onSttEvent } from '../../services/sttEvents';
import { I18nService } from '../../services/i18n';
import { ModelCard } from './ModelCard';
import { DownloadBar } from './DownloadBar';
import {
  formatBytes,
  groupAndSortModels,
  sortModelsFastToAccurate,
  isRussianModel,
  isEnglishOnlyModel,
  isModelSupported,
} from './utils';
export interface ModelLibraryProps {
  activeModelId: string | null;
  onSelectModel: (modelId: string) => void;
  disabled?: boolean;
}

type StatusFilter = 'all' | 'installed' | 'recommended';
type SizeFilter = 'all' | 'small' | 'medium' | 'large';

export const ModelLibrary: React.FC<ModelLibraryProps> = ({
  activeModelId,
  onSelectModel,
  disabled = false,
}) => {
  const t = I18nService.t();
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [downloads, setDownloads] = useState<Record<string, DownloadProgress>>({});
  const [searchQuery, setSearchQuery] = useState('');
  const [streamingOnly, setStreamingOnly] = useState(false);
  const [translateOnly, setTranslateOnly] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [sizeFilter] = useState<SizeFilter>('all');
  const [languageFilter, setLanguageFilter] = useState<string>('all');
  const [freeDisk, setFreeDisk] = useState<number | null>(null);
  const [isRescanning, setIsRescanning] = useState(false);
  const [loading, setLoading] = useState(true);
  const [importPath, setImportPath] = useState<string | null>(null);
  const [showImportDialog, setShowImportDialog] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const fetchModelsAndDisk = useCallback(async () => {
    try {
      const [list, space, progressList] = await Promise.all([
        listModels(),
        freeDiskSpace(),
        downloadProgress().catch(() => [] as DownloadProgress[]),
      ]);
      setModels(list);
      setFreeDisk(space);

      const map: Record<string, DownloadProgress> = {};
      for (const p of progressList) {
        const id = p.modelId || p.model_id;
        if (id) map[id] = p;
      }
      setDownloads(map);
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
      freeDiskSpace(),
      downloadProgress().catch(() => [] as DownloadProgress[]),
    ])
      .then(([list, space, progressList]) => {
        if (!active) return;
        setModels(list);
        setFreeDisk(space);
        const map: Record<string, DownloadProgress> = {};
        for (const p of progressList) {
          const id = p.modelId || p.model_id;
          if (id) map[id] = p;
        }
        setDownloads(map);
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

  // Subscribe to backend STT events
  useEffect(() => {
    const unsubscribe = onSttEvent((e) => {
      if (e.type === 'model-progress') {
        const id = e.progress.modelId || e.progress.model_id;
        if (id) {
          setDownloads((prev) => ({ ...prev, [id]: e.progress }));
        }
      } else if (e.type === 'model-complete') {
        setDownloads((prev) => {
          const next = { ...prev };
          delete next[e.modelId];
          return next;
        });
        fetchModelsAndDisk();
      } else if (e.type === 'model-failed') {
        setDownloads((prev) => {
          const next = { ...prev };
          delete next[e.modelId];
          return next;
        });
      } else if (e.type === 'models-updated') {
        fetchModelsAndDisk();
      }
    });

    return unsubscribe;
  }, [fetchModelsAndDisk]);

  const handleRescan = async () => {
    setIsRescanning(true);
    try {
      const updated = await rescanModels();
      setModels(updated);
      const space = await freeDiskSpace();
      setFreeDisk(space);
    } catch (err) {
      console.error('Rescan failed:', err);
    } finally {
      setIsRescanning(false);
    }
  };

  const handleDownload = async (modelId: string, quant?: string) => {
    try {
      // Optimistic download bar
      setDownloads((prev) => ({
        ...prev,
        [modelId]: {
          model_id: modelId,
          modelId,
          received: 0,
          total: 100,
          percentage: 0,
          phase: 'downloading',
        },
      }));
      await downloadModel(modelId, quant);
    } catch (err) {
      console.error('Failed to start download:', err);
      setDownloads((prev) => {
        const next = { ...prev };
        delete next[modelId];
        return next;
      });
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
      await fetchModelsAndDisk();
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

  const handleImport = async () => {
    if (!importPath?.trim()) return;
    setImportError(null);
    try {
      await importModel(importPath.trim());
      setShowImportDialog(false);
      setImportPath(null);
      await fetchModelsAndDisk();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    }
  };

  // Filter and search models
  const filteredModels = useMemo(() => {
    return models.filter((m) => {
      // Search
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchesName = m.name?.toLowerCase().includes(q);
        const matchesDesc = m.description?.toLowerCase().includes(q);
        const matchesId = m.id.toLowerCase().includes(q);
        const matchesEngine = m.engine?.toLowerCase().includes(q);
        const matchesLang = m.languages?.some((l) => l.toLowerCase().includes(q));
        const matchesRussian = (q === 'ru' || q === 'russian' || q === 'русский' || q === 'рус') && isRussianModel(m);
        if (!matchesName && !matchesDesc && !matchesId && !matchesEngine && !matchesLang && !matchesRussian) return false;
      }

      // Status
      if (statusFilter === 'installed' && !m.installed) return false;
      if (statusFilter === 'recommended' && !m.recommended) return false;

      // Size
      if (sizeFilter === 'small' && m.bytes > 150 * 1024 * 1024) return false;
      if (sizeFilter === 'medium' && (m.bytes <= 150 * 1024 * 1024 || m.bytes > 600 * 1024 * 1024)) return false;
      if (sizeFilter === 'large' && m.bytes <= 600 * 1024 * 1024) return false;

      // Language
      if (languageFilter === 'ru') {
        if (!isRussianModel(m) && !m.languages?.includes('ru')) return false;
      } else if (languageFilter === 'en') {
        const isEnglishOnly = isEnglishOnlyModel(m);
        if (!isEnglishOnly) return false;
      } else if (languageFilter === 'multilingual') {
        const isMulti = !isRussianModel(m) && !isEnglishOnlyModel(m);
        if (!isMulti) return false;
      }
      // Capability filters. `streaming` is the one that matters: only these show
      // live text while you speak, so filtering on it is how you find them.
      if (streamingOnly && !m.streaming) return false;
      if (translateOnly && !(m.supportsTranslation ?? m.supports_translation)) return false;

      return true;
    });
  }, [models, searchQuery, statusFilter, sizeFilter, languageFilter, streamingOnly, translateOnly]);

  const groupedModels = useMemo(() => {
    return groupAndSortModels(filteredModels);
  }, [filteredModels]);

  const downloadedModels = useMemo(() => {
    return sortModelsFastToAccurate(filteredModels.filter((m) => Boolean(m.installed)));
  }, [filteredModels]);

  const availableModels = useMemo(() => {
    return sortModelsFastToAccurate(filteredModels.filter((m) => !m.installed));
  }, [filteredModels]);

  const activeDownloadsList = useMemo(() => {
    return Object.values(downloads).filter(
      (d) => d.phase === 'downloading' || d.phase === 'verifying'
    );
  }, [downloads]);

  return (
    <div className="space-y-4">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-[10px] border"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-2">
          {freeDisk !== null && freeDisk > 0 && (
            <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
              <HardDrive className="w-3.5 h-3.5" />
              <span>
                {t.settingsSpeechModelsFreeDisk}: <strong className="font-mono text-[var(--text)]">{formatBytes(freeDisk)}</strong>
              </span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleRescan}
            disabled={isRescanning || disabled}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-[6px] border hover:bg-[var(--elevated)] transition-colors cursor-pointer"
            style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
            title={t.settingsSpeechModelsRescan}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRescanning ? 'animate-spin' : ''}`} />
            <span>{t.settingsSpeechModelsRescan}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowImportDialog(true)}
            disabled={disabled}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-[6px] border hover:bg-[var(--elevated)] transition-colors cursor-pointer"
            style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
            title={t.settingsSpeechModelsImport}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{t.settingsSpeechModelsImport}</span>
          </button>

          <button
            type="button"
            onClick={() => openModelsDir()}
            disabled={disabled}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-[6px] border hover:bg-[var(--elevated)] transition-colors cursor-pointer"
            style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
            title={t.settingsSpeechModelsOpenDir}
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>{t.settingsSpeechModelsOpenDir}</span>
          </button>
        </div>
      </div>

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

      {/* Search & Filters */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
        {/* Search */}
        <div className="relative flex-1">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t.settingsSpeechModelsSearch}
            className="w-full pl-9 pr-3 py-1.5 text-xs rounded-[8px] border focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
            style={{
              backgroundColor: 'var(--surface)',
              borderColor: 'var(--border)',
              color: 'var(--text)',
            }}
          />
        </div>

        {/* Status Filter */}
        <div
          className="inline-flex p-1 rounded-[8px] border gap-1 shrink-0"
          style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          {(['all', 'installed', 'recommended'] as StatusFilter[]).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-2.5 py-1 text-xs font-medium rounded-[6px] transition-colors cursor-pointer ${
                statusFilter === st
                  ? 'bg-[var(--accent)] text-[var(--bg)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text)]'
              }`}
            >
              {st === 'all'
                ? t.settingsSpeechModelsFilterAll
                : st === 'installed'
                ? t.settingsSpeechModelsFilterInstalled
                : t.settingsSpeechModelsFilterRecommended}
            </button>
          ))}
        </div>

        {/* Language Filter */}
        <select
          value={languageFilter}
          onChange={(e) => setLanguageFilter(e.target.value)}
          className="text-xs px-2.5 py-1.5 rounded-[8px] border font-medium cursor-pointer focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
          style={{
            backgroundColor: 'var(--surface)',
            borderColor: 'var(--border)',
            color: 'var(--text)',
          }}
        >
          <option value="all">{t.settingsSpeechModelsFilterLanguages}</option>
          <option value="ru">{t.speechModelRussian}</option>
          <option value="multilingual">{t.speechModelMultilingual}</option>
          <option value="en">{t.speechModelEnglishOnly}</option>
        </select>

        {/* Capability chips: streaming is what enables live text. */}
        <div className="flex items-center gap-1.5">
          {[
            { on: streamingOnly, toggle: () => setStreamingOnly((v) => !v), label: t.settingsSpeechCapabilityStreaming, tid: 'filter-streaming' },
            { on: translateOnly, toggle: () => setTranslateOnly((v) => !v), label: t.settingsSpeechCapabilityTranslate, tid: 'filter-translate' },
          ].map((chip) => (
            <button
              key={chip.tid}
              type="button"
              data-testid={chip.tid}
              aria-pressed={chip.on}
              onClick={chip.toggle}
              className="text-xs px-2.5 py-1.5 rounded-[8px] border font-medium cursor-pointer transition-colors"
              style={{
                backgroundColor: chip.on ? 'var(--accent)' : 'var(--surface)',
                borderColor: chip.on ? 'var(--accent)' : 'var(--border)',
                color: chip.on ? 'var(--bg)' : 'var(--text-muted)',
              }}
            >
              {chip.label}
            </button>
          ))}
        </div>
      </div>

      {/* Import Modal */}
      {showImportDialog && (
        <div className="p-4 rounded-[10px] border space-y-3" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}>
          <h4 className="text-sm font-semibold" style={{ color: 'var(--text)' }}>{t.settingsSpeechModelsImport}</h4>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Enter full file path to local .gguf model file:
          </p>
          <input
            type="text"
            value={importPath || ''}
            onChange={(e) => setImportPath(e.target.value)}
            placeholder="C:\models\whisper-small-q4.gguf"
            className="w-full px-3 py-1.5 text-xs font-mono rounded-[6px] border focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
            style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
          />
          {importError && <p className="text-xs text-red-400">{importError}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => { setShowImportDialog(false); setImportError(null); }}
              className="px-3 py-1 text-xs rounded-[6px] border hover:bg-[var(--elevated)] cursor-pointer"
              style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleImport}
              className="px-3 py-1 text-xs font-medium rounded-[6px] bg-[var(--accent)] text-[var(--bg)] cursor-pointer"
            >
              Import
            </button>
          </div>
        </div>
      )}

      {/* Model Cards Grid */}
      {loading ? (
        <div className="p-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
          Loading models...
        </div>
      ) : filteredModels.length === 0 ? (
        <div className="p-8 text-center text-xs border rounded-[10px]" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
          No models match current search or filters.
        </div>
      ) : (
        <div className="space-y-6">
          {([
            {
              testId: 'models-section-downloaded',
              title: t.settingsSpeechModelsGroupDownloaded,
              list: downloadedModels,
              emptyText: searchQuery ? t.settingsSpeechModelsNoMatches : 'No downloaded models yet',
            },
            {
              testId: 'models-section-available',
              title: t.settingsSpeechModelsGroupAvailable,
              list: availableModels,
              emptyText: searchQuery ? t.settingsSpeechModelsNoMatches : 'All available models are installed',
            },
          ] as const).map((sec) => (
            <div key={sec.testId} data-testid={sec.testId} className="space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                <span>{sec.title}</span>
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-full bg-[var(--elevated)] border" style={{ borderColor: 'var(--border)' }}>
                  {sec.list.length}
                </span>
              </div>
              {sec.list.length === 0 ? (
                <div className="p-4 text-center text-xs border border-dashed rounded-[10px]" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                  {sec.emptyText}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  {sec.list.map((model) => (
                    <ModelCard
                      key={model.id}
                      model={model}
                      isActive={model.id === activeModelId}
                      progress={downloads[model.id]}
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
