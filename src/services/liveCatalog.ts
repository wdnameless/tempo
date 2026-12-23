// src/services/liveCatalog.ts
// Shared model/voice catalog helpers and hooks for Settings + LiveVoicePanel.
//
// Models come only from the fetched Live catalog (never a hardcoded list).
// Voices are model-specific:
//  - extended:   Gemini Live 1 / Gemini 4 Live (2,000+ prebuilt voices from
//                `GET /v1beta/voices?type=prebuilt`), static official 30-voice
//                fallback identified with `source: 'static', fallback: true`;
//  - duplex:     Gemini Live Duplex 1 preset voices from the same catalog,
//                fallback is the documented default voice `Fola`;
//  - standard:   the official static 30 prebuilt voices (authoritative for
//                snapshot models such as gemini-3.8-live / 3.1-flash-live).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  LiveVoice,
  type LiveModelOption,
  type LiveVoiceOption,
} from './liveVoice';
import { LIVE_VOICES } from './liveSettings';

export type { LiveModelOption, LiveVoiceOption };

export type LiveCatalogSource = 'live' | 'static';
export type LiveVoiceCatalogKind = 'extended' | 'duplex' | 'standard';

export interface VoiceCatalogResolution {
  voices: LiveVoiceOption[];
  source: LiveCatalogSource | null;
  fallback: boolean;
}

/** Documented default voice for Gemini Live Duplex 1 when the catalog is unavailable. */
export const DEFAULT_DUPLEX_VOICE = 'Fola';

