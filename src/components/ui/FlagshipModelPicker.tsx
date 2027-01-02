// src/components/ui/FlagshipModelPicker.tsx
// Paseo / Codex-style opaque two-pane searchable model & Web AI picker.
// Rendered via React Portal (document.body, z-[9999]) so it can never be trapped
// behind backdrop-blur stacking contexts (e.g. Pop-out PillPanel) or overflow containers.
// Includes 1-click Free & Fast filters for 1000+ model aggregators like OmniRoute.

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Search,
  ChevronDown,
  Check,
  RefreshCw,
  Layers,
  Sparkles,
  SlidersHorizontal,
  Globe,
  Radar,
  Zap,
} from 'lucide-react';
import type { WebAiService, DiscoveredLocalGateway } from '../../services/webAi';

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
  webAiServices?: WebAiService[];
  activeWebAiId?: string | null;
  onSelectWebAi?: (service: WebAiService) => void;
  onDiscoverLocalGateways?: () => Promise<DiscoveredLocalGateway[]>;
  onAttachDiscoveredGateway?: (gw: DiscoveredLocalGateway) => void | Promise<void>;
  onOpenChange?: (open: boolean) => void;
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

export type ModelFilterTab = 'all' | 'free' | 'fast';

/** Detects free-tier / zero-cost models across OmniRoute, OpenRouter, Groq, Cerebras, OpenCode, Ollama. */
export function isFreeModelSlug(slug: string): boolean {
  const s = slug.trim().toLowerCase();
  if (!s) return false;
  return (
    s.includes(':free') ||
    s.includes('-free') ||
    s.includes('/free') ||
    s.startsWith('free/') ||
    s.startsWith('groq/') ||
    s.startsWith('cerebras/') ||
    s.startsWith('sambanova/') ||
    s.startsWith('opencode/') ||
    s.startsWith('ollama/') ||
    s.startsWith('nvidia/') ||
    s.includes('iceman') ||
    s.includes('gemma-4') ||
    s.includes('gemma-3') ||
    s.includes('nemotron') ||
    s.includes('gemini-2.5-flash') ||
    s.includes('gemini-2.0-flash') ||
    s.includes('gemini-3-flash')
  );
}

