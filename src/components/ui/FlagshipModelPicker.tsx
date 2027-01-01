// src/components/ui/FlagshipModelPicker.tsx
// Paseo / Codex-style opaque two-pane searchable model & Web AI picker.
// Eagerly fetches all connected providers' models and supports hybrid Web AI + local gateway discovery.

import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  const [browsingProviderId, setBrowsingProviderId] = useState<string>(
    activeWebAiId ? WEB_AI_RAIL_ID : selectedProviderId,
  );
  const [customInput, setCustomInput] = useState('');
  const [scanningLocal, setScanningLocal] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredLocalGateway[] | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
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

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        onOpenChange?.(false);
      }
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
      setDiscovered(null);
      // Eagerly fetch connected custom providers' catalogs in parallel so every model is immediately searchable.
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

  const searchResults = useMemo(() => {
    if (!trimmedSearch) return [];
    const hits: Array<
      | { kind: 'model'; providerId: string; providerName: string; model: string }
      | { kind: 'web'; service: WebAiService }
    > = [];
    for (const p of providers) {
      for (const m of p.models) {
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
    if (webAiServices && onSelectWebAi) {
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
  }, [providers, webAiServices, onSelectWebAi, trimmedSearch]);

  const currentModels = activeBrowsingProvider?.models ?? [];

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
        title={ru ? 'Выбрать провайдера, модель или Web AI' : 'Select provider, model, or Web AI'}
        className={`inline-flex items-center gap-1.5 rounded-lg border border-transparent hover:border-[var(--border)] bg-transparent hover:bg-[var(--surface-hover)] text-[var(--text)] transition-colors cursor-pointer ${
          compact
            ? 'h-7 px-2 text-[11px] max-w-[140px]'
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

      {open && (
        <div
          data-testid={menuTestId}
          style={{ backgroundColor: '#121318' }}
          className={`absolute ${menuPositionClass} w-[500px] max-w-[92vw] rounded-2xl border border-[var(--border-strong)] shadow-[0_24px_72px_rgba(0,0,0,0.85)] overflow-hidden z-[140] text-xs`}
        >
          {/* Top Search Bar */}
          <div
            style={{ backgroundColor: '#16181F' }}
            className="flex items-center gap-2 px-3 h-10 border-b border-[var(--border)]"
          >
            <Search size={13} className="text-[var(--text-muted)] shrink-0" />
            <input
              ref={searchRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={ru ? 'Поиск по всем моделям и Web AI…' : 'Search all models & Web AI…'}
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
          <div className="flex h-[340px]">
            {/* Left Provider Rail */}
            <div
              style={{ backgroundColor: '#0E0F13' }}
              className="w-[164px] shrink-0 border-r border-[var(--border)] flex flex-col justify-between p-1.5 overflow-y-auto"
            >
              <div className="space-y-0.5">
                {providers.map((p) => {
                  const isBrowsing = !trimmedSearch && effectiveBrowsingId === p.id;
                  const isSelected = !activeWebAiId && p.id === selectedProviderId;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setSearch('');
                        setDiscovered(null);
                        setBrowsingProviderId(p.id);
                        if (p.id !== selectedProviderId) {
                          onSelectProvider(p.id);
                        }
                        if (p.onRefresh && !p.loading) {
                          void p.onRefresh();
                        }
                      }}
                      className={`w-full flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                        isBrowsing
                          ? 'bg-white/[0.1] text-[var(--text)] font-medium'
                          : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/[0.05]'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <Layers size={12} className="shrink-0 opacity-75" />
                        <span className="truncate text-xs">{p.name}</span>
                      </span>
                      <span className="flex items-center gap-1 shrink-0">
                        {p.loading ? (
                          <RefreshCw size={10} className="animate-spin opacity-60" />
                        ) : p.models.length > 0 ? (
                          <span className="text-[10px] font-mono text-[var(--text-muted)] opacity-75">
                            {p.models.length}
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
                      className={`w-full flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                        !trimmedSearch && effectiveBrowsingId === WEB_AI_RAIL_ID
                          ? 'bg-white/[0.1] text-[var(--text)] font-medium'
                          : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/[0.05]'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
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
                    className="w-full flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/[0.05] transition-colors cursor-pointer disabled:opacity-40"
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
                    className="w-full flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/[0.05] transition-colors cursor-pointer"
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
                    searchResults.map((hit) => {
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
                              <span className="text-[10px] text-[var(--text-muted)] truncate">
                                Web AI
                              </span>
                            </div>
                            {active && <Check size={13} className="shrink-0" />}
                          </button>
                        );
                      }
                      const isCurrent =
                        !activeWebAiId && hit.providerId === selectedProviderId && hit.model === selectedModel;
                      const pretty = formatModelDisplayName(hit.model);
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
                            <span className="text-[10px] font-mono text-[var(--text-muted)] truncate">
                              {hit.providerName} · {hit.model}
                            </span>
                          </div>
                          {isCurrent && <Check size={13} className="shrink-0 text-[var(--text)]" />}
                        </button>
                      );
                    })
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
                        {currentModels.length}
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

                  {/* Full Scrollable Models List (no artificially hidden models) */}
                  <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
                    {activeBrowsingProvider?.loading && currentModels.length <= 1 ? (
                      <div className="px-3 py-8 text-center text-[11px] text-[var(--text-muted)] flex items-center justify-center gap-2">
                        <RefreshCw size={12} className="animate-spin" />
                        <span>{ru ? 'Загружаю все доступные модели…' : 'Fetching all available models…'}</span>
                      </div>
                    ) : currentModels.length === 0 ? (
                      <div className="px-3 py-8 text-center text-[11px] text-[var(--text-muted)]">
                        {ru
                          ? 'Модели не получены — нажмите «Обновить» или введите ID ниже.'
                          : 'No models returned — click Refresh or enter a model ID below.'}
                      </div>
                    ) : (
                      currentModels.map((model) => {
                        const isCurrent =
                          !activeWebAiId &&
                          activeBrowsingProvider?.id === selectedProviderId &&
                          model === selectedModel;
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
                                ? 'bg-white/[0.1] text-[var(--text)]'
                                : 'text-[var(--text)] hover:bg-white/[0.06]'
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
                      })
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
      )}
    </div>
  );
};
