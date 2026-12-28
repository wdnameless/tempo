import { useMemo, useState } from 'react';
import { Gauge, Search, Zap } from 'lucide-react';
import { Badge, Button, Input, Select } from './ui';
import {
  filterAndSortModels,
  type ModelLatency,
  type SpeedFilter,
} from '../services/modelSpeed';

export interface ModelPickerProps {
  ru: boolean;
  models: ModelLatency[];
  value: string;
  onChange: (id: string) => void;
  totalCount?: number;
  probing?: boolean;
  testIdSelect?: string;
  label?: string;
}

function latencyTone(ms: number | null): 'success' | 'warning' | 'danger' | 'neutral' {
  if (ms === null) return 'neutral';
  if (ms <= 1000) return 'success';
  if (ms <= 3000) return 'warning';
  return 'danger';
}

function formatLatency(ms: number | null): string {
  return ms === null ? '—' : `${ms} мс`;
}

export function ModelPicker({
  ru,
  models,
  value,
  onChange,
  totalCount = models.length,
  probing = false,
  testIdSelect = 'ai-model-select',
  label,
}: ModelPickerProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SpeedFilter>('all');
  const [sort, setSort] = useState<'fastest' | 'name'>('fastest');
  const measuredCount = models.filter((model) => model.latencyMs !== null).length;
  const fastest = useMemo(
    () =>
      models
        .filter((model) => model.latencyMs !== null)
        .sort((a, b) => (a.latencyMs ?? Number.MAX_SAFE_INTEGER) - (b.latencyMs ?? Number.MAX_SAFE_INTEGER))[0],
    [models],
  );
  const listed = useMemo(
    () => filterAndSortModels(models, query, filter, sort),
    [models, query, filter, sort],
  );
  const options = value && !listed.some((model) => model.id === value)
    ? [{ id: value, latencyMs: models.find((model) => model.id === value)?.latencyMs ?? null, samples: 0 }, ...listed]
    : listed;
  const L = (ruText: string, enText: string) => (ru ? ruText : enText);

  return (
    <div
      data-testid="model-picker"
      className="space-y-3 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-meta font-medium text-[var(--text-secondary)]">
          <Gauge size={14} className="text-[var(--accent)]" aria-hidden="true" />
          <span>{L('Каталог моделей', 'Model catalog')}</span>
          <Badge tone="neutral">{totalCount}</Badge>
        </div>
        <span className="text-meta text-[var(--text-muted)]" data-testid="model-latency-summary">
          {probing
            ? L('Замеряю первый отклик…', 'Measuring first response…')
            : L(
                `Замерено ${measuredCount} из ${totalCount} · среднее по 2 запросам`,
                `Measured ${measuredCount} of ${totalCount} · average of 2 requests`,
              )}
        </span>
      </div>

      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(140px,auto)_minmax(140px,auto)]">
        <div className="relative min-w-0">
          <Search
            size={14}
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
          />
          <Input
            aria-label={L('Поиск модели', 'Search model')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={L('Найти модель…', 'Find a model…')}
            className="pl-8"
          />
        </div>
        <Select
          aria-label={L('Фильтр по отклику', 'Filter by latency')}
          value={filter}
          onChange={(event) => setFilter(event.target.value as SpeedFilter)}
        >
          <option value="all">{L('Все скорости', 'All speeds')}</option>
          <option value="fast">{L('Быстрые ≤ 1000 мс', 'Fast ≤ 1000 ms')}</option>
          <option value="measured">{L('Только замеренные', 'Measured only')}</option>
        </Select>
        <Select
          aria-label={L('Сортировка моделей', 'Sort models')}
          value={sort}
          onChange={(event) => setSort(event.target.value as 'fastest' | 'name')}
        >
          <option value="fastest">{L('Сначала быстрые', 'Fastest first')}</option>
          <option value="name">{L('По имени', 'By name')}</option>
        </Select>
      </div>

      <label className="block space-y-1">
        <span className="text-meta font-medium text-[var(--text-secondary)]">
          {label ?? L('Модель', 'Model')}
        </span>
        <Select
          data-testid={testIdSelect}
          aria-label={label ?? L('Модель', 'Model')}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        >
          {!value && <option value="">{L('Выберите модель', 'Select a model')}</option>}
          {options.map((model) => (
            <option key={model.id} value={model.id}>
              {model.id} · {formatLatency(model.latencyMs)}
              {model.id === fastest?.id ? L(' · самая быстрая', ' · fastest') : ''}
            </option>
          ))}
        </Select>
      </label>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-meta text-[var(--text-muted)]">
          <Zap size={13} aria-hidden="true" className="shrink-0 text-[var(--warning)]" />
          {fastest ? (
            <span className="truncate">
              {L('Быстрейшая:', 'Fastest:')}{' '}
              <span className="font-medium text-[var(--text)]">{fastest.id}</span>{' '}
              <Badge tone={latencyTone(fastest.latencyMs)}>{formatLatency(fastest.latencyMs)}</Badge>
            </span>
          ) : (
            <span>{L('Замеры ещё не готовы', 'Measurements are not ready yet')}</span>
          )}
        </div>
        <Button
          size="sm"
          variant="secondary"
          data-testid="pick-fastest-model"
          disabled={!fastest || fastest.id === value}
          onClick={() => fastest && onChange(fastest.id)}
        >
          {L('Выбрать быстрейшую', 'Pick fastest')}
        </Button>
      </div>
    </div>
  );
}
