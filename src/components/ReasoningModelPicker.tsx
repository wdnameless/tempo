import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Brain, RefreshCw } from 'lucide-react';
import { AIGateway } from '../services/aiGateway';
import { getPref, subscribePrefs } from '../services/settings';
import { DEFAULT_AI_SETTINGS } from '../services/store';
import { REASONING_MODEL_OPTIONS } from '../services/userRules';

export interface ReasoningModelPickerProps {
  value: string;
  onChange: (model: string) => void;
  testId?: string;
}

function providerUrl() {
  return getPref<string>('tempo_ai_base_url', '').trim() || DEFAULT_AI_SETTINGS.baseUrl;
}

// Module-level cache keyed by provider baseUrl so remounts don't flicker or spam /models.
const modelCache = new Map<string, string[]>();

export function resetReasoningModelCacheForTesting(): void {
  modelCache.clear();
}

export function ReasoningModelPicker(props: ReasoningModelPickerProps) {
  const baseUrl = useSyncExternalStore(subscribePrefs, providerUrl);
  return <ProviderModels key={baseUrl} baseUrl={baseUrl} {...props} />;
}

function ProviderModels({
  baseUrl,
  value,
  onChange,
  testId = 'live-reasoning-model-select',
}: ReasoningModelPickerProps & { baseUrl: string }) {
  const [models, setModels] = useState(() => modelCache.get(baseUrl));
  const [refreshCount, setRefreshCount] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (!refreshCount && modelCache.has(baseUrl)) return;
    let active = true;
    void AIGateway.listModels(baseUrl).then((list) => {
      if (!active) return;
      if (list?.length) modelCache.set(baseUrl, list);
      else modelCache.delete(baseUrl);
      setModels(list ?? []);
      setRefreshing(false);
    });
    return () => {
      active = false;
    };
  }, [baseUrl, refreshCount]);

  const source = models?.length ? 'provider' : 'preset';
  const options = useMemo(
    () => models?.length ? models.map((id) => ({ id, label: id })) : REASONING_MODEL_OPTIONS,
    [models],
  );
  const savedOnly = value && !options.some((opt) => opt.id === value);

  return (
    <div
      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-1.5 py-0.5"
      data-testid={`${testId}-wrap`}
      data-source={source}
    >
      <Brain className="w-3 h-3 text-[var(--accent)] shrink-0" />
      <select
        data-testid={testId}
        aria-label="Модель рассуждения"
        title={
          source === 'provider'
            ? `Модели провайдера (${models?.length})`
            : 'Модель рассуждения (пресеты)'
        }
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{ backgroundColor: 'var(--elevated)', color: 'var(--text)' }}
        className="max-w-36 text-[11px] font-mono py-0.5 cursor-pointer truncate focus:outline-none"
      >
        {savedOnly && <option value={value}>{value} (сохранена)</option>}
        {options.map((opt) => (
          <option
            key={opt.id}
            value={opt.id}
            style={{ backgroundColor: 'var(--surface)', color: 'var(--text)' }}
          >
            {opt.label}
          </option>
        ))}
      </select>
      <button
        type="button"
        data-testid={`${testId}-refresh`}
        onClick={() => {
          setRefreshing(true);
          setRefreshCount((n) => n + 1);
        }}
        disabled={!models || refreshing}
        title="Обновить список моделей рассуждения"
        aria-label="Обновить список моделей рассуждения"
        className="p-0.5 rounded text-[var(--text-faint)] hover:text-[var(--text)] disabled:opacity-40 transition-colors cursor-pointer shrink-0"
      >
        <RefreshCw className={`w-3 h-3 ${refreshing ? 'animate-spin' : ''}`} />
      </button>
    </div>
  );
}
