import React, { useState } from 'react';
import {
  Download,
  Trash2,
  Check,
  Zap,
  Target,
  Globe,
  Loader2,
  HardDrive,
  Sparkles,
  AlertCircle,
  Cpu,
  Radio,
} from 'lucide-react';
import type { ModelInfo, DownloadProgress } from '../../services/stt';
import { I18nService } from '../../services/i18n';
import {
  formatModelSizeMB,
  getModelQuant,
  formatEngineName,
  isRussianModel,
  isModelSupported,
  getUnsupportedReason,
  formatLanguages,
  isStreamingModel,
} from './utils';

export interface ModelCardProps {
  model: ModelInfo;
  isActive: boolean;
  progress?: DownloadProgress;
  selectedLanguages?: string[];
  onSelect: (modelId: string) => void;
  onDownload: (modelId: string, quant?: string) => void;
  onCancelDownload: (modelId: string) => void;
  onDelete: (modelId: string) => void;
  disabled?: boolean;
}

function gradeBadgeStyle(grade: string): { bg: string; color: string; border: string } {
  if (grade.startsWith('A')) {
    return { bg: 'var(--text)', color: 'var(--bg)', border: 'transparent' };
  }
  if (grade.startsWith('B')) {
    return { bg: 'var(--elevated)', color: 'var(--text)', border: 'var(--border)' };
  }
  return { bg: 'transparent', color: 'var(--text-muted)', border: 'var(--border)' };
}

function resolveSpeedBars(model: ModelInfo, speedScore: number): number {
  const raw = model.speedBars ?? model.speed_bars;
  if (typeof raw === 'number' && raw >= 1 && raw <= 4) return Math.round(raw);
  if (speedScore >= 0.85) return 4;
  if (speedScore >= 0.68) return 3;
  if (speedScore >= 0.42) return 2;
  return 1;
}

