import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './platform';

export interface ModelLatency {
  id: string;
  latencyMs: number | null;
  samples: number;
  error?: string | null;
}

export const MODEL_PROBE_LIMIT = 24;

const normalized = (models: string[]) =>
  Array.from(new Set(models.map((model) => model.trim()).filter((model) => model.length > 0)));

export function buildModelLatencies(models: string[]): ModelLatency[] {
  return normalized(models).map((id) => ({ id, latencyMs: null, samples: 0 }));
}

export function pickBenchmarkModels(
  models: string[],
  selected: string,
  limit = MODEL_PROBE_LIMIT,
): string[] {
  const priority = (model: string, index: number) => {
    if (model === selected) return 0;
    if (/:free$/i.test(model)) return 1;
    if (/^auto(?:[:/]|$)/i.test(model)) return 2;
    return 3 + index / 10000;
  };
  return normalized(models)
    .map((model, index) => ({ model, score: priority(model, index) }))
    .sort((a, b) => a.score - b.score || a.model.localeCompare(b.model))
    .slice(0, limit)
    .map(({ model }) => model);
}

export function mergeModelLatencies(
  models: ModelLatency[],
  probed: ModelLatency[],
): ModelLatency[] {
  const measured = new Map(probed.map((item) => [item.id, item]));
  return models.map((model) => measured.get(model.id) ?? model);
}

async function probeModels(args: Record<string, unknown>): Promise<ModelLatency[]> {
  if (!isTauri()) return [];
  const result = await invoke<ModelLatency[]>('ai_probe_models', args);
  return Array.isArray(result) ? result : [];
}

export function probeProviderModels(
  providerId: string,
  models: string[],
  samples = 2,
): Promise<ModelLatency[]> {
  return probeModels({ baseUrl: '', providerId, models, samples });
}

export function probeBaseModels(
  baseUrl: string,
  models: string[],
  samples = 2,
): Promise<ModelLatency[]> {
  return probeModels({ baseUrl, models, samples });
}

export type SpeedFilter = 'all' | 'measured' | 'fast';

export function filterAndSortModels(
  models: ModelLatency[],
  query: string,
  filter: SpeedFilter,
  sort: 'fastest' | 'name',
): ModelLatency[] {
  const needle = query.trim().toLowerCase();
  return models
    .filter((model) => !needle || model.id.toLowerCase().includes(needle))
    .filter((model) => {
      if (filter === 'measured') return model.latencyMs !== null;
      if (filter === 'fast') return model.latencyMs !== null && model.latencyMs <= 1000;
      return true;
    })
    .sort((a, b) => {
      if (sort === 'name') return a.id.localeCompare(b.id);
      const aMeasured = a.latencyMs !== null;
      const bMeasured = b.latencyMs !== null;
      if (aMeasured !== bMeasured) return aMeasured ? -1 : 1;
      if (aMeasured && bMeasured && a.latencyMs !== b.latencyMs) {
        return (a.latencyMs ?? 0) - (b.latencyMs ?? 0);
      }
      return a.id.localeCompare(b.id);
    });
}
