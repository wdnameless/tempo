// src/components/interview/InterviewModelPicker.tsx
// Unified Paseo-style two-pane model & provider picker for InterviewView and PillBar.
// Defaults to the user's connected custom providers (OmniRoute, TaskFit, OpenCode, etc.)
// and eagerly fetches their full model catalogs.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  useProviders,
  useAIProvider,
  listProviderModels,
} from '../../services/providers';
import { coachPreference, coachRoute, freeRouter, gemma } from '../../services/interview/coach';
import { FlagshipModelPicker, type ModelPickerProvider } from '../ui/FlagshipModelPicker';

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

const BUILTIN_ID = '__builtin__';

export const InterviewModelPicker: React.FC<InterviewModelPickerProps> = ({ ru, compact = false }) => {
  const { profiles } = useProviders();
  const chatProvider = useAIProvider();
  const [stored, setStored] = useState<string>(readStoredCoachModel);
  const [catalog, setCatalog] = useState<Record<string, string[]>>({});
  const [loadingIds, setLoadingIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const onChanged = () => setStored(readStoredCoachModel());
    window.addEventListener(COACH_MODEL_CHANGED_EVENT, onChanged);
    window.addEventListener('storage', onChanged);
    return () => {
      window.removeEventListener(COACH_MODEL_CHANGED_EVENT, onChanged);
      window.removeEventListener('storage', onChanged);
    };
  }, []);

  const loadModels = useCallback(async (profileId: string) => {
    setLoadingIds((prev) => ({ ...prev, [profileId]: true }));
    try {
      const models = await listProviderModels(profileId);
      setCatalog((prev) => ({
        ...prev,
        [profileId]: Array.isArray(models) ? models.filter((m) => typeof m === 'string' && m.trim()) : [],
      }));
    } catch {
      setCatalog((prev) => ({ ...prev, [profileId]: prev[profileId] ?? [] }));
    } finally {
      setLoadingIds((prev) => ({ ...prev, [profileId]: false }));
    }
  }, []);

  // Pre-fetch ALL connected providers' models once profiles are available
  useEffect(() => {
    if (profiles.length === 0) return;
    let active = true;
    for (const p of profiles) {
      void listProviderModels(p.id)
        .then((models) => {
          if (!active) return;
          const clean = Array.isArray(models) ? models.filter((m) => typeof m === 'string' && m.trim()) : [];
          if (clean.length > 0) {
            setCatalog((prev) => ({ ...prev, [p.id]: clean }));
          }
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [profiles]);

  const route = coachRoute(stored);

  const pickerProviders: ModelPickerProvider[] = useMemo(() => {
    const customList: ModelPickerProvider[] = profiles.map((p) => {
      const models = Array.from(
        new Set([
          ...(p.model ? [p.model] : []),
          ...(route.providerId === p.id && route.model ? [route.model] : []),
          ...(catalog[p.id] ?? []),
        ]),
      );
      return {
        id: p.id,
        name: p.name,
        models,
        allowCustom: true,
        loading: Boolean(loadingIds[p.id]),
        onRefresh: () => loadModels(p.id),
      };
    });

    customList.push({
      id: BUILTIN_ID,
      name: ru ? 'Встроенные' : 'Built-in',
      models: [freeRouter, gemma],
      allowCustom: false,
    });

    return customList;
  }, [profiles, route.providerId, route.model, catalog, loadingIds, ru, loadModels]);

  // Prefer the user's connected custom provider over Built-in whenever no explicit override was set
  const defaultCustom = chatProvider ?? profiles[0];
  const selectedProviderId = route.providerId
    ? route.providerId
    : stored === freeRouter || stored === gemma
      ? BUILTIN_ID
      : defaultCustom?.id ?? BUILTIN_ID;

  const selectedModel = (() => {
    if (route.providerId) return route.model || profiles.find((p) => p.id === route.providerId)?.model || '';
    if (stored === freeRouter) return freeRouter;
    if (stored === gemma) return gemma;
    if (defaultCustom?.model) return defaultCustom.model;
    return freeRouter;
  })();

  const handleSelectModel = (providerId: string, model: string) => {
    if (providerId === BUILTIN_ID) {
      writeStoredCoachModel(model);
      setStored(model);
      return;
    }
    const nextVal = `profile:${providerId}:${model}`;
    writeStoredCoachModel(nextVal);
    setStored(nextVal);
  };

  const handleSelectProvider = (providerId: string) => {
    if (providerId === BUILTIN_ID) return;
    const target = profiles.find((p) => p.id === providerId);
    if (target && target.model) {
      const nextVal = `profile:${target.id}:${target.model}`;
      writeStoredCoachModel(nextVal);
      setStored(nextVal);
    }
  };

  return (
    <FlagshipModelPicker
      providers={pickerProviders}
      selectedProviderId={selectedProviderId}
      selectedModel={selectedModel}
      onSelectProvider={handleSelectProvider}
      onSelectModel={handleSelectModel}
      ru={ru}
      compact={compact}
      align="down"
      side="right"
      buttonTestId="interview-model-picker-btn"
      menuTestId="interview-model-picker-menu"
      customInputTestId="interview-custom-model-input"
      customApplyTestId="interview-custom-model-apply"
    />
  );
};