/** Detects low-latency models best suited for real-time interview coaching. */
export function isFastModelSlug(slug: string): boolean {
  const s = slug.trim().toLowerCase();
  if (!s) return false;
  return (
    s.startsWith('groq/') ||
    s.startsWith('cerebras/') ||
    s.startsWith('sambanova/') ||
    s.includes('flash') ||
    s.includes('lite') ||
    s.includes('mini') ||
    s.includes('haiku') ||
    s.includes('nano') ||
    s.includes('instant') ||
    s.includes('turbo') ||
    s.includes('gemma') ||
    s.includes('nemotron') ||
    s.includes('8b') ||
    s.includes('32b') ||
    s.includes('70b-versatile')
  );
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

const WEB_AI_RAIL_ID = '__web_ai__';
const PAGE_SIZE = 120;

export const FlagshipModelPicker: React.FC<FlagshipModelPickerProps> = ({
  providers,
  selectedProviderId,
  selectedModel,
  onSelectProvider,
  onSelectModel,
  onManageProviders,
  webAiServices,
  activeWebAiId = null,
  onSelectWebAi,
  onDiscoverLocalGateways,
  onAttachDiscoveredGateway,
  onOpenChange,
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
  const [filterTab, setFilterTab] = useState<ModelFilterTab>('all');
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const [browsingProviderId, setBrowsingProviderId] = useState<string>(
    activeWebAiId ? WEB_AI_RAIL_ID : selectedProviderId,
  );
  const [customInput, setCustomInput] = useState('');
  const [scanningLocal, setScanningLocal] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredLocalGateway[] | null>(null);
  const [portalPos, setPortalPos] = useState<{ top: number; left: number; width: number; height: number } | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const hasWebAi = Boolean(webAiServices && webAiServices.length > 0 && onSelectWebAi);

  const effectiveBrowsingId = useMemo(() => {
    if (browsingProviderId === WEB_AI_RAIL_ID && hasWebAi) return WEB_AI_RAIL_ID;
    if (providers.some((p) => p.id === browsingProviderId)) return browsingProviderId;
    if (providers.some((p) => p.id === selectedProviderId)) return selectedProviderId;
    return providers[0]?.id ?? '';
  }, [providers, browsingProviderId, selectedProviderId, hasWebAi]);

  const activeBrowsingProvider = useMemo(
    () =>
      effectiveBrowsingId === WEB_AI_RAIL_ID
        ? undefined
        : providers.find((p) => p.id === effectiveBrowsingId) ?? providers[0],
    [providers, effectiveBrowsingId],
  );

  const setOpenWithNotify = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };

  // Compute viewport-clamped portal coordinates so the popover ALWAYS fits inside
  // both full windows and compact floating pill windows without ever being clipped.
  useLayoutEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const compute = () => {
      const btn = triggerRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const vw = window.innerWidth || 640;
      const vh = window.innerHeight || 460;
      const margin = 8;
      const width = Math.min(504, Math.max(300, vw - margin * 2));
      const maxH = Math.min(392, Math.max(240, vh - margin * 2));

      let left = side === 'right' ? rect.right - width : rect.left;
      if (left + width > vw - margin) left = vw - width - margin;
      if (left < margin) left = margin;

      let top: number;
      if (align === 'up') {
        top = rect.top - maxH - 8;
        if (top < margin) {
          top = Math.min(rect.bottom + 6, Math.max(margin, vh - maxH - margin));
        }
      } else {
        top = rect.bottom + 6;
        if (top + maxH > vh - margin) {
          const above = rect.top - maxH - 6;
          top = above >= margin ? above : Math.max(margin, vh - maxH - margin);
        }
      }

      setPortalPos({ top, left, width, height: maxH });
    };
    compute();
    window.addEventListener('resize', compute);
    window.addEventListener('scroll', compute, true);
    return () => {
      window.removeEventListener('resize', compute);
      window.removeEventListener('scroll', compute, true);
    };
  }, [open, align, side]);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        rootRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
      onOpenChange?.(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        onOpenChange?.(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onOpenChange]);

  const toggleOpen = () => {
    const next = !open;
    setOpenWithNotify(next);
    if (next) {
      setBrowsingProviderId(activeWebAiId && hasWebAi ? WEB_AI_RAIL_ID : selectedProviderId);
      setSearch('');
      setVisibleLimit(PAGE_SIZE);
      setDiscovered(null);
      for (const p of providers) {
        if (p.id === '__default__' && selectedProviderId !== '__default__') continue;
        if (p.onRefresh && p.models.length <= 1 && !p.loading) {
          void p.onRefresh();
        }
      }
      setTimeout(() => searchRef.current?.focus(), 0);
    }
  };

  const trimmedSearch = search.trim().toLowerCase();

  const matchesFilter = (slug: string): boolean => {
    if (filterTab === 'free') return isFreeModelSlug(slug);
    if (filterTab === 'fast') return isFastModelSlug(slug);
    return true;
  };

  const searchResults = useMemo(() => {
    if (!trimmedSearch) return [];
    const hits: Array<
      | { kind: 'model'; providerId: string; providerName: string; model: string }
      | { kind: 'web'; service: WebAiService }
    > = [];
    for (const p of providers) {
      for (const m of p.models) {
        if (filterTab === 'free' && !isFreeModelSlug(m)) continue;
        if (filterTab === 'fast' && !isFastModelSlug(m)) continue;
        const display = formatModelDisplayName(m).toLowerCase();
        if (
          m.toLowerCase().includes(trimmedSearch) ||
          display.includes(trimmedSearch) ||
          p.name.toLowerCase().includes(trimmedSearch)
        ) {
          hits.push({ kind: 'model', providerId: p.id, providerName: p.name, model: m });
        }
      }
    }
    if (webAiServices && onSelectWebAi && filterTab === 'all') {
      for (const s of webAiServices) {
        if (
          s.name.toLowerCase().includes(trimmedSearch) ||
          s.subtitleEn.toLowerCase().includes(trimmedSearch) ||
          s.subtitleRu.toLowerCase().includes(trimmedSearch) ||
          'web ai'.includes(trimmedSearch)
        ) {
          hits.push({ kind: 'web', service: s });
        }
      }
    }
    return hits;
  }, [providers, webAiServices, onSelectWebAi, trimmedSearch, filterTab]);

  const rawProviderModels = useMemo(
    () => activeBrowsingProvider?.models ?? [],
    [activeBrowsingProvider],
  );
  const filteredModels = useMemo(
    () => rawProviderModels.filter((m) => matchesFilter(m)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rawProviderModels, filterTab],
  );
  const freeCountInActive = useMemo(
    () => rawProviderModels.filter((m) => isFreeModelSlug(m)).length,
    [rawProviderModels],
  );
  const fastCountInActive = useMemo(
    () => rawProviderModels.filter((m) => isFastModelSlug(m)).length,
    [rawProviderModels],
  );

  const handlePick = async (providerId: string, model: string) => {
    const clean = model.trim();
    if (!clean) return;
    if (providerId !== selectedProviderId) {
      onSelectProvider(providerId);
    }
    await onSelectModel(providerId, clean);
    setCustomInput('');
    setOpenWithNotify(false);
  };

  const handleScanLocal = async () => {
    if (!onDiscoverLocalGateways || scanningLocal) return;
    setScanningLocal(true);
    try {
      const found = await onDiscoverLocalGateways();
      setDiscovered(found);
    } finally {
      setScanningLocal(false);
    }
  };

  const activeWebService = activeWebAiId
    ? webAiServices?.find((s) => s.id === activeWebAiId)
    : undefined;

  const buttonLabel = activeWebService
    ? `${activeWebService.name} (Web)`
    : selectedModel || (ru ? 'Выбрать модель' : 'Select model');

  const popoverBody = open ? (
    <div
      ref={menuRef}
      data-testid={menuTestId}
      data-no-drag="true"
      onMouseDown={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        top: portalPos ? `${portalPos.top}px` : '48px',
        left: portalPos ? `${portalPos.left}px` : '12px',
        width: portalPos ? `${portalPos.width}px` : 'min(504px, 92vw)',
        height: portalPos ? `${portalPos.height}px` : '380px',
        backgroundColor: '#121318',
        zIndex: 9999,
      }}
      className="flex flex-col rounded-2xl border border-[var(--border-strong)] shadow-[0_24px_72px_rgba(0,0,0,0.92)] overflow-hidden text-xs text-[var(--text)]"
    >
      {/* Top Search Bar + 1-Click Free / Fast Filter Chips */}
      <div
        style={{ backgroundColor: '#16181F' }}
        className="flex items-center gap-2 px-3 h-10 border-b border-[var(--border)] shrink-0"
      >
        <Search size={13} className="text-[var(--text-muted)] shrink-0" />
        <input
          ref={searchRef}
          type="text"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setVisibleLimit(PAGE_SIZE);
          }}
          placeholder={ru ? 'Поиск моделей…' : 'Search models…'}
          className="flex-1 min-w-0 bg-transparent text-xs text-[var(--text)] placeholder-[var(--text-muted)] focus:outline-none"
        />

        {/* Free / Fast filter chips */}
        <div
          data-testid="model-picker-filters"
          className="flex items-center gap-0.5 p-0.5 rounded-lg bg-[#0E0F13] border border-[var(--border)] shrink-0"
        >
          {(
            [
              { id: 'all' as const, label: ru ? 'Все' : 'All' },
              {
                id: 'free' as const,
                label: ru ? 'Бесплатные' : 'Free',
                count: effectiveBrowsingId !== WEB_AI_RAIL_ID ? freeCountInActive : undefined,
              },
              {
                id: 'fast' as const,
                label: ru ? 'Быстрые' : 'Fast',
                count: effectiveBrowsingId !== WEB_AI_RAIL_ID ? fastCountInActive : undefined,
              },
            ] as const
          ).map((f) => {
            const active = filterTab === f.id;
            return (
              <button
                key={f.id}
                type="button"
                data-testid={`model-filter-${f.id}`}
                aria-pressed={active}
                onClick={() => {
                  setFilterTab(f.id);
                  setVisibleLimit(PAGE_SIZE);
                }}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-white text-black'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                }`}
              >
                {f.id === 'fast' && <Zap size={9} className={active ? 'fill-current' : ''} />}
                <span>{f.label}</span>
                {'count' in f && typeof f.count === 'number' && f.count > 0 && (
                  <span className={`font-mono text-[9px] ${active ? 'opacity-75' : 'opacity-60'}`}>
                    {f.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Two-Pane Body */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Left Provider Rail */}
        <div
          style={{ backgroundColor: '#0E0F13' }}
          className="w-[152px] sm:w-[164px] shrink-0 border-r border-[var(--border)] flex flex-col justify-between p-1.5 overflow-y-auto"
        >
          <div className="space-y-0.5">
            {providers.map((p) => {
              const isBrowsing = !trimmedSearch && effectiveBrowsingId === p.id;
              const isSelected = !activeWebAiId && p.id === selectedProviderId;
              const countForTab =
                filterTab === 'free'
                  ? p.models.filter((m) => isFreeModelSlug(m)).length
                  : filterTab === 'fast'
                    ? p.models.filter((m) => isFastModelSlug(m)).length
                    : p.models.length;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setDiscovered(null);
                    setVisibleLimit(PAGE_SIZE);
                    setBrowsingProviderId(p.id);
                    if (p.id !== selectedProviderId) {
                      onSelectProvider(p.id);
                    }
                    if (p.onRefresh && !p.loading) {
                      void p.onRefresh();
                    }
                  }}
                  className={`w-full flex items-center justify-between gap-1.5 px-2 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                    isBrowsing
                      ? 'bg-white/[0.1] text-[var(--text)] font-medium'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/[0.05]'
                  }`}
                >
                  <span className="flex items-center gap-1.5 min-w-0">
                    <Layers size={12} className="shrink-0 opacity-75" />
                    <span className="truncate text-xs">{p.name}</span>
                  </span>
                  <span className="flex items-center gap-1 shrink-0">
                    {p.loading ? (
                      <RefreshCw size={10} className="animate-spin opacity-60" />
                    ) : countForTab > 0 ? (
                      <span className="text-[10px] font-mono text-[var(--text-muted)] opacity-75">
                        {countForTab}
                      </span>
                    ) : null}
                    {isSelected && (
                      <span
                        className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0"
                        aria-hidden="true"
                      />
                    )}
                  </span>
                </button>
              );
            })}

            {hasWebAi && (
              <>
                <div className="my-1.5 border-t border-[var(--border-subtle)]" />
                <button
                  type="button"
                  data-testid="model-picker-web-ai-tab"
                  onClick={() => {
                    setSearch('');
                    setDiscovered(null);
                    setBrowsingProviderId(WEB_AI_RAIL_ID);
                  }}
                  className={`w-full flex items-center justify-between gap-1.5 px-2 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                    !trimmedSearch && effectiveBrowsingId === WEB_AI_RAIL_ID
                      ? 'bg-white/[0.1] text-[var(--text)] font-medium'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/[0.05]'
                  }`}
                >
                  <span className="flex items-center gap-1.5 min-w-0">
                    <Globe size={12} className="shrink-0 opacity-80" />
                    <span className="truncate text-xs">{ru ? 'Веб-подписки' : 'Web AI'}</span>
                  </span>
                  <span className="flex items-center gap-1 shrink-0">
                    <span className="text-[10px] font-mono text-[var(--text-muted)] opacity-75">
                      {webAiServices?.length}
                    </span>
                    {activeWebAiId && (
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                    )}
                  </span>
                </button>
              </>
            )}
          </div>

          <div className="mt-2 pt-2 border-t border-[var(--border-subtle)] space-y-0.5">
            {onDiscoverLocalGateways && (
              <button
                type="button"
                disabled={scanningLocal}
                onClick={() => void handleScanLocal()}
                className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/[0.05] transition-colors cursor-pointer disabled:opacity-40"
              >
                <Radar size={11} className={scanningLocal ? 'animate-spin' : ''} />
                <span className="truncate">
                  {scanningLocal
                    ? (ru ? 'Сканирую…' : 'Scanning…')
                    : (ru ? 'Локальные шлюзы' : 'Local gateways')}
                </span>
              </button>
            )}
            {onManageProviders && (
              <button
                type="button"
                onClick={() => {
                  setOpenWithNotify(false);
                  onManageProviders();
                }}
                className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/[0.05] transition-colors cursor-pointer"
              >
                <SlidersHorizontal size={11} />
                <span className="truncate">{ru ? 'Настроить AI' : 'Manage providers'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Right Pane */}
        <div style={{ backgroundColor: '#121318' }} className="flex-1 min-w-0 flex flex-col overflow-hidden">
          {discovered !== null ? (
            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[var(--text)]">
                  {ru ? 'Локальные агрегаторы' : 'Local AI Gateways'}
                </span>
                <button
                  type="button"
                  onClick={() => setDiscovered(null)}
                  className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
                >
                  {ru ? 'Назад' : 'Back'}
                </button>
              </div>
              {discovered.length === 0 ? (
                <div className="py-6 text-[11px] text-[var(--text-muted)] leading-relaxed">
                  {ru
                    ? 'Локальные шлюзы (CLIProxyAPI :8317, 9Router/OmniRoute :20128, Ollama :11434, LM Studio :1234) сейчас не запущены.'
                    : 'No local gateways detected on ports 20128, 8317, 11434, 1234, 3000, 8080.'}
                </div>
              ) : (
                discovered.map((gw) => (
                  <div
                    key={gw.baseUrl}
                    className="p-2.5 rounded-xl border border-[var(--border)] bg-[#181A22] flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-[var(--text)] truncate">{gw.name}</div>
                      <div className="text-[10px] font-mono text-[var(--text-muted)] truncate">
                        {gw.baseUrl} · {gw.models.length} {ru ? 'мод.' : 'models'}
                      </div>
                    </div>
                    {onAttachDiscoveredGateway && (
                      <button
                        type="button"
                        onClick={async () => {
                          await onAttachDiscoveredGateway(gw);
                          setDiscovered(null);
                          setOpenWithNotify(false);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-[var(--text)] text-[var(--bg)] text-[11px] font-medium shrink-0 cursor-pointer"
                      >
                        {ru ? 'Подключить' : 'Connect'}
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          ) : trimmedSearch ? (
            <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
              {searchResults.length === 0 ? (
                <div className="px-3 py-8 text-center text-[11px] text-[var(--text-muted)]">
                  {ru ? 'Ничего не найдено' : 'No matching models'}
                </div>
              ) : (
                <>
                  {searchResults.slice(0, visibleLimit).map((hit) => {
                    if (hit.kind === 'web') {
                      const active = activeWebAiId === hit.service.id;
                      return (
                        <button
                          key={`web:${hit.service.id}`}
                          type="button"
                          onClick={() => {
                            onSelectWebAi?.(hit.service);
                            setOpenWithNotify(false);
                          }}
                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                            active ? 'bg-white/[0.1] text-[var(--text)]' : 'text-[var(--text)] hover:bg-white/[0.06]'
                          }`}
                        >
                          <div className="min-w-0 flex items-center gap-2">
                            <Globe size={12} className="text-emerald-400 shrink-0" />
                            <span className="text-xs font-medium truncate">{hit.service.name}</span>
                            <span className="text-[10px] text-[var(--text-muted)] truncate">Web AI</span>
                          </div>
                          {active && <Check size={13} className="shrink-0" />}
                        </button>
                      );
                    }
                    const isCurrent =
                      !activeWebAiId && hit.providerId === selectedProviderId && hit.model === selectedModel;
                    const pretty = formatModelDisplayName(hit.model);
                    const free = isFreeModelSlug(hit.model);
                    return (
                      <button
                        key={`${hit.providerId}:${hit.model}`}
                        type="button"
                        data-testid={`model-option-${hit.model}`}
                        onClick={() => void handlePick(hit.providerId, hit.model)}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                          isCurrent
                            ? 'bg-white/[0.1] text-[var(--text)]'
                            : 'text-[var(--text)] hover:bg-white/[0.06]'
                        }`}
                      >
                        <div className="min-w-0 flex items-baseline gap-2">
                          <span className="text-xs font-medium truncate">{pretty}</span>
                          {free && (
                            <span className="text-[9px] font-mono px-1 py-0.2 rounded bg-emerald-500/15 text-emerald-300 shrink-0">
                              FREE
                            </span>
                          )}
                          <span className="text-[10px] font-mono text-[var(--text-muted)] truncate">
                            {hit.providerName} · {hit.model}
                          </span>
                        </div>
                        {isCurrent && <Check size={13} className="shrink-0 text-[var(--text)]" />}
                      </button>
                    );
                  })}
                  {searchResults.length > visibleLimit && (
                    <button
                      type="button"
                      onClick={() => setVisibleLimit((n) => n + PAGE_SIZE)}
                      className="w-full py-2 text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/[0.04] rounded-lg cursor-pointer"
                    >
                      {ru
                        ? `Показать ещё (${searchResults.length - visibleLimit})`
                        : `Show more (${searchResults.length - visibleLimit})`}
                    </button>
                  )}
                </>
              )}
            </div>
          ) : effectiveBrowsingId === WEB_AI_RAIL_ID && hasWebAi ? (
            <div className="flex-1 flex flex-col overflow-hidden">
              <div className="flex items-center justify-between px-3 py-2 border-b border-[var(--border-subtle)] shrink-0">
                <span className="text-xs font-semibold text-[var(--text)]">
                  {ru ? 'Встроенные веб-подписки (внутри чата)' : 'Embedded Web AI (in-chat)'}
                </span>
              </div>
              <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
                {webAiServices?.map((svc) => {
                  const active = activeWebAiId === svc.id;
                  return (
                    <button
                      key={svc.id}
                      type="button"
                      data-testid={`web-ai-option-${svc.id}`}
                      onClick={() => {
                        onSelectWebAi?.(svc);
                        setOpenWithNotify(false);
                      }}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-2.5 rounded-lg text-left transition-colors cursor-pointer ${
                        active
                          ? 'bg-white/[0.1] text-[var(--text)]'
                          : 'text-[var(--text)] hover:bg-white/[0.06]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-xs font-medium">
                          <Globe size={12} className="text-[var(--text-muted)] shrink-0" />
                          <span className="truncate">{svc.name}</span>
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)] mt-0.5 truncate">
                          {ru ? svc.subtitleRu : svc.subtitleEn}
                        </div>
                      </div>
                      {active && <Check size={13} className="shrink-0 text-emerald-400" />}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <>
              {/* Right Pane Header */}
              <div className="flex items-center justify-between px-3 py-2 border-b border-[var(--border-subtle)] shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-xs font-semibold text-[var(--text)] truncate">
                    {activeBrowsingProvider?.name ?? (ru ? 'Модели' : 'Models')}
                  </span>
                  <span className="text-[10px] font-mono text-[var(--text-muted)]">
                    {filteredModels.length}
                    {filterTab !== 'all' ? ` / ${rawProviderModels.length}` : ''}
                  </span>
                </div>
                {activeBrowsingProvider?.onRefresh && (
                  <button
                    type="button"
                    disabled={activeBrowsingProvider.loading}
                    onClick={() => void activeBrowsingProvider.onRefresh?.()}
                    title={ru ? 'Загрузить все модели провайдера' : 'Fetch all models'}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/[0.06] transition-colors cursor-pointer disabled:opacity-40"
                  >
                    <RefreshCw
                      size={11}
                      className={activeBrowsingProvider.loading ? 'animate-spin' : ''}
                    />
                    <span>{ru ? 'Обновить' : 'Refresh'}</span>
                  </button>
                )}
              </div>

              {/* Scrollable Models List */}
              <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
                {activeBrowsingProvider?.loading && rawProviderModels.length <= 1 ? (
                  <div className="px-3 py-8 text-center text-[11px] text-[var(--text-muted)] flex items-center justify-center gap-2">
                    <RefreshCw size={12} className="animate-spin" />
                    <span>{ru ? 'Загружаю все доступные модели…' : 'Fetching all available models…'}</span>
                  </div>
                ) : filteredModels.length === 0 ? (
                  <div className="px-3 py-8 text-center text-[11px] text-[var(--text-muted)] space-y-2">
                    <div>
                      {filterTab !== 'all'
                        ? (ru ? 'Нет моделей под этот фильтр у провайдера.' : 'No models match this filter for this provider.')
                        : (ru ? 'Модели не получены — нажмите «Обновить» или введите ID ниже.' : 'No models returned — click Refresh or enter a model ID below.')}
                    </div>
                    {filterTab !== 'all' ? (
                      <button
                        type="button"
                        onClick={() => setFilterTab('all')}
                        className="px-2.5 py-1 rounded-md bg-white/[0.08] text-[var(--text)] hover:bg-white/[0.14] cursor-pointer"
                      >
                        {ru ? 'Показать все модели' : 'Show all models'}
                      </button>
                    ) : onManageProviders ? (
                      <button
                        type="button"
                        onClick={() => {
                          setOpenWithNotify(false);
                          onManageProviders();
                        }}
                        className="px-2.5 py-1 rounded-md bg-white/[0.08] text-[var(--text)] hover:bg-white/[0.14] cursor-pointer"
                      >
                        {ru ? 'Подключить CLI / Web2API' : 'Configure CLI / Web2API'}
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <>
                    {filteredModels.slice(0, visibleLimit).map((model) => {
                      const isCurrent =
                        !activeWebAiId &&
                        activeBrowsingProvider?.id === selectedProviderId &&
                        model === selectedModel;
                      const pretty = formatModelDisplayName(model);
                      const showSlug = pretty.toLowerCase() !== model.toLowerCase();
                      const free = isFreeModelSlug(model);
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
                              ? 'bg-white/[0.1] text-[var(--text)]'
                              : 'text-[var(--text)] hover:bg-white/[0.06]'
                          }`}
                        >
                          <div className="min-w-0 flex items-baseline gap-2">
                            <span className="text-xs font-medium truncate">{pretty}</span>
                            {free && filterTab !== 'free' && (
                              <span className="text-[9px] font-mono px-1 rounded bg-emerald-500/15 text-emerald-300 shrink-0">
                                FREE
                              </span>
                            )}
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
                    {filteredModels.length > visibleLimit && (
                      <button
                        type="button"
                        onClick={() => setVisibleLimit((n) => n + PAGE_SIZE)}
                        className="w-full py-2 text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/[0.04] rounded-lg cursor-pointer"
                      >
                        {ru
                          ? `Показать ещё (${filteredModels.length - visibleLimit})`
                          : `Show more (${filteredModels.length - visibleLimit})`}
                      </button>
                    )}
                  </>
                )}

                {error && (
                  <div className="mx-1.5 my-1 px-2 py-1.5 rounded-lg text-[10px] text-[var(--danger-text)] bg-[var(--danger-soft)]">
                    {error}
                  </div>
                )}
              </div>

              {/* Custom model ID input */}
              {activeBrowsingProvider?.allowCustom !== false && (
                <div
                  style={{ backgroundColor: '#0E0F13' }}
                  className="p-2 border-t border-[var(--border)] flex items-center gap-1.5 shrink-0"
                >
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
                    className="flex-1 min-w-0 h-7 px-2 rounded-lg border border-[var(--border)] bg-[#16181F] text-[11px] font-mono text-[var(--text)] placeholder-[var(--text-muted)] focus:outline-none focus:border-[var(--border-strong)]"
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
  ) : null;

  return (
    <div
      ref={rootRef}
      className="relative"
      data-no-drag="true"
      onMouseDown={(e) => e.stopPropagation()}
    >
      <button
        ref={triggerRef}
        type="button"
        data-testid={buttonTestId}
        onClick={toggleOpen}
        title={ru ? 'Выбрать провайдера, модель или Web AI' : 'Select provider, model, or Web AI'}
        className={`inline-flex items-center gap-1.5 rounded-lg border border-transparent hover:border-[var(--border)] bg-transparent hover:bg-[var(--surface-hover)] text-[var(--text)] transition-colors cursor-pointer ${
          compact
            ? 'h-7 px-2 text-[11px] max-w-[150px]'
            : 'h-7 px-2 text-xs max-w-[220px]'
        }`}
      >
        {activeWebService ? (
          <Globe size={compact ? 11 : 12} className="text-emerald-400 shrink-0" />
        ) : (
          <Sparkles size={compact ? 11 : 12} className="text-[var(--text-muted)] shrink-0" />
        )}
        <span className="truncate font-medium">{buttonLabel}</span>
        <ChevronDown size={11} className="text-[var(--text-muted)] shrink-0 opacity-75" />
      </button>

      {popoverBody && typeof document !== 'undefined'
        ? createPortal(popoverBody, document.body)
        : popoverBody}
    </div>
  );
};
