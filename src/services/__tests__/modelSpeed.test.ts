import { describe, expect, it } from 'vitest';
import {
  buildModelLatencies,
  filterAndSortModels,
  mergeModelLatencies,
  pickBenchmarkModels,
  type ModelLatency,
} from '../modelSpeed';

const models: ModelLatency[] = [
  { id: 'slow/model', latencyMs: 2400, samples: 2 },
  { id: 'fast/model', latencyMs: 420, samples: 2 },
  { id: 'medium/model', latencyMs: 900, samples: 2 },
  { id: 'unmeasured/model', latencyMs: null, samples: 0, error: 'probe_failed' },
];

describe('modelSpeed', () => {
  it('prioritizes the selected model, free models and auto aliases within the probe limit', () => {
    const catalog = Array.from({ length: 30 }, (_, index) => `vendor/model-${index}`);
    catalog.push('openrouter/free-model:free', 'auto:chat', 'selected/model');
    const picked = pickBenchmarkModels(catalog, 'selected/model');
    expect(picked).toHaveLength(24);
    expect(picked.slice(0, 3)).toEqual([
      'selected/model',
      'openrouter/free-model:free',
      'auto:chat',
    ]);
  });

  it('merges measured latencies by id and keeps the original order', () => {
    const base = buildModelLatencies(['a', 'b', 'a']);
    expect(base.map((model) => model.id)).toEqual(['a', 'b']);
    const merged = mergeModelLatencies(base, [
      { id: 'b', latencyMs: 610, samples: 2 },
      { id: 'a', latencyMs: null, samples: 0, error: 'http_502' },
    ]);
    expect(merged).toEqual([
      { id: 'a', latencyMs: null, samples: 0, error: 'http_502' },
      { id: 'b', latencyMs: 610, samples: 2 },
    ]);
  });

  it('filters by measured latency and sorts fastest first', () => {
    expect(filterAndSortModels(models, '', 'all', 'fastest').map((model) => model.id)).toEqual([
      'fast/model',
      'medium/model',
      'slow/model',
      'unmeasured/model',
    ]);
    expect(filterAndSortModels(models, '', 'fast', 'fastest').map((model) => model.id)).toEqual([
      'fast/model',
      'medium/model',
    ]);
    expect(filterAndSortModels(models, 'model', 'measured', 'name').map((model) => model.id)).toEqual([
      'fast/model',
      'medium/model',
      'slow/model',
    ]);
    expect(filterAndSortModels(models, 'MEASURED', 'all', 'fastest').map((model) => model.id)).toEqual([
      'unmeasured/model',
    ]);
  });
});