export function normalizeLiveModelId(modelId: string): string {
  return (modelId ?? '').trim().replace(/^models\//, '');
}

/**
 * Classifies which voice library a Live model accepts. Unknown/future ids
 * default to the conservative standard library; only documented families get
 * the extended catalog.
 */
export function voiceCatalogKindForModel(modelId: string): LiveVoiceCatalogKind {
  const id = normalizeLiveModelId(modelId).toLowerCase();
  if (!id) return 'standard';
  if (id.includes('duplex')) return 'duplex';
  if (/^gemini-live-\d+/.test(id) || /^gemini-4-live(-|$)/.test(id)) {
    return 'extended';
  }
  return 'standard';
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function sanitizeVoiceOptions(list: unknown): LiveVoiceOption[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: LiveVoiceOption[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const raw = entry as Partial<LiveVoiceOption>;
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const displayName =
      typeof raw.displayName === 'string' && raw.displayName.trim()
        ? raw.displayName.trim()
        : id;
    const description =
      typeof raw.description === 'string' && raw.description.trim()
        ? raw.description.trim()
        : undefined;
    out.push({ id, displayName, ...(description ? { description } : {}) });
  }
  return out;
}

/** Authoritative static voice list for a model (also used as identified fallback). */
export function staticVoicesForModel(modelId: string): LiveVoiceOption[] {
  const kind = voiceCatalogKindForModel(modelId);
  if (kind === 'duplex') {
    return [{ id: DEFAULT_DUPLEX_VOICE, displayName: DEFAULT_DUPLEX_VOICE }];
  }
  return LIVE_VOICES.map((id) => ({ id, displayName: id }));
}

/**
 * Resolves the voice choices for a model from the fetched prebuilt catalog.
 * `liveVoices === null` means no live result has arrived yet; `liveFailed`
 * means the fetch failed. Fallback results are always flagged (`fallback: true`).
 */
export function voicesForModel(
  modelId: string,
  liveVoices: readonly LiveVoiceOption[] | null,
  liveFailed: boolean,
): VoiceCatalogResolution {
  const kind = voiceCatalogKindForModel(modelId);
  if (kind === 'standard') {
    return { voices: staticVoicesForModel(modelId), source: 'static', fallback: false };
  }
  const live = liveVoices ? sanitizeVoiceOptions(liveVoices) : null;
  if (live && live.length > 0) {
    return { voices: live, source: 'live', fallback: false };
  }
  if (liveFailed || live !== null) {
    return { voices: staticVoicesForModel(modelId), source: 'static', fallback: true };
  }
  return { voices: [], source: null, fallback: false };
}

/** Finds a voice option in a catalog, preferring exact id match then case-insensitive match. */
export function findVoiceInCatalog(
  voices: readonly LiveVoiceOption[],
  voice: string,
): LiveVoiceOption | undefined {
  const id = (voice ?? '').trim();
  if (!id) return undefined;
  const exact = voices.find((v) => v.id === id);
  if (exact) return exact;
  const lower = id.toLowerCase();
  return voices.find((v) => v.id.toLowerCase() === lower);
}

/** Whether a saved voice is present in the model's current catalog. */
export function isSavedVoiceValid(
  modelId: string,
  voice: string,
  voices: readonly LiveVoiceOption[],
): boolean {
  const id = (voice ?? '').trim();
  if (!id) return false;
  const list = voices.length > 0 ? voices : staticVoicesForModel(modelId);
  return Boolean(findVoiceInCatalog(list, id));
}

export interface LiveModelsState {
  models: LiveModelOption[];
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  source: 'live' | null;
  refresh: (force?: boolean) => void;
}

export function useLiveModels(): LiveModelsState {
  const [models, setModels] = useState<LiveModelOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState<'live' | null>(null);
  const requestRef = useRef(0);

  const startFetch = useCallback((force: boolean) => {
    const request = ++requestRef.current;
    const fetcher =
      typeof LiveVoice.listModels === 'function'
        ? LiveVoice.listModels
        : () => Promise.reject(new Error('model_catalog_unavailable'));
    fetcher(force)
      .then((fetched) => {
        if (requestRef.current !== request) return;
        const clean = Array.isArray(fetched)
          ? fetched.filter((m) => m && typeof m.id === 'string' && m.id.trim().length > 0)
          : [];
        setModels(clean);
        setError(null);
        setSource('live');
      })
      .catch((err: unknown) => {
        if (requestRef.current !== request) return;
        setError(errorMessage(err));
      })
      .finally(() => {
        if (requestRef.current !== request) return;
        setLoading(false);
        setRefreshing(false);
      });
  }, []);

  useEffect(() => {
    startFetch(false);
    return () => {
      requestRef.current += 1;
    };
  }, [startFetch]);

  const refresh = useCallback(
    (force = true) => {
      setRefreshing(true);
      startFetch(force);
    },
    [startFetch],
  );

  return { models, loading, refreshing, error, source, refresh };
}

export interface LiveVoicesState {
  voices: LiveVoiceOption[];
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  source: LiveCatalogSource | null;
  fallback: boolean;
  refresh: (force?: boolean) => void;
}

interface LiveVoicesSnapshot {
  live: LiveVoiceOption[] | null;
  error: string | null;
  loaded: boolean;
}

export function useLiveVoices(modelId: string): LiveVoicesState {
  const kind = voiceCatalogKindForModel(modelId);
  const needsLive = kind !== 'standard';
  const [snapshot, setSnapshot] = useState<{ kind: LiveVoiceCatalogKind; snap: LiveVoicesSnapshot } | null>(
    null,
  );
  const [refreshing, setRefreshing] = useState<{ kind: LiveVoiceCatalogKind; active: boolean } | null>(
    null,
  );
  const requestRef = useRef(0);

  const startFetch = useCallback(
    (force: boolean) => {
      const request = ++requestRef.current;
      const fetcher =
        typeof LiveVoice.listVoices === 'function'
          ? LiveVoice.listVoices
          : () => Promise.reject(new Error('voice_catalog_unavailable'));
      fetcher(force)
        .then((fetched) => {
          if (requestRef.current !== request) return;
          setSnapshot({
            kind,
            snap: { live: sanitizeVoiceOptions(fetched), error: null, loaded: true },
          });
        })
        .catch((err: unknown) => {
          if (requestRef.current !== request) return;
          setSnapshot((prev) => {
            const prior = prev && prev.kind === kind ? prev.snap : null;
            return {
              kind,
              snap: {
                live: prior?.live ?? null,
                error: errorMessage(err),
                loaded: true,
              },
            };
          });
        })
        .finally(() => {
          if (requestRef.current !== request) return;
          setRefreshing({ kind, active: false });
        });
    },
    [kind],
  );

  useEffect(() => {
    if (!needsLive) return undefined;
    startFetch(false);
    return () => {
      requestRef.current += 1;
    };
  }, [needsLive, startFetch]);

  const refresh = useCallback(
    (force = true) => {
      if (!needsLive) return;
      setRefreshing({ kind, active: true });
      startFetch(force);
    },
    [kind, needsLive, startFetch],
  );

  const current: LiveVoicesSnapshot =
    snapshot && snapshot.kind === kind
      ? snapshot.snap
      : { live: null, error: null, loaded: !needsLive };
  const effectiveError = needsLive ? current.error : null;
  const liveVoices = needsLive ? current.live : null;
  const resolution = useMemo(
    () => voicesForModel(modelId, liveVoices, effectiveError !== null),
    [modelId, liveVoices, effectiveError],
  );
  const isRefreshing =
    needsLive && refreshing !== null && refreshing.kind === kind && refreshing.active;

  return {
    voices: resolution.voices,
    loading: needsLive && !current.loaded,
    refreshing: isRefreshing,
    error: effectiveError,
    source: resolution.source,
    fallback: resolution.fallback,
    refresh,
  };
}

export interface LiveCatalogState {
  models: LiveModelOption[];
  voices: LiveVoiceOption[];
  modelsLoading: boolean;
  modelsRefreshing: boolean;
  voicesLoading: boolean;
  voicesRefreshing: boolean;
  modelsError: string | null;
  voicesError: string | null;
  modelsSource: 'live' | null;
  voicesSource: LiveCatalogSource | null;
  voicesFallback: boolean;
  refreshModels: (force?: boolean) => void;
  refreshVoices: (force?: boolean) => void;
}

/** Combined model + (model-specific) voice catalog for one surface. */
export function useLiveCatalog(modelId: string): LiveCatalogState {
  const models = useLiveModels();
  const voices = useLiveVoices(modelId);
  return {
    models: models.models,
    voices: voices.voices,
    modelsLoading: models.loading,
    modelsRefreshing: models.refreshing,
    voicesLoading: voices.loading,
    voicesRefreshing: voices.refreshing,
    modelsError: models.error,
    voicesError: voices.error,
    modelsSource: models.source,
    voicesSource: voices.source,
    voicesFallback: voices.fallback,
    refreshModels: models.refresh,
    refreshVoices: voices.refresh,
  };
}
