import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Key,
  Layers,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { Card } from '../ui/Card';
import { Field } from '../ui/Field';
import { IconButton } from '../ui/IconButton';
import { I18nService } from '../../services/i18n';
import {
  extractTranslateErrorCode,
  TRANSLATE_ERRORS,
} from '../../services/translate';
import {
  createPreset,
  deletePreset,
  getActivePresetId,
  getTranslatePresets,
  hasTranslatePresetKey,
  setActivePresetId,
  translateWithPreset,
  type EndpointPreset,
} from '../../services/translatePresets';

export interface CompareViewProps {
  /** Source text to translate across engines */
  text: string;
  /** Source language code (e.g. 'auto', 'en', 'ru') */
  sourceLang?: string;
  /** Target language code (e.g. 'ru', 'en') */
  targetLang?: string;
  /** Optional custom CSS classes */
  className?: string;
}

interface EngineState {
  preset: EndpointPreset;
  loading: boolean;
  translatedText: string;
  error: string | null;
  copied: boolean;
  hasKey: boolean;
}

export const CompareView: React.FC<CompareViewProps> = ({
  text,
  sourceLang = 'auto',
  targetLang = 'ru',
  className = '',
}) => {
  const t = I18nService.t();
  const tRecord = t as unknown as Record<string, string>;
  const formNameId = useId();
  const formBaseUrlId = useId();
  const formModelId = useId();
  const formKeyId = useId();

  const [presets, setPresets] = useState<EndpointPreset[]>(() => getTranslatePresets());
  const [activePresetId, setActiveId] = useState<string>(() => getActivePresetId());
  const [engineStates, setEngineStates] = useState<Record<string, EngineState>>({});

  // Preset editor modal state
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formName, setFormName] = useState('');
  const [formBaseUrl, setFormBaseUrl] = useState('');
  const [formModel, setFormModel] = useState('');
  const [formApiKey, setFormApiKey] = useState('');
  const [formIsPrimary, setFormIsPrimary] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [savingPreset, setSavingPreset] = useState(false);

  // Reload presets list and active preset
  const refreshPresets = useCallback(() => {
    const list = getTranslatePresets();
    setPresets(list);
    setActiveId(getActivePresetId());
  }, []);

  // Compute active comparison set: primary engine + up to 3 secondary engines
  const comparisonSet = useMemo<EndpointPreset[]>(() => {
    const primary = presets.find((p) => p.is_primary) ?? presets[0] ?? {
      id: 'primary-default',
      name: 'Default (Main)',
      base_url: '',
      model: '',
      is_primary: true,
    };
    const secondaries = presets.filter((p) => !p.is_primary).slice(0, 3);
    return [primary, ...secondaries.filter((p) => p.id !== primary.id)];
  }, [presets]);

  // Initialize or update key presence flags for all presets in comparison set
  useEffect(() => {
    let cancelled = false;
    for (const preset of comparisonSet) {
      void hasTranslatePresetKey(preset.id).then((present) => {
        if (!cancelled) {
          setEngineStates((prev) => {
            const current = prev[preset.id];
            if (current && current.hasKey === present) return prev;
            return {
              ...prev,
              [preset.id]: {
                preset,
                loading: false,
                translatedText: current?.translatedText || '',
                error: current?.error || null,
                copied: false,
                hasKey: present,
              },
            };
          });
        }
      });
    }
    return () => {
      cancelled = true;
    };
  }, [presets, comparisonSet]);

  // Run translations in parallel across all engines in the comparison set
  const runComparison = useCallback(async () => {
    const trimmed = text.trim();
    if (!trimmed) {
      setEngineStates((prev) => {
        const next: Record<string, EngineState> = {};
        for (const preset of comparisonSet) {
          next[preset.id] = {
            preset,
            loading: false,
            translatedText: '',
            error: null,
            copied: false,
            hasKey: prev[preset.id]?.hasKey || false,
          };
        }
        return next;
      });
      return;
    }

    // Mark all as loading
    setEngineStates((prev) => {
      const next: Record<string, EngineState> = {};
      for (const preset of comparisonSet) {
        next[preset.id] = {
          preset,
          loading: true,
          translatedText: prev[preset.id]?.translatedText || '',
          error: null,
          copied: false,
          hasKey: prev[preset.id]?.hasKey || false,
        };
      }
      return next;
    });

    const pair = { source: sourceLang, target: targetLang };

    // Parallel dispatch: each engine failure is isolated into its own slot
    await Promise.allSettled(
      comparisonSet.map(async (preset) => {
        try {
          const resp = await translateWithPreset(preset, trimmed, pair);
          setEngineStates((prev) => ({
            ...prev,
            [preset.id]: {
              preset,
              loading: false,
              translatedText: resp.translated_text,
              error: null,
              copied: false,
              hasKey: prev[preset.id]?.hasKey || false,
            },
          }));
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setEngineStates((prev) => ({
            ...prev,
            [preset.id]: {
              preset,
              loading: false,
              translatedText: '',
              error: msg,
              copied: false,
              hasKey: prev[preset.id]?.hasKey || false,
            },
          }));
        }
      }),
    );
  }, [text, sourceLang, targetLang, comparisonSet]);

  // Trigger comparison when text or languages change
  useEffect(() => {
    const timer = setTimeout(() => {
      void runComparison();
    }, 0);
    return () => clearTimeout(timer);
  }, [runComparison]);

  // Copy result handler
  const handleCopy = useCallback(async (presetId: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setEngineStates((prev) => {
        const target = prev[presetId];
        if (!target) return prev;
        return {
          ...prev,
          [presetId]: { ...target, copied: true },
        };
      });
      setTimeout(() => {
        setEngineStates((prev) => {
          const target = prev[presetId];
          if (!target) return prev;
          return {
            ...prev,
            [presetId]: { ...target, copied: false },
          };
        });
      }, 2000);
    } catch {
      // Ignore clipboard write failures
    }
  }, []);

  // Preset switching
  const handleSelectPreset = useCallback(
    async (id: string) => {
      setActiveId(id);
      await setActivePresetId(id);
    },
    [],
  );

  // Open editor for new preset
  const handleOpenAddPreset = useCallback(() => {
    setEditingId(null);
    setFormName('');
    setFormBaseUrl('https://api.openai.com/v1');
    setFormModel('gpt-4o-mini');
    setFormApiKey('');
    setFormIsPrimary(false);
    setFormError(null);
    setIsEditorOpen(true);
  }, []);

  // Save new preset
  const handleSavePreset = useCallback(async () => {
    if (!formName.trim()) {
      setFormError('Name is required');
      return;
    }
    setSavingPreset(true);
    setFormError(null);
    try {
      const created = await createPreset(
        {
          name: formName.trim(),
          base_url: formBaseUrl.trim(),
          model: formModel.trim(),
          is_primary: formIsPrimary,
        },
        formApiKey ? formApiKey.trim() : undefined,
      );
      refreshPresets();
      await handleSelectPreset(created.id);
      setIsEditorOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingPreset(false);
    }
  }, [formName, formBaseUrl, formModel, formApiKey, formIsPrimary, refreshPresets, handleSelectPreset]);

  // Delete preset
  const handleDeletePreset = useCallback(
    async (id: string, e: React.MouseEvent) => {
      e.stopPropagation();
      await deletePreset(id);
      refreshPresets();
    },
    [refreshPresets],
  );

  return (
    <div className={`space-y-4 ${className}`} data-testid="compare-view">
      {/* Top Bar: Title, Preset Switcher & Add Button */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-[12px] bg-[var(--surface)] border border-[var(--border)]">
        <div className="flex items-center gap-2">
          <Layers className="w-5 h-5 text-[var(--accent)]" />
          <div>
            <h3 className="text-sm font-semibold text-[var(--text)]">
              {t.tempo_translate_cmp_title}
            </h3>
            <p className="text-xs text-[var(--text-muted)]">
              {t.tempo_translate_cmp_subtitle}
            </p>
          </div>
        </div>

        {/* Preset Selector Chips */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-[var(--text-muted)] mr-1">
            {t.tempo_translate_preset_active}:
          </span>
          {presets.map((preset) => {
            const isActive = preset.id === activePresetId;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleSelectPreset(preset.id)}
                className={`group inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-full border transition-all cursor-pointer ${
                  isActive
                    ? 'bg-[var(--accent)] text-white border-[var(--accent)] font-medium shadow-sm'
                    : 'bg-[var(--elevated)] text-[var(--text-muted)] border-[var(--border)] hover:text-[var(--text)] hover:border-[var(--border-strong)]'
                }`}
                title={preset.name}
              >
                {preset.is_primary && (
                  <Sparkles className="w-3 h-3 text-amber-300" />
                )}
                <span>{preset.name}</span>
                {!preset.is_primary && (
                  <span
                    role="button"
                    tabIndex={0}
                    aria-label={t.tempo_translate_preset_delete}
                    onClick={(e) => handleDeletePreset(preset.id, e)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.stopPropagation();
                        void deletePreset(preset.id).then(refreshPresets);
                      }
                    }}
                    className="opacity-0 group-hover:opacity-100 hover:text-red-400 ml-0.5"
                  >
                    <Trash2 className="w-3 h-3" />
                  </span>
                )}
              </button>
            );
          })}

          <button
            type="button"
            onClick={handleOpenAddPreset}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-full border border-dashed border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)] hover:border-[var(--accent)] transition-colors cursor-pointer"
            title={t.tempo_translate_preset_add}
          >
            <Plus className="w-3 h-3" />
            <span>{t.tempo_translate_preset_add}</span>
          </button>

          <IconButton
            icon={<RefreshCw className="w-4 h-4" />}
            label="Refresh"
            onClick={() => void runComparison()}
          />
        </div>
      </div>

      {/* Empty State when no text */}
      {!text.trim() && (
        <Card variant="ghost" padding="md" className="text-center py-8">
          <p className="text-xs text-[var(--text-muted)]">
            {t.tempo_translate_cmp_empty_input}
          </p>
        </Card>
      )}

      {/* Comparison Grid: Side-by-side Results */}
      {text.trim() && (
        <div
          className={`grid gap-3 grid-cols-1 ${
            comparisonSet.length === 2
              ? 'md:grid-cols-2'
              : comparisonSet.length >= 3
                ? 'md:grid-cols-2 lg:grid-cols-3'
                : ''
          }`}
        >
          {comparisonSet.map((preset) => {
            const state = engineStates[preset.id];
            const isPrimary = Boolean(preset.is_primary);
            const isActive = preset.id === activePresetId;

            return (
              <Card
                key={preset.id}
                variant="surface"
                padding="none"
                className={`flex flex-col rounded-[12px] overflow-hidden transition-all border ${
                  isPrimary
                    ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/30'
                    : isActive
                      ? 'border-[var(--border-strong)]'
                      : 'border-[var(--border)]'
                }`}
              >
                {/* Engine Card Header */}
                <div className="flex items-center justify-between px-3.5 py-2.5 bg-[var(--elevated)] border-b border-[var(--border)]">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-[var(--text)]">
                      {preset.name}
                    </span>
                    {isPrimary ? (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-medium rounded-full bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]/30">
                        <Sparkles className="w-2.5 h-2.5" />
                        {t.tempo_translate_preset_primary_badge}
                      </span>
                    ) : (
                      <span className="text-[10px] text-[var(--text-muted)]">
                        {preset.model || 'OpenAI API'}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1">
                    {state?.hasKey && (
                      <span title={t.tempo_translate_preset_api_key_stored} className="inline-flex items-center">
                        <Key className="w-3 h-3 text-[var(--accent)]" />
                      </span>
                    )}
                    {state?.translatedText && (
                      <IconButton
                        icon={
                          state.copied ? (
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )
                        }
                        label={
                          state.copied
                            ? t.tempo_translate_cmp_copied
                            : t.tempo_translate_cmp_copy
                        }
                        onClick={() => handleCopy(preset.id, state.translatedText)}
                      />
                    )}
                  </div>
                </div>

                {/* Engine Card Body */}
                <div className="p-3.5 flex-1 min-h-[90px] flex flex-col justify-center">
                  {state?.loading ? (
                    <div className="flex items-center justify-center gap-2 text-xs text-[var(--text-muted)] py-4">
                      <RefreshCw className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                      <span>{t.tempo_translate_cmp_translating}</span>
                    </div>
                  ) : state?.error ? (() => {
                    const code = extractTranslateErrorCode(state.error);
                    const i18nKey = TRANSLATE_ERRORS[code];
                    const localizedMsg = (i18nKey && tRecord[i18nKey]) || state.error;
                    return (
                      <div className="flex items-start gap-2 p-2.5 rounded-[8px] bg-red-500/10 border border-red-500/20 text-red-400 text-xs">
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        <div className="overflow-hidden break-words">
                          <span className="font-semibold block">
                            {t.tempo_translate_cmp_error}:
                          </span>
                          <span className="text-[11px] opacity-90">{localizedMsg}</span>
                        </div>
                      </div>
                    );
                  })() : state?.translatedText ? (
                    <p className="text-xs leading-relaxed text-[var(--text)] whitespace-pre-wrap select-text">
                      {state.translatedText}
                    </p>
                  ) : (
                    <p className="text-xs text-[var(--text-muted)] italic">
                      —
                    </p>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Add / Edit Preset Modal */}
      {isEditorOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
        >
          <div className="w-full max-w-md rounded-[16px] bg-[var(--surface)] border border-[var(--border)] shadow-2xl p-5 space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-[var(--border)]">
              <h4 className="text-sm font-semibold text-[var(--text)]">
                {editingId ? t.tempo_translate_preset_edit : t.tempo_translate_preset_add}
              </h4>
              <button
                type="button"
                onClick={() => setIsEditorOpen(false)}
                className="text-[var(--text-muted)] hover:text-[var(--text)] text-sm cursor-pointer"
              >
                ✕
              </button>
            </div>

            {formError && (
              <div className="p-2.5 rounded-[8px] bg-red-500/10 border border-red-500/20 text-red-400 text-xs">
                {formError}
              </div>
            )}

            <div className="space-y-3">
              <Field label={t.tempo_translate_preset_name} id={formNameId}>
                <input
                  id={formNameId}
                  type="text"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="DeepSeek / Groq / OpenAI"
                  className="w-full px-3 py-1.5 text-xs rounded-[8px] bg-[var(--elevated)] border border-[var(--border)] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                />
              </Field>

              <Field label={t.tempo_translate_preset_base_url} id={formBaseUrlId}>
                <input
                  id={formBaseUrlId}
                  type="text"
                  value={formBaseUrl}
                  onChange={(e) => setFormBaseUrl(e.target.value)}
                  placeholder="https://api.openai.com/v1"
                  className="w-full px-3 py-1.5 text-xs rounded-[8px] bg-[var(--elevated)] border border-[var(--border)] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                />
              </Field>

              <Field label={t.tempo_translate_preset_model} id={formModelId}>
                <input
                  id={formModelId}
                  type="text"
                  value={formModel}
                  onChange={(e) => setFormModel(e.target.value)}
                  placeholder="gpt-4o-mini / deepseek-chat"
                  className="w-full px-3 py-1.5 text-xs rounded-[8px] bg-[var(--elevated)] border border-[var(--border)] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                />
              </Field>

              <Field
                label={t.tempo_translate_preset_api_key}
                description={t.tempo_translate_preset_api_key_stored}
                id={formKeyId}
              >
                <input
                  id={formKeyId}
                  type="password"
                  value={formApiKey}
                  onChange={(e) => setFormApiKey(e.target.value)}
                  placeholder={t.tempo_translate_preset_api_key_placeholder}
                  className="w-full px-3 py-1.5 text-xs rounded-[8px] bg-[var(--elevated)] border border-[var(--border)] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                />
              </Field>

              <label className="flex items-center gap-2 cursor-pointer pt-1 text-xs text-[var(--text)]">
                <input
                  type="checkbox"
                  checked={formIsPrimary}
                  onChange={(e) => setFormIsPrimary(e.target.checked)}
                  className="rounded border-[var(--border)] text-[var(--accent)] focus:ring-[var(--accent)]"
                />
                <span>{t.tempo_translate_preset_is_primary}</span>
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border)]">
              <button
                type="button"
                onClick={() => setIsEditorOpen(false)}
                className="px-3 py-1.5 text-xs rounded-[8px] border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
              >
                {t.tempo_translate_preset_cancel}
              </button>
              <button
                type="button"
                disabled={savingPreset}
                onClick={handleSavePreset}
                className="px-3 py-1.5 text-xs rounded-[8px] bg-[var(--accent)] text-white font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {savingPreset ? '...' : t.tempo_translate_preset_save}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