export const ModelCard: React.FC<ModelCardProps> = ({
  model,
  isActive,
  progress,
  selectedLanguages = [],
  onSelect,
  onDownload,
  onCancelDownload,
  onDelete,
  disabled = false,
}) => {
  const t = I18nService.t();
  const quants = model.quants && model.quants.length > 0 ? model.quants : model.quant ? [model.quant] : [];
  const [selectedQuant, setSelectedQuant] = useState<string>(model.quant || quants[0] || '');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const hasActiveProgress = Boolean(
    progress &&
      (progress.phase === 'downloading' ||
        (!progress.phase && (progress.percentage ?? 0) < 100))
  );
  const isDownloading = Boolean(
    model.isDownloading ||
    model.is_downloading ||
    hasActiveProgress
  );
  const isVerifying = Boolean(progress && progress.phase === 'verifying');
  const isExtracting = Boolean(progress && progress.phase === 'extracting');
  const dlReceived = progress?.received ?? 0;
  const dlTotal = progress?.total ?? model.bytes ?? 0;
  const dlPct = progress?.percentage != null
    ? Math.round(progress.percentage)
    : dlTotal > 0 ? Math.round((dlReceived / dlTotal) * 100) : 0;
  const isInstalled = Boolean(model.installed);
  const isSupported = isModelSupported(model);
  const unsupportedReason = getUnsupportedReason(model, t.settingsSpeechModelEngineUnsupported);
  const isRussian = isRussianModel(model);
  const isStreaming = isStreamingModel(model);
  const canDelete = isInstalled && model.deletable !== false;
  const speedScore = model.speedScore ?? model.speed_score ?? 0.5;
  const accuracyScore = model.accuracyScore ?? model.accuracy_score ?? 0.5;
  const speedBars = resolveSpeedBars(model, speedScore);
  const gradesMap = model.languageGrades ?? model.language_grades ?? {};
  const gradeLangs = (selectedLanguages.length > 0 ? selectedLanguages : ['ru', 'en'])
    .map((l) => l.toLowerCase().split('-')[0])
    .filter((l, i, arr) => arr.indexOf(l) === i && Boolean(gradesMap[l]))
    .slice(0, 4);

  const handleDownloadClick = () => {
    onDownload(model.id, selectedQuant || undefined);
  };

  const handleDeleteClick = () => {
    if (confirmDelete) {
      onDelete(model.id);
      setConfirmDelete(false);
    } else {
      setConfirmDelete(true);
      setTimeout(() => setConfirmDelete(false), 3000);
    }
  };

  return (
    <div
      data-testid={`model-card-${model.id}`}
      className={`relative p-4 rounded-[12px] border transition-all flex flex-col justify-between gap-3.5 ${
        isActive
          ? 'ring-2 ring-[var(--accent)] border-[var(--accent)]'
          : 'hover:border-[var(--text-muted)]'
      }`}
      style={{
        backgroundColor: 'var(--surface)',
        borderColor: isActive ? 'var(--accent)' : 'var(--border)',
      }}
    >
      {/* Top Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h4
              className="text-sm font-semibold truncate"
              style={{ color: 'var(--text)' }}
            >
              {model.name}
            </h4>

            {isActive && (
              <span
                className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--bg)',
                }}
              >
                <Check className="w-3 h-3" />
                {t.settingsSpeechModelActive}
              </span>
            )}

            {model.recommended && !isActive && (
              <span
                className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full"
                style={{
                  backgroundColor: 'rgba(234, 179, 8, 0.15)',
                  color: '#eab308',
                }}
              >
                <Sparkles className="w-3 h-3" />
                {t.settingsSpeechModelsFilterRecommended}
              </span>
            )}
            {isRussian && (
              <span
                data-testid="model-russian-badge"
                className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-red-500/15 text-red-400 border border-red-500/30"
              >
                {t.settingsSpeechModelRussianBadge}
              </span>
            )}
            {isStreaming && (
              <span
                data-testid="model-streaming-badge"
                className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30"
              >
                <Radio className="w-3 h-3" />
                {t.settingsSpeechModelsStreamingBadge}
              </span>
            )}
            {model.loaded && (
              <span
                data-testid="model-loaded-badge"
                className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30"
              >
                {t.settingsSpeechModelLoaded.replace(
                  '{location}',
                  model.loadedLocation?.toLowerCase() === 'vram'
                    ? 'VRAM'
                    : model.loadedLocation?.toLowerCase() === 'auto'
                    ? 'Auto'
                    : 'RAM'
                )}
              </span>
            )}
            {model.archive && (
              <span
                data-testid="model-archive-badge"
                className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-amber-500/10 text-amber-400 border border-amber-500/20"
              >
                {t.settingsSpeechModelArchive}
              </span>
            )}
            {!isSupported && (
              <span
                data-testid="model-unsupported-badge"
                className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-red-500/10 text-red-400 border border-red-500/20"
              >
                <AlertCircle className="w-3 h-3" />
                {t.settingsSpeechModelUnavailable}
              </span>
            )}
            {isInstalled && (
              <span
                data-testid="model-installed-badge"
                className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-400 border border-blue-500/20"
              >
                <Check className="w-3 h-3" />
                {t.sttModelInstalled}
              </span>
            )}
            {(model.isCustom || model.is_custom) && (
              <span
                className="text-[11px] font-medium px-2 py-0.5 rounded-full"
                style={{
                  backgroundColor: 'var(--elevated)',
                  color: 'var(--text-muted)',
                }}
              >
                {t.settingsSpeechModelCustom}
              </span>
            )}
          </div>

          {model.description && (
            <p
              className="text-xs mt-1 line-clamp-2"
              style={{ color: 'var(--text-muted)' }}
            >
              {model.description}
            </p>
          )}
        </div>

        {/* Handy-style Per-Language Grades + Speed Signal Bars + File Size */}
        <div className="flex items-center gap-2 shrink-0">
          {gradeLangs.length > 0 && (
            <div className="flex items-center gap-1" data-testid={`model-grades-${model.id}`}>
              {gradeLangs.map((lang) => {
                const g = gradesMap[lang];
                const st = gradeBadgeStyle(g);
                return (
                  <span
                    key={lang}
                    title={`${lang.toUpperCase()}: ${g}`}
                    className="inline-flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.5 rounded border font-mono leading-none"
                    style={{ backgroundColor: st.bg, color: st.color, borderColor: st.border }}
                  >
                    <span className="opacity-70 uppercase text-[9px]">{lang}</span>
                    <span>{g}</span>
                  </span>
                );
              })}
            </div>
          )}

          {/* 4-bar speed signal indicator (Handy-style) */}
          <div
            className="flex items-end gap-[2px] h-3.5"
            title={`${t.settingsSpeechModelSpeed}: ${Math.round(speedScore * 100)}%`}
            aria-label={`${t.settingsSpeechModelSpeed} ${speedBars}/4`}
          >
            {[1, 2, 3, 4].map((bar) => (
              <span
                key={bar}
                className="w-[3px] rounded-xs"
                style={{
                  height: `${bar * 25}%`,
                  backgroundColor: bar <= speedBars ? 'var(--text)' : 'var(--border)',
                }}
              />
            ))}
          </div>

          <div
            className="flex items-center gap-1 text-xs font-mono font-medium"
            style={{ color: 'var(--text-muted)' }}
          >
            <HardDrive className="w-3.5 h-3.5" />
            {formatModelSizeMB(model.bytes)}
          </div>
        </div>
      </div>

      {/* Meta specifications: Parameters, Quantization, Languages */}
      <div className="flex flex-wrap items-center gap-3 text-xs" style={{ color: 'var(--text-muted)' }}>
        {model.parameters && (
          <div className="flex items-center gap-1">
            <span className="text-[11px] uppercase tracking-wider">{t.settingsSpeechModelParameters}:</span>
            <span className="font-mono font-medium text-[var(--text)]">{model.parameters}</span>
          </div>
        )}

        {/* Quantization picker */}
        {quants.length > 1 && !isInstalled ? (
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] uppercase tracking-wider">{t.settingsSpeechModelQuant}:</span>
            <select
              value={selectedQuant}
              onChange={(e) => setSelectedQuant(e.target.value)}
              disabled={isDownloading || disabled}
              className="text-xs px-2 py-0.5 rounded border font-mono cursor-pointer focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
              style={{
                backgroundColor: 'var(--elevated)',
                borderColor: 'var(--border)',
                color: 'var(--text)',
              }}
            >
              {quants.map((q) => (
                <option key={q} value={q}>
                  {q}
                </option>
              ))}
            </select>
          </div>
        ) : (
          (
            <div className="flex items-center gap-1">
              <span className="text-[11px] uppercase tracking-wider">{t.settingsSpeechModelQuant}:</span>
              <span className="font-mono text-[var(--text)]">{model.quant || quants[0] || getModelQuant(model)}</span>
            </div>
          )
        )}
        {/* Engine specification */}
        <div className="flex items-center gap-1">
          <Cpu className="w-3.5 h-3.5 text-[var(--accent)]" />
          <span className="text-[11px] uppercase tracking-wider">{t.settingsSpeechModelEngine}:</span>
          <span data-testid="model-engine" className="font-mono font-medium text-[var(--text)]">
            {formatEngineName(model.engine)}
          </span>
        </div>

        {/* Supported Languages */}
        <div className="flex items-center gap-1">
          <Globe className="w-3.5 h-3.5" />
          <span className="text-[11px] uppercase tracking-wider">{t.settingsSpeechModelLanguages}:</span>
          <span data-testid="model-languages" className="font-medium text-[var(--text)]">
            {formatLanguages(model, t.settingsSpeechModelRussianBadge)}
          </span>
        </div>
      </div>

      {/* Unsupported reason message if backend cannot run this engine */}
      {!isSupported && (
        <div
          data-testid="model-unsupported-reason"
          className="text-xs p-2.5 rounded-[8px] bg-red-500/10 text-red-400 border border-red-500/20 flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{unsupportedReason}</span>
        </div>
      )}

      {/* Speed & Accuracy metrics */}
      <div className="grid grid-cols-2 gap-3 pt-1 border-t" style={{ borderColor: 'var(--border)' }}>
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
            <span className="flex items-center gap-1">
              <Zap className="w-3 h-3 text-amber-500" />
              {t.settingsSpeechModelSpeed}
            </span>
            <span className="font-mono">{Math.round(speedScore * 100)}%</span>
          </div>
          <div className="h-1 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--elevated)' }}>
            <div
              className="h-full rounded-full bg-amber-500"
              style={{ width: `${Math.round(speedScore * 100)}%` }}
            />
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
            <span className="flex items-center gap-1">
              <Target className="w-3 h-3 text-emerald-500" />
              {t.settingsSpeechModelAccuracy}
            </span>
            <span className="font-mono">{Math.round(accuracyScore * 100)}%</span>
          </div>
          <div className="h-1 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--elevated)' }}>
            <div
              className="h-full rounded-full bg-emerald-500"
              style={{ width: `${Math.round(accuracyScore * 100)}%` }}
            />
          </div>
        </div>
      </div>

      {/* Actions footer */}
      <div className="flex items-center justify-between gap-2 pt-2">
        {isDownloading || isVerifying || isExtracting ? (
          <div className="flex flex-col w-full gap-2">
            <div className="flex items-center justify-between w-full gap-2">
              <span className="text-xs flex items-center gap-1.5" style={{ color: 'var(--accent)' }}>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                {isVerifying
                  ? t.settingsSpeechModelVerifying
                  : isExtracting
                  ? t.settingsSpeechModelExtracting
                  : `${t.settingsSpeechModelDownloading} ${dlPct}%`}
              </span>
              <button
                type="button"
                onClick={() => onCancelDownload(model.id)}
                className="px-2.5 py-1 text-xs rounded-[6px] border hover:bg-[var(--elevated)] transition-colors cursor-pointer"
                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
              >
                {t.settingsSpeechModelCancelDownload}
              </button>
            </div>
            <div
              data-testid={`model-download-progress-${model.id}`}
              className="w-full h-1.5 rounded-full overflow-hidden"
              style={{ backgroundColor: 'var(--elevated)' }}
            >
              <div
                className="h-full transition-all duration-200 rounded-full bg-[var(--accent)]"
                style={{ width: `${dlPct}%` }}
              />
            </div>
            {dlTotal > 0 && (
              <div className="text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>
                {formatModelSizeMB(dlReceived)} / {formatModelSizeMB(dlTotal)}
              </div>
            )}
          </div>
        ) : !isSupported ? (
          <button
            type="button"
            disabled={true}
            data-testid="model-unsupported-button"
            className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 text-xs font-medium rounded-[8px] border opacity-50 cursor-not-allowed"
            style={{
              borderColor: 'var(--border)',
              color: 'var(--text-muted)',
            }}
            title={unsupportedReason || undefined}
          >
            <AlertCircle className="w-3.5 h-3.5" />
            {t.settingsSpeechModelUnavailable}
          </button>
        ) : isInstalled ? (
          <div className="flex items-center justify-between w-full gap-2">
            {isActive ? (
              <div
                className="text-xs font-medium flex items-center gap-1.5"
                style={{ color: 'var(--accent)' }}
              >
                <Check className="w-4 h-4" />
                {t.settingsSpeechModelActive}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => onSelect(model.id)}
                disabled={disabled}
                className="px-3 py-1.5 text-xs font-medium rounded-[8px] transition-colors cursor-pointer shadow-sm hover:opacity-90"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--bg)',
                }}
              >
                {t.settingsSpeechModelUse}
              </button>
            )}

            {canDelete && (
              <button
                type="button"
                onClick={handleDeleteClick}
                disabled={disabled}
                data-testid={`model-delete-${model.id}`}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-[6px] text-xs font-medium transition-colors cursor-pointer ${
                  confirmDelete
                    ? 'bg-red-500/20 text-red-400 border border-red-500/40'
                    : 'text-[var(--text-muted)] hover:text-red-400 hover:bg-[var(--elevated)] border border-transparent'
                }`}
                title={confirmDelete ? t.settingsSpeechModelDeleteConfirm : t.settingsSpeechModelDelete}
                aria-label={t.settingsSpeechModelDelete}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{confirmDelete ? t.settingsSpeechModelDeleteConfirm : t.settingsSpeechModelDelete}</span>
              </button>
            )}
          </div>
        ) : (
          <button
            type="button"
            onClick={handleDownloadClick}
            disabled={disabled}
            className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 text-xs font-medium rounded-[8px] border transition-colors cursor-pointer hover:bg-[var(--elevated)]"
            style={{
              borderColor: 'var(--border)',
              color: 'var(--text)',
            }}
          >
            <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
            {t.settingsSpeechModelDownload}
          </button>
        )}
      </div>
    </div>
  );
};
