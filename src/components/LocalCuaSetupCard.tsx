import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Download,
  Globe,
  HardDrive,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import {
  isLiveDesktop,
  LiveVoice,
  type HfGgufModelOption,
  type LocalCuaModelStatus,
  type LocalCuaProbeReport,
  type LocalCuaProgressEvent,
} from '../services/liveVoice';
import type { LiveSettings } from '../services/liveSettings';

export interface LocalCuaSetupCardProps {
  liveSettings: LiveSettings;
  onApplyPatch: (patch: Partial<LiveSettings>) => Promise<void> | void;
}

type LocalCuaRole = 'tier1_fast' | 'tier2_vision' | 'os_native_only';

function fmtGb(mb: number): string {
  if (!mb || mb <= 0) return '0 ГБ';
  const gb = mb / 1024;
  return gb >= 10 ? `${gb.toFixed(0)} ГБ` : `${gb.toFixed(1)} ГБ`;
}

function fmtBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 МБ';
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} ГБ`;
  return `${Math.round(bytes / (1024 * 1024))} МБ`;
}

function verdictBadge(verdict: LocalCuaModelStatus['verdict']): {
  label: string;
  className: string;
} {
  switch (verdict) {
    case 'recommended':
      return {
        label: 'Рекомендовано',
        className: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
      };
    case 'compatible':
      return {
        label: 'Совместимо',
        className: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
      };
    case 'cpu_fallback':
      return {
        label: 'CPU (медленнее)',
        className: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
      };
    case 'insufficient_disk':
      return {
        label: 'Мало места на диске',
        className: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
      };
    case 'insufficient_memory':
    default:
      return {
        label: 'Мало VRAM/RAM',
        className: 'border-[var(--border)] bg-[var(--elevated)] text-[var(--text-muted)]',
      };
  }
}

export const LocalCuaSetupCard: React.FC<LocalCuaSetupCardProps> = ({
  liveSettings,
  onApplyPatch,
}) => {
  const desktop = isLiveDesktop();
  const [report, setReport] = useState<LocalCuaProbeReport | null>(null);
  const [loading, setLoading] = useState<boolean>(desktop);
  const [busyModelId, setBusyModelId] = useState<string | null>(null);
  const [progress, setProgress] = useState<LocalCuaProgressEvent | null>(null);
  const [selectedRole, setSelectedRole] = useState<LocalCuaRole>('tier1_fast');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [hfOpen, setHfOpen] = useState(false);
  const [hfQuery, setHfQuery] = useState('Qwen3-VL');
  const [hfModels, setHfModels] = useState<HfGgufModelOption[]>([]);
  const [hfLoading, setHfLoading] = useState(false);
  const [hfError, setHfError] = useState<string | null>(null);
  const [hfSelectedQuants, setHfSelectedQuants] = useState<Record<string, string>>({});

  const HF_QUICK_QUERIES = ['Qwen3-VL', 'UI-TARS', 'Qwen2.5-VL', 'ShowUI', 'InternVL'] as const;

  const searchHf = useCallback(
    async (queryOverride?: string) => {
      if (!desktop) return;
      const q = (queryOverride ?? hfQuery).trim() || 'Qwen3-VL';
      setHfLoading(true);
      setHfError(null);
      try {
        const list = await LiveVoice.localCuaSearchHf(q);
        setHfModels(list);
      } catch (err) {
        setHfError(err instanceof Error ? err.message : String(err));
      } finally {
        setHfLoading(false);
      }
    },
    [desktop, hfQuery],
  );

  const runProbe = useCallback(async () => {
    if (!desktop) return;
    setLoading(true);
    setError(null);
    try {
      const res = await LiveVoice.localCuaProbe();
      setReport(res);
      if (res?.recommendedRole === 'os_native_only') {
        setSelectedRole('os_native_only');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [desktop]);

  useEffect(() => {
    if (!desktop) return;
    let cancelled = false;
    LiveVoice.localCuaProbe()
      .then((res) => {
        if (cancelled) return;
        setReport(res);
        if (res?.recommendedRole === 'os_native_only') {
          setSelectedRole('os_native_only');
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [desktop]);

  useEffect(() => {
    if (!desktop) return;
    return LiveVoice.subscribeLocalCuaProgress((ev) => {
      setProgress(ev);
      if (ev.phase === 'error' && ev.error) {
        setError(ev.error);
      }
    });
  }, [desktop]);

  const applyModelSelection = useCallback(
    async (model: LocalCuaModelStatus, roleOverride?: LocalCuaRole) => {
      const effectiveRole: LocalCuaRole = model.isVirtualOsNative
        ? 'os_native_only'
        : roleOverride ?? (selectedRole === 'os_native_only' ? 'tier1_fast' : selectedRole);

      setError(null);
      setNotice(null);
      setBusyModelId(model.id);
      try {
        if (!model.isVirtualOsNative && !model.installed) {
          await LiveVoice.localCuaPullModel(model.ollamaTag || model.id);
        }
        await LiveVoice.localCuaApplyProfile(model.ollamaTag || model.id, effectiveRole);

        if (effectiveRole === 'os_native_only') {
          await onApplyPatch({
            ocrGrounding: true,
            fastLocalCommands: true,
          });
          setNotice('Активирован бесплатный режим OS-Native + SkyCUA-lite (UIA, WinRT OCR, SoM, CDP).');
        } else if (effectiveRole === 'tier2_vision') {
          await onApplyPatch({
            ocrGrounding: true,
            fastLocalCommands: true,
            escalationProvider: 'openai_compatible',
            escalationBaseUrl: 'http://127.0.0.1:11434/v1',
            escalationModel: model.ollamaTag || model.id,
          });
          setNotice(`Локальная модель ${model.name} подключена как бесплатный Vision Grounder / Tier-2.`);
        } else {
          await onApplyPatch({
            executorMode: 'external',
            executorProvider: 'openai_compatible',
            executorBaseUrl: 'http://127.0.0.1:11434/v1',
            executorModel: model.ollamaTag || model.id,
            ocrGrounding: true,
            fastLocalCommands: true,
          });
          setNotice(`Локальная модель ${model.name} подключена как быстрый бесплатный Tier-1 исполнитель.`);
        }
        await runProbe();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg !== 'cancelled') {
          setError(msg);
        }
      } finally {
        setBusyModelId(null);
        setProgress(null);
      }
    },
    [onApplyPatch, runProbe, selectedRole],
  );

  const handleInstallRuntimeOnly = async () => {
    setError(null);
    setNotice(null);
    setBusyModelId('ollama');
    try {
      await LiveVoice.localCuaInstallRuntime();
      setNotice('Локальный движок Ollama запущен и готов к загрузке моделей.');
      await runProbe();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg !== 'cancelled') setError(msg);
    } finally {
      setBusyModelId(null);
      setProgress(null);
    }
  };

  const handleDeleteModel = async (model: LocalCuaModelStatus) => {
    setError(null);
    setNotice(null);
    setBusyModelId(model.id);
    try {
      await LiveVoice.localCuaDeleteModel(model.ollamaTag || model.id);
      setNotice(`Модель ${model.name} удалена с диска.`);
      await runProbe();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyModelId(null);
    }
  };

  const handleCancel = async () => {
    await LiveVoice.localCuaCancelPull();
  };

  const applyHfSelection = useCallback(
    async (item: HfGgufModelOption) => {
      const chosenQuant = hfSelectedQuants[item.repoId] || item.quant;
      const pullRef = `hf.co/${item.repoId}:${chosenQuant}`;
      const effectiveRole: LocalCuaRole =
        selectedRole === 'os_native_only' ? 'tier1_fast' : selectedRole;
      setError(null);
      setNotice(null);
      setBusyModelId(item.repoId);
      try {
        if (!item.installed) {
          await LiveVoice.localCuaPullModel(pullRef);
        }
        await LiveVoice.localCuaApplyProfile(pullRef, effectiveRole);
        if (effectiveRole === 'tier2_vision') {
          await onApplyPatch({
            ocrGrounding: true,
            fastLocalCommands: true,
            escalationProvider: 'openai_compatible',
            escalationBaseUrl: 'http://127.0.0.1:11434/v1',
            escalationModel: pullRef,
          });
        } else {
          await onApplyPatch({
            executorMode: 'external',
            executorProvider: 'openai_compatible',
            executorBaseUrl: 'http://127.0.0.1:11434/v1',
            executorModel: pullRef,
            ocrGrounding: true,
            fastLocalCommands: true,
          });
        }
        setNotice(`Модель ${item.repoId} (${chosenQuant}) с HuggingFace подключена.`);
        await runProbe();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg !== 'cancelled') setError(msg);
      } finally {
        setBusyModelId(null);
        setProgress(null);
      }
    },
    [hfSelectedQuants, onApplyPatch, runProbe, selectedRole],
  );

  const recommendedModel = report?.models.find((m) => m.id === report.recommendedModelId) ?? null;
  const isModelActive = (m: LocalCuaModelStatus): boolean => {
    if (m.isVirtualOsNative) {
      return liveSettings.ocrGrounding && liveSettings.fastLocalCommands && liveSettings.executorBaseUrl !== 'http://127.0.0.1:11434/v1';
    }
    const tag = (m.ollamaTag || m.id).toLowerCase();
    return (
      (liveSettings.executorMode === 'external' &&
        liveSettings.executorBaseUrl.includes('127.0.0.1:11434') &&
        liveSettings.executorModel.toLowerCase() === tag) ||
      (liveSettings.escalationBaseUrl.includes('127.0.0.1:11434') &&
        liveSettings.escalationModel.toLowerCase() === tag)
    );
  };

  return (
    <div
      data-testid="local-cua-setup-card"
      className="space-y-4 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6"
      style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Zap className="w-4 h-4 text-emerald-400" />
          <h3 className="text-sm font-semibold" style={{ color: 'var(--text)' }}>
            Бесплатный ускоритель Computer Use (автоподбор под ваш ПК)
          </h3>
        </div>
        <button
          type="button"
          data-testid="local-cua-rescan"
          disabled={!desktop || loading || busyModelId !== null}
          onClick={() => void runProbe()}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--elevated)] text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-50 cursor-pointer transition-colors"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Проверить систему
        </button>
      </div>

      {!desktop && (
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          Автодиагностика GPU/RAM и загрузка локальных моделей доступны в десктопном приложении Tempo.
        </p>
      )}

      {desktop && loading && !report && (
        <div className="flex items-center gap-2 text-xs py-2" style={{ color: 'var(--text-muted)' }}>
          <Loader2 className="w-4 h-4 animate-spin" />
          Анализируем GPU, VRAM, RAM, диск и локальные движки…
        </div>
      )}

      {report && (
        <>
          {/* Dynamic hardware telemetry tiles */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div className="rounded-lg border border-[var(--border)] bg-[var(--elevated)]/60 p-2.5">
              <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                <Cpu className="w-3 h-3" />
                GPU / VRAM
              </div>
              <div
                data-testid="local-cua-gpu-label"
                className="text-xs font-semibold mt-1 truncate"
                style={{ color: 'var(--text)' }}
                title={report.hardware.bestGpuName ?? 'CPU-режим'}
              >
                {report.hardware.bestGpuName
                  ? `${report.hardware.bestGpuName}`
                  : 'Без дискретной GPU'}
              </div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {report.hardware.effectiveVramMb > 0
                  ? `${fmtGb(report.hardware.effectiveVramMb)} · ${report.hardware.bestBackend.toUpperCase()}`
                  : `${report.hardware.cpuCores} ядер CPU`}
              </div>
            </div>

            <div className="rounded-lg border border-[var(--border)] bg-[var(--elevated)]/60 p-2.5">
              <div className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                Память (RAM)
              </div>
              <div className="text-xs font-semibold mt-1" style={{ color: 'var(--text)' }}>
                {fmtGb(report.hardware.ramTotalMb)}
              </div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Свободно {fmtGb(report.hardware.ramAvailableMb)}
              </div>
            </div>

            <div className="rounded-lg border border-[var(--border)] bg-[var(--elevated)]/60 p-2.5">
              <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                <HardDrive className="w-3 h-3" />
                Диск
              </div>
              <div className="text-xs font-semibold mt-1" style={{ color: 'var(--text)' }}>
                {fmtGb(report.hardware.diskFreeMb)}
              </div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Свободно под модели
              </div>
            </div>

            <div className="rounded-lg border border-[var(--border)] bg-[var(--elevated)]/60 p-2.5">
              <div className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                Локальный движок
              </div>
              <div className="text-xs font-semibold mt-1" style={{ color: 'var(--text)' }}>
                {report.runtime.ollamaRunning
                  ? 'Ollama работает'
                  : report.runtime.ollamaInstalled
                    ? 'Ollama установлен'
                    : report.runtime.llamaServerRunning
                      ? 'llama-server'
                      : report.runtime.lmstudioRunning
                        ? 'LM Studio'
                        : 'Не установлен'}
              </div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {report.runtime.ollamaRunning
                  ? `Моделей: ${report.runtime.ollamaInstalledModels.length}`
                  : 'Ставится в 1 клик'}
              </div>
            </div>
          </div>

          {/* Dynamic summary & 1-click auto-setup */}
          <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-3.5 space-y-3">
            <div className="flex items-start gap-2.5">
              <Sparkles className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <div className="space-y-1 min-w-0">
                <p data-testid="local-cua-summary" className="text-xs leading-relaxed" style={{ color: 'var(--text)' }}>
                  {report.summaryRu}
                </p>
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Встроенные ускорения (no-think, SoM-метки, UIA/WinRT OCR, CDP, slow_plan_handoff) уже активны и бесплатны на любом ПК.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {recommendedModel && (
                <button
                  type="button"
                  data-testid="local-cua-auto-setup"
                  disabled={busyModelId !== null}
                  onClick={() => void applyModelSelection(recommendedModel)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-50 cursor-pointer transition-colors"
                >
                  {busyModelId === recommendedModel.id ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : recommendedModel.installed ? (
                    <Play className="w-3.5 h-3.5" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  {recommendedModel.isVirtualOsNative
                    ? 'Включить оптимальный OS-Native режим (0 МБ)'
                    : recommendedModel.installed
                      ? `Подключить ${recommendedModel.name} в 1 клик`
                      : `Скачать и настроить ${recommendedModel.name} (${fmtGb(recommendedModel.diskMb)})`}
                </button>
              )}

              {!report.runtime.ollamaRunning && !recommendedModel?.isVirtualOsNative && (
                <button
                  type="button"
                  data-testid="local-cua-install-runtime"
                  disabled={busyModelId !== null}
                  onClick={() => void handleInstallRuntimeOnly()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border border-[var(--border)] bg-[var(--elevated)] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50 cursor-pointer transition-colors"
                >
                  {report.runtime.ollamaInstalled ? 'Запустить Ollama' : 'Установить Ollama'}
                </button>
              )}

              {!recommendedModel?.isVirtualOsNative && (
                <select
                  aria-label="Роль локальной модели"
                  data-testid="local-cua-role-select"
                  value={selectedRole}
                  disabled={busyModelId !== null}
                  onChange={(e) => setSelectedRole(e.target.value as LocalCuaRole)}
                  className="px-2.5 py-1.5 rounded-md border text-xs cursor-pointer"
                  style={{
                    backgroundColor: 'var(--elevated)',
                    borderColor: 'var(--border)',
                    color: 'var(--text)',
                  }}
                >
                  <option value="tier1_fast">Роль: Основной быстрый Tier-1 (0 ₽)</option>
                  <option value="tier2_vision">Роль: Только Vision Grounder / Tier-2</option>
                  <option value="os_native_only">Роль: Без локальной VLM (только OS-Native)</option>
                </select>
              )}
            </div>
          </div>

          {/* Live download / install progress bar */}
          {progress && busyModelId !== null && (
            <div
              data-testid="local-cua-progress"
              className="rounded-lg border border-[var(--border)] bg-[var(--elevated)] p-3 space-y-2"
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium truncate" style={{ color: 'var(--text)' }}>
                  {progress.status}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {progress.totalBytes > 0
                      ? `${fmtBytes(progress.completedBytes)} / ${fmtBytes(progress.totalBytes)} (${Math.round(progress.percent)}%)`
                      : `${Math.round(progress.percent)}%`}
                  </span>
                  <button
                    type="button"
                    data-testid="local-cua-cancel"
                    onClick={() => void handleCancel()}
                    className="p-1 rounded hover:bg-rose-500/20 text-[var(--text-muted)] hover:text-rose-300 cursor-pointer"
                    title="Отменить загрузку"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <div className="h-1.5 w-full rounded-full overflow-hidden bg-black/30">
                <div
                  className="h-full bg-emerald-500 transition-all duration-150"
                  style={{ width: `${Math.max(4, Math.min(100, progress.percent))}%` }}
                />
              </div>
            </div>
          )}

          {notice && (
            <p
              data-testid="local-cua-notice"
              className="flex items-center gap-1.5 text-xs text-emerald-400"
            >
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              {notice}
            </p>
          )}
          {error && (
            <p data-testid="local-cua-error" role="alert" className="text-xs text-rose-400">
              Ошибка: {error}
            </p>
          )}

          {/* Expandable full catalog + live HuggingFace Hub GGUF browser */}
          <div className="pt-1 flex flex-wrap items-center gap-4">
            <button
              type="button"
              data-testid="local-cua-toggle-catalog"
              onClick={() => setCatalogOpen((prev) => !prev)}
              className="text-xs font-medium underline-offset-2 hover:underline cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              {catalogOpen
                ? 'Скрыть базовый каталог'
                : `Базовый каталог для этого ПК (${report.models.length})`}
            </button>
            <button
              type="button"
              data-testid="local-cua-toggle-hf"
              onClick={() => {
                const next = !hfOpen;
                setHfOpen(next);
                if (next && hfModels.length === 0 && !hfLoading) {
                  void searchHf();
                }
              }}
              className="inline-flex items-center gap-1.5 text-xs font-medium underline-offset-2 hover:underline cursor-pointer text-sky-400"
            >
              <Globe className="w-3.5 h-3.5" />
              {hfOpen ? 'Скрыть список HuggingFace Hub' : 'Выбрать любую GGUF-модель с HuggingFace'}
            </button>
          </div>

          <div>
            {catalogOpen && (
              <div className="mt-2.5 space-y-2">
                {report.models.map((m) => {
                  const badge = verdictBadge(m.verdict);
                  const active = isModelActive(m);
                  const blocked =
                    !m.installed &&
                    (m.verdict === 'insufficient_disk' || m.verdict === 'insufficient_memory');
                  return (
                    <div
                      key={m.id}
                      data-testid={`local-cua-model-${m.id}`}
                      className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--elevated)]/40 p-3"
                    >
                      <div className="space-y-0.5 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-semibold" style={{ color: 'var(--text)' }}>
                            {m.name}
                          </span>
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-black/20" style={{ color: 'var(--text-muted)' }}>
                            {m.parameters} · {m.diskMb > 0 ? fmtGb(m.diskMb) : '0 МБ'} · ~{m.estimatedLatencyMs} мс
                          </span>
                          <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded border ${badge.className}`}>
                            {badge.label}
                          </span>
                          {active && (
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded border border-emerald-500/40 bg-emerald-500/20 text-emerald-300">
                              Активна
                            </span>
                          )}
                        </div>
                        <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {m.descriptionRu}
                        </p>
                        <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          {m.verdictReasonRu}
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          data-testid={`local-cua-select-${m.id}`}
                          disabled={busyModelId !== null || blocked}
                          onClick={() => void applyModelSelection(m)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40 cursor-pointer transition-colors"
                        >
                          {busyModelId === m.id ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : m.installed ? (
                            <Play className="w-3 h-3" />
                          ) : (
                            <Download className="w-3 h-3" />
                          )}
                          {m.installed ? 'Выбрать' : 'Скачать'}
                        </button>
                        {!m.isVirtualOsNative && m.installed && (
                          <button
                            type="button"
                            data-testid={`local-cua-delete-${m.id}`}
                            disabled={busyModelId !== null}
                            onClick={() => void handleDeleteModel(m)}
                            className="p-1.5 rounded-md border border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:text-rose-400 hover:border-rose-500/40 disabled:opacity-40 cursor-pointer transition-colors"
                            title="Удалить модель с диска"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {hfOpen && (
              <div
                data-testid="local-cua-hf-panel"
                className="mt-3 space-y-3 rounded-lg border border-[var(--border)] bg-[var(--elevated)]/30 p-3.5"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-[180px]">
                    <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
                    <input
                      type="text"
                      data-testid="local-cua-hf-query"
                      value={hfQuery}
                      onChange={(e) => setHfQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void searchHf();
                        }
                      }}
                      placeholder="Поиск GGUF на HuggingFace (Qwen3-VL, UI-TARS, ShowUI…)"
                      className="w-full pl-8 pr-2.5 py-1.5 rounded-md border text-xs"
                      style={{
                        backgroundColor: 'var(--surface)',
                        borderColor: 'var(--border)',
                        color: 'var(--text)',
                      }}
                    />
                  </div>
                  <button
                    type="button"
                    data-testid="local-cua-hf-search-btn"
                    disabled={hfLoading}
                    onClick={() => void searchHf()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50 cursor-pointer"
                  >
                    {hfLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                    Найти
                  </button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {HF_QUICK_QUERIES.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      data-testid={`local-cua-hf-chip-${chip}`}
                      onClick={() => {
                        setHfQuery(chip);
                        void searchHf(chip);
                      }}
                      className="px-2 py-0.5 rounded-md text-[11px] border border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:text-[var(--text)] hover:border-[var(--accent)] cursor-pointer transition-colors"
                    >
                      {chip}
                    </button>
                  ))}
                </div>

                {hfError && (
                  <p data-testid="local-cua-hf-error" className="text-xs text-rose-400">
                    HuggingFace: {hfError}
                  </p>
                )}

                {hfLoading && hfModels.length === 0 && (
                  <div className="flex items-center gap-2 text-xs py-2" style={{ color: 'var(--text-muted)' }}>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Загрузка списка GGUF-моделей с HuggingFace…
                  </div>
                )}

                {!hfLoading && hfModels.length === 0 && !hfError && (
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    GGUF-модели по запросу не найдены. Попробуйте «Qwen3-VL» или «UI-TARS».
                  </p>
                )}

                {hfModels.length > 0 && (
                  <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                    {hfModels.map((item) => {
                      const badge = verdictBadge(item.verdict);
                      const chosenQuant = hfSelectedQuants[item.repoId] || item.quant;
                      const blocked =
                        !item.installed &&
                        (item.verdict === 'insufficient_disk' || item.verdict === 'insufficient_memory');
                      return (
                        <div
                          key={item.repoId}
                          data-testid={`local-cua-hf-item-${item.repoId}`}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--surface)]/70 p-2.5"
                        >
                          <div className="space-y-0.5 min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-semibold truncate" style={{ color: 'var(--text)' }}>
                                {item.repoId}
                              </span>
                              <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded border ${badge.className}`}>
                                {badge.label}
                              </span>
                              {item.hasMmproj && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded border border-violet-500/30 bg-violet-500/10 text-violet-300">
                                  Vision mmproj
                                </span>
                              )}
                            </div>
                            <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                              ~{item.estimatedParamsB}B · ~{fmtGb(item.estimatedDiskMb)} диск · ↓ {item.downloads.toLocaleString()} · {item.verdictReasonRu}
                            </p>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <select
                              aria-label={`Квантизация ${item.repoId}`}
                              data-testid={`local-cua-hf-quant-${item.repoId}`}
                              value={chosenQuant}
                              onChange={(e) =>
                                setHfSelectedQuants((prev) => ({
                                  ...prev,
                                  [item.repoId]: e.target.value,
                                }))
                              }
                              className="px-1.5 py-1 rounded border text-[11px] font-mono cursor-pointer"
                              style={{
                                backgroundColor: 'var(--elevated)',
                                borderColor: 'var(--border)',
                                color: 'var(--text)',
                              }}
                            >
                              {item.availableQuants.map((q) => (
                                <option key={q} value={q}>
                                  {q}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              data-testid={`local-cua-hf-install-${item.repoId}`}
                              disabled={busyModelId !== null || blocked}
                              onClick={() => void applyHfSelection(item)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-40 cursor-pointer transition-colors"
                            >
                              {busyModelId === item.repoId ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Download className="w-3 h-3" />
                              )}
                              {item.installed ? 'Подключить' : 'Скачать'}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
