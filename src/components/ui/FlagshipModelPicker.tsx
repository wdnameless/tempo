// src/components/ui/FlagshipModelPicker.tsx
// Paseo / Codex-style two-pane searchable model & provider picker.
// Used uniformly across Chat composer, Interview header, and Pluely pop-out widget.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  ChevronDown,
  ChevronRight,
  Check,
  RefreshCw,
  Layers,
  Sparkles,
  SlidersHorizontal,
} from 'lucide-react';

export interface ModelPickerProvider {
  id: string;
  name: string;
  badge?: string;
  models: string[];
  allowCustom?: boolean;
  onRefresh?: () => void | Promise<void>;
  loading?: boolean;
}

export interface FlagshipModelPickerProps {
  providers: ModelPickerProvider[];
  selectedProviderId: string;
  selectedModel: string;
  onSelectProvider: (providerId: string) => void;
  onSelectModel: (providerId: string, model: string) => void | Promise<void>;
  onManageProviders?: () => void;
  ru?: boolean;
  compact?: boolean;
  align?: 'up' | 'down';
  side?: 'left' | 'right';
  error?: string | null;
  buttonTestId?: string;
  menuTestId?: string;
  customInputTestId?: string;
  customApplyTestId?: string;
}

/** Turns a raw model slug like `claude-sonnet-4-6` into a readable display label. */
export function formatModelDisplayName(slug: string): string {
  const clean = slug.trim();
  if (!clean) return '';
  if (clean.toLowerCase() === 'openrouter/free') return 'OpenRouter Free';
  const tail = clean.includes('/') ? clean.slice(clean.lastIndexOf('/') + 1) : clean;
  const withoutTag = tail.replace(/:free$/i, ' Free');
  return withoutTag
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => {
      if (/^\d+(\.\d+)*$/.test(part)) return part;
      if (part.toLowerCase() === 'gpt') return 'GPT';
      if (part.toLowerCase() === 'ai') return 'AI';
      if (part.toLowerCase() === 'vl') return 'VL';
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(' ');
}

const PINNED_LIMIT = 6;

export const FlagshipModelPicker: React.FC<FlagshipModelPickerProps> = ({
  providers,
  selectedProviderId,
  selectedModel,
  onSelectProvider,
  onSelectModel,
  onManageProviders,
  ru = false,
  compact = false,
  align = 'up',
  side = 'left',
  error = null,
  buttonTestId = 'flagship-model-picker-btn',
  menuTestId = 'flagship-model-picker-menu',
  customInputTestId = 'flagship-custom-model-input',
  customApplyTestId = 'flagship-custom-model-apply',
}) => {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [browsingProviderId, setBrowsingProviderId] = useState<string>(selectedProviderId);
  const [showAllModels, setShowAllModels] = useState(false);
  const [customInput, setCustomInput] = useState('');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const effectiveBrowsingId = useMemo(() => {
    if (providers.some((p) => p.id === browsingProviderId)) return browsingProviderId;
    if (providers.some((p) => p.id === selectedProviderId)) return selectedProviderId;
    return providers[0]?.id ?? '';
  }, [providers, browsingProviderId, selectedProviderId]);

  const activeBrowsingProvider = useMemo(
    () => providers.find((p) => p.id === effectiveBrowsingId) ?? providers[0],
    [providers, effectiveBrowsingId],
  );

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const toggleOpen = () => {
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        setBrowsingProviderId(selectedProviderId);
        setSearch('');
        setShowAllModels(false);
        const cur = providers.find((p) => p.id === selectedProviderId);
        if (cur?.onRefresh && cur.models.length <= 1) {
          void cur.onRefresh();
        }
        setTimeout(() => searchRef.current?.focus(), 0);
      }
      return next;
    });
  };

  const trimmedSearch = search.trim().toLowerCase();

  // When searching, search across ALL providers; otherwise show active provider's models.
  const searchResults = useMemo(() => {
    if (!trimmedSearch) return [];
    const hits: Array<{ providerId: string; providerName: string; model: string }> = [];
    for (const p of providers) {
      for (const m of p.models) {
        const display = formatModelDisplayName(m).toLowerCase();
        if (
          m.toLowerCase().includes(trimmedSearch) ||
          display.includes(trimmedSearch) ||
          p.name.toLowerCase().includes(trimmedSearch)
        ) {
          hits.push({ providerId: p.id, providerName: p.name, model: m });
        }
      }
    }
    return hits;
  }, [providers, trimmedSearch]);

  const currentModels = activeBrowsingProvider?.models ?? [];
  const primaryModels = currentModels.slice(0, PINNED_LIMIT);
  const extraModels = currentModels.slice(PINNED_LIMIT);

  const handlePick = async (providerId: string, model: string) => {
    const clean = model.trim();
    if (!clean) return;
    if (providerId !== selectedProviderId) {
      onSelectProvider(providerId);
    }
    await onSelectModel(providerId, clean);
    setCustomInput('');
    setOpen(false);
  };

  const menuPositionClass = [
    align === 'up' ? 'bottom-full mb-2' : 'top-full mt-1.5',
    side === 'right' ? 'right-0' : 'left-0',
  ].join(' ');

  return (
    <div
      ref={rootRef}
      className="relative"
      data-no-drag="true"
      onMouseDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        data-testid={buttonTestId}
        onClick={toggleOpen}
        title={ru ? 'Выбрать провайдера и модель' : 'Select provider and model'}
        className={`inline-flex items-center gap-1.5 rounded-lg border border-transparent hover:border-[var(--border)] bg-transparent hover:bg-[var(--surface-hover)] text-[var(--text)] transition-colors cursor-pointer ${
          compact
            ? 'h-7 px-2 text-[11px] max-w-[138px]'
            : 'h-7 px-2 text-xs max-w-[220px]'
        }`}
      >
        <Sparkles size={compact ? 11 : 12} className="text-[var(--text-muted)] shrink-0" />
        <span className="truncate font-medium">
          {selectedModel || (ru ? 'Выбрать модель' : 'Select model')}
        </span>
        <ChevronDown size={11} className="text-[var(--text-muted)] shrink-0 opacity-75" />
      </button>

      {open && (
        <div
          data-testid={menuTestId}
          className={`absolute ${menuPositionClass} w-[456px] max-w-[92vw] rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-2xl overflow-hidden z-50 text-xs`}
        >
          {/* Top Search Bar (Paseo / Codex style) */}
          <div className="flex items-center gap-2 px-3 h-10 border-b border-[var(--border-subtle)] bg-[var(--surface)]/40">
            <Search size={13} className="text-[var(--text-muted)] shrink-0" />
            <input
              ref={searchRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={ru ? 'Поиск моделей…' : 'Search models…'}
              className="flex-1 min-w-0 bg-transparent text-xs text-[var(--text)] placeholder-[var(--text-muted)] focus:outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="text-[10px] text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
              >
                ESC
              </button>
            )}
          </div>

          {/* Two-Pane Body */}
          <div className="flex min-h-[240px] max-h-[340px]">
            {/* Left Provider Rail */}
            <div className="w-[148px] shrink-0 border-r border-[var(--border-subtle)] bg-[var(--surface)]/30 flex flex-col justify-between p-1.5 overflow-y-auto">
              <div className="space-y-0.5">
                {providers.map((p) => {
                  const isBrowsing = !trimmedSearch && p.id === activeBrowsingProvider?.id;
                  const isSelected = p.id === selectedProviderId;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setSearch('');
                        setBrowsingProviderId(p.id);
                        setShowAllModels(false);
                        if (p.id !== selectedProviderId) {
                          onSelectProvider(p.id);
                        }
                        if (p.onRefresh && p.models.length <= 1) {
                          void p.onRefresh();
                        }
                      }}
                      className={`w-full flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                        isBrowsing
                          ? 'bg-[var(--surface-active)] text-[var(--text)] font-medium'
                          : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)]'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <Layers size={12} className="shrink-0 opacity-75" />
                        <span className="truncate text-xs">{p.name}</span>
                      </span>
                      {isSelected && (
                        <span
                          className="w-1.5 h-1.5 rounded-full bg-[var(--text)] shrink-0 opacity-75"
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  );
                })}
              </div>

              {onManageProviders && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onManageProviders();
                  }}
                  className="mt-2 pt-2 border-t border-[var(--border-subtle)] flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                >
                  <SlidersHorizontal size={11} />
                  <span className="truncate">{ru ? 'Провайдеры' : 'Providers'}</span>
                </button>
              )}
            </div>

            {/* Right Model List Pane */}
            <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
              {trimmedSearch ? (
                <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
                  {searchResults.length === 0 ? (
                    <div className="px-3 py-8 text-center text-[11px] text-[var(--text-muted)]">
                      {ru ? 'Ничего не найдено' : 'No matching models'}
                    </div>
                  ) : (
                    searchResults.map(({ providerId, providerName, model }) => {
                      const isCurrent = providerId === selectedProviderId && model === selectedModel;
                      const pretty = formatModelDisplayName(model);
                      return (
                        <button
                          key={`${providerId}:${model}`}
                          type="button"
                          data-testid={`model-option-${model}`}
                          onClick={() => void handlePick(providerId, model)}
                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                            isCurrent
                              ? 'bg-[var(--surface-active)] text-[var(--text)]'
                              : 'text-[var(--text)] hover:bg-[var(--surface-hover)]'
                          }`}
                        >
                          <div className="min-w-0 flex items-baseline gap-2">
                            <span className="text-xs font-medium truncate">{pretty}</span>
                            <span className="text-[10px] font-mono text-[var(--text-muted)] truncate">
                              {providerName} · {model}
                            </span>
                          </div>
                          {isCurrent && <Check size={13} className="shrink-0 text-[var(--text)]" />}
                        </button>
                      );
                    })
                  )}
                </div>
              ) : (
                <>
                  {/* Right Pane Header */}
                  <div className="flex items-center justify-between px-3 py-2 border-b border-[var(--border-subtle)] shrink-0">
                    <span className="text-xs font-semibold text-[var(--text)] truncate">
                      {activeBrowsingProvider?.name ?? (ru ? 'Модели' : 'Models')}
                    </span>
                    {activeBrowsingProvider?.onRefresh && (
                      <button
                        type="button"
                        disabled={activeBrowsingProvider.loading}
                        onClick={() => void activeBrowsingProvider.onRefresh?.()}
                        title={ru ? 'Обновить список моделей' : 'Refresh models'}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer disabled:opacity-40"
                      >
                        <RefreshCw
                          size={11}
                          className={activeBrowsingProvider.loading ? 'animate-spin' : ''}
                        />
                        <span>{ru ? 'Обновить' : 'Refresh'}</span>
                      </button>
                    )}
                  </div>

                  {/* Models Scroll List */}
                  <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
                    {primaryModels.map((model) => {
                      const isCurrent =
                        activeBrowsingProvider?.id === selectedProviderId && model === selectedModel;
                      const pretty = formatModelDisplayName(model);
                      const showSlug = pretty.toLowerCase() !== model.toLowerCase();
                      return (
                        <button
                          key={model}
                          type="button"
                          data-testid={`model-option-${model}`}
                          onClick={() =>
                            activeBrowsingProvider && void handlePick(activeBrowsingProvider.id, model)
                          }
                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                            isCurrent
                              ? 'bg-[var(--surface-active)] text-[var(--text)]'
                              : 'text-[var(--text)] hover:bg-[var(--surface-hover)]'
                          }`}
                        >
                          <div className="min-w-0 flex items-baseline gap-2">
                            <span className="text-xs font-medium truncate">{pretty}</span>
                            {showSlug && (
                              <span className="text-[10px] font-mono text-[var(--text-muted)] truncate">
                                {model}
                              </span>
                            )}
                          </div>
                          {isCurrent && <Check size={13} className="shrink-0 text-[var(--text)]" />}
                        </button>
                      );
                    })}

                    {extraModels.length > 0 && (
                      <div className="pt-1">
                        <button
                          type="button"
                          onClick={() => setShowAllModels((v) => !v)}
                          className="w-full flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                        >
                          {showAllModels ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                          <span>
                            {ru
                              ? `Все модели (${extraModels.length})`
                              : `All models (${extraModels.length})`}
                          </span>
                        </button>
                        {showAllModels && (
                          <div className="mt-0.5 space-y-0.5">
                            {extraModels.map((model) => {
                              const isCurrent =
                                activeBrowsingProvider?.id === selectedProviderId &&
                                model === selectedModel;
                              const pretty = formatModelDisplayName(model);
                              return (
                                <button
                                  key={model}
                                  type="button"
                                  data-testid={`model-option-${model}`}
                                  onClick={() =>
                                    activeBrowsingProvider &&
                                    void handlePick(activeBrowsingProvider.id, model)
                                  }
                                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left transition-colors cursor-pointer ${
                                    isCurrent
                                      ? 'bg-[var(--surface-active)] text-[var(--text)]'
                                      : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)]'
                                  }`}
                                >
                                  <div className="min-w-0 flex items-baseline gap-2">
                                    <span className="text-xs font-medium truncate">{pretty}</span>
                                    <span className="text-[10px] font-mono opacity-70 truncate">
                                      {model}
                                    </span>
                                  </div>
                                  {isCurrent && <Check size={12} className="shrink-0" />}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    {error && (
                      <div className="mx-1.5 my-1 px-2 py-1.5 rounded-lg text-[10px] text-[var(--danger-text)] bg-[var(--danger-soft)]">
                        {error}
                      </div>
                    )}
                  </div>

                  {/* Custom model ID input */}
                  {activeBrowsingProvider?.allowCustom !== false && (
                    <div className="p-2 border-t border-[var(--border-subtle)] flex items-center gap-1.5 bg-[var(--surface)]/30 shrink-0">
                      <input
                        type="text"
                        data-testid={customInputTestId}
                        value={customInput}
                        onChange={(e) => setCustomInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && customInput.trim() && activeBrowsingProvider) {
                            e.preventDefault();
                            void handlePick(activeBrowsingProvider.id, customInput);
                          }
                        }}
                        placeholder={ru ? 'Свой ID модели…' : 'Custom model ID…'}
                        className="flex-1 min-w-0 h-7 px-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[11px] font-mono text-[var(--text)] placeholder-[var(--text-muted)] focus:outline-none focus:border-[var(--border-strong)]"
                      />
                      <button
                        type="button"
                        data-testid={customApplyTestId}
                        disabled={!customInput.trim()}
                        onClick={() =>
                          activeBrowsingProvider && void handlePick(activeBrowsingProvider.id, customInput)
                        }
                        className="h-7 px-2.5 rounded-lg bg-[var(--text)] text-[var(--bg)] text-[11px] font-medium disabled:opacity-35 hover:opacity-90 transition-opacity cursor-pointer"
                      >
                        OK
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
