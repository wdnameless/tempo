// src/components/interview/InterviewModelPicker.tsx
// Minimalist inline model & provider picker for InterviewView and PillBar.

import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Check, RefreshCw } from 'lucide-react';
import {
  useProviders,
  useAIProvider,
  listProviderModels,
  type ProviderProfile,
} from '../../services/providers';
import { coachPreference, coachRoute, freeRouter, gemma } from '../../services/interview/coach';

export const COACH_MODEL_CHANGED_EVENT = 'tempo:coach-model-changed';

function readStoredCoachModel(): string {
  if (typeof localStorage === 'undefined') return '';
  return localStorage.getItem(coachPreference) ?? '';
}

function writeStoredCoachModel(val: string): void {
  if (typeof localStorage !== 'undefined') {
    if (val) localStorage.setItem(coachPreference, val);
    else localStorage.removeItem(coachPreference);
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(COACH_MODEL_CHANGED_EVENT, { detail: val }));
  }
}

export interface InterviewModelPickerProps {
  ru: boolean;
  compact?: boolean;
}

export const InterviewModelPicker: React.FC<InterviewModelPickerProps> = ({ ru, compact = false }) => {
  const { profiles } = useProviders();
  const chatProvider = useAIProvider();
  const [stored, setStored] = useState<string>(readStoredCoachModel);
  const [open, setOpen] = useState(false);
  const [catalog, setCatalog] = useState<Record<string, string[]>>({});
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [customInput, setCustomInput] = useState('');
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onChanged = () => setStored(readStoredCoachModel());
    window.addEventListener(COACH_MODEL_CHANGED_EVENT, onChanged);
    window.addEventListener('storage', onChanged);
    return () => {
      window.removeEventListener(COACH_MODEL_CHANGED_EVENT, onChanged);
      window.removeEventListener('storage', onChanged);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, [open]);

  const route = coachRoute(stored);
  const activeProfile: ProviderProfile | undefined = route.providerId
    ? profiles.find((p) => p.id === route.providerId)
    : !stored
      ? chatProvider
      : undefined;

  const displayLabel = (() => {
    if (route.providerId && activeProfile) {
      return route.model || activeProfile.model;
    }
    if (stored === freeRouter) return 'OpenRouter Free';
    if (stored === gemma) return 'Gemma 4 Free';
    if (chatProvider) return chatProvider.model || chatProvider.name;
    return ru ? 'Модель' : 'Model';
  })();

  const loadModels = async (profileId: string) => {
    setLoadingId(profileId);
    try {
      const models = await listProviderModels(profileId);
      setCatalog((prev) => ({
        ...prev,
        [profileId]: Array.isArray(models) ? models.filter((m) => typeof m === 'string' && m.trim()) : [],
      }));
    } catch {
      setCatalog((prev) => ({ ...prev, [profileId]: prev[profileId] ?? [] }));
    } finally {
      setLoadingId(null);
    }
  };

  const toggleOpen = () => {
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        const idToLoad = activeProfile?.id ?? profiles[0]?.id;
        if (idToLoad && !catalog[idToLoad] && loadingId !== idToLoad) {
          void loadModels(idToLoad);
        }
      }
      return next;
    });
  };

  const selectValue = (val: string) => {
    writeStoredCoachModel(val);
    setStored(val);
    setOpen(false);
  };

  const targetProfileForCustom = activeProfile ?? profiles[0];
  const modelsForActive = targetProfileForCustom
    ? Array.from(
        new Set([
          ...(targetProfileForCustom.model ? [targetProfileForCustom.model] : []),
          ...(route.providerId === targetProfileForCustom.id && route.model ? [route.model] : []),
          ...(catalog[targetProfileForCustom.id] ?? []),
        ]),
      )
    : [];

  return (
    <div ref={wrapRef} className="relative" data-no-drag="true" onMouseDown={(e) => e.stopPropagation()}>
      <button
        type="button"
        data-testid="interview-model-picker-btn"
        onClick={toggleOpen}
        title={ru ? 'Выбрать провайдера и модель для ответов' : 'Choose model for interview answers'}
        className={`flex items-center gap-1.5 border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)] text-[var(--text)] transition-colors cursor-pointer ${
          compact
            ? 'h-7 px-2 rounded-md text-[11px] max-w-[130px]'
            : 'h-8 px-2.5 rounded-lg text-xs max-w-[180px]'
        }`}
      >
        <span className="font-mono truncate">{displayLabel}</span>
        <ChevronDown size={11} className="text-[var(--text-muted)] shrink-0" />
      </button>

      {open && (
        <div
          data-testid="interview-model-picker-menu"
          className="absolute right-0 top-full mt-1.5 w-64 rounded-xl border border-[var(--border)] bg-[var(--card)] shadow-xl p-2 z-50 text-xs space-y-2"
        >
          {/* Saved custom providers */}
          {profiles.length > 0 && (
            <div className="space-y-1">
              <div className="flex items-center justify-between px-1.5">
                <span className="text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  {ru ? 'Провайдеры' : 'Providers'}
                </span>
                {targetProfileForCustom && (
                  <button
                    type="button"
                    disabled={loadingId === targetProfileForCustom.id}
                    onClick={() => void loadModels(targetProfileForCustom.id)}
                    className="inline-flex items-center gap-1 text-[10px] text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer disabled:opacity-40"
                  >
                    <RefreshCw size={10} className={loadingId === targetProfileForCustom.id ? 'animate-spin' : ''} />
                    <span>{ru ? 'Список' : 'Fetch'}</span>
                  </button>
                )}
              </div>

              <div className="flex flex-wrap gap-1 px-1">
                {profiles.map((p) => {
                  const isSel = activeProfile?.id === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => selectValue(`profile:${p.id}:${p.model}`)}
                      className={`px-2 py-1 rounded-md text-[11px] font-medium border transition-colors cursor-pointer ${
                        isSel
                          ? 'bg-[var(--text)] text-[var(--bg)] border-transparent'
                          : 'bg-[var(--surface)] text-[var(--text-muted)] border-[var(--border)] hover:text-[var(--text)]'
                      }`}
                    >
                      {p.name}
                    </button>
                  );
                })}
              </div>

              {targetProfileForCustom && modelsForActive.length > 0 && (
                <div className="max-h-36 overflow-y-auto space-y-0.5 pt-1">
                  {modelsForActive.map((m) => {
                    const isCurrent =
                      activeProfile?.id === targetProfileForCustom.id &&
                      (route.model || activeProfile.model) === m;
                    return (
                      <button
                        key={m}
                        type="button"
                        onClick={() => selectValue(`profile:${targetProfileForCustom.id}:${m}`)}
                        className={`w-full flex items-center justify-between px-2 py-1.5 rounded-lg font-mono text-[11px] text-left transition-colors cursor-pointer ${
                          isCurrent
                            ? 'bg-[var(--surface-active)] text-[var(--text)] font-medium'
                            : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface)]'
                        }`}
                      >
                        <span className="truncate">{m}</span>
                        {isCurrent && <Check size={12} className="shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              )}

              {targetProfileForCustom && (
                <div className="flex items-center gap-1 pt-1">
                  <input
                    type="text"
                    value={customInput}
                    onChange={(e) => setCustomInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && customInput.trim()) {
                        e.preventDefault();
                        selectValue(`profile:${targetProfileForCustom.id}:${customInput.trim()}`);
                        setCustomInput('');
                      }
                    }}
                    placeholder={ru ? 'Свой ID модели…' : 'Custom model ID…'}
                    className="flex-1 min-w-0 h-7 px-2 rounded-md border border-[var(--border)] bg-[var(--surface)] text-[11px] font-mono text-[var(--text)] placeholder-[var(--text-muted)] focus:outline-none focus:border-[var(--border-strong)]"
                  />
                  <button
                    type="button"
                    disabled={!customInput.trim()}
                    onClick={() => {
                      if (!customInput.trim()) return;
                      selectValue(`profile:${targetProfileForCustom.id}:${customInput.trim()}`);
                      setCustomInput('');
                    }}
                    className="h-7 px-2 rounded-md bg-[var(--text)] text-[var(--bg)] text-[11px] font-medium disabled:opacity-40 cursor-pointer"
                  >
                    OK
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Built-in fallbacks */}
          <div className="pt-1.5 border-t border-[var(--border-subtle)] space-y-0.5">
            <button
              type="button"
              onClick={() => selectValue('')}
              className={`w-full flex items-center justify-between px-2 py-1.5 rounded-lg text-[11px] text-left transition-colors cursor-pointer ${
                !stored
                  ? 'bg-[var(--surface-active)] text-[var(--text)] font-medium'
                  : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface)]'
              }`}
            >
              <span>{ru ? 'Основная модель чата' : 'Default chat model'}</span>
              {!stored && <Check size={12} />}
            </button>
            <button
              type="button"
              onClick={() => selectValue(freeRouter)}
              className={`w-full flex items-center justify-between px-2 py-1.5 rounded-lg text-[11px] text-left transition-colors cursor-pointer ${
                stored === freeRouter
                  ? 'bg-[var(--surface-active)] text-[var(--text)] font-medium'
                  : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface)]'
              }`}
            >
              <span>OpenRouter Free</span>
              {stored === freeRouter && <Check size={12} />}
            </button>
            <button
              type="button"
              onClick={() => selectValue(gemma)}
              className={`w-full flex items-center justify-between px-2 py-1.5 rounded-lg text-[11px] text-left transition-colors cursor-pointer ${
                stored === gemma
                  ? 'bg-[var(--surface-active)] text-[var(--text)] font-medium'
                  : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface)]'
              }`}
            >
              <span>Gemma 4 26B Free</span>
              {stored === gemma && <Check size={12} />}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
