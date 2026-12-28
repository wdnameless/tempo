import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '../../services/platform';
import { Button, Input, Select } from '../ui';
import { coachRoute, freeRouter, gemma } from '../../services/interview/coach';
import { ProviderEditor } from '../ProviderEditor';
import { useProviders, type ProviderProfile } from '../../services/providers';

interface Props {
  ru: boolean;
  model: string;
  onChange: (model: string) => void;
  onReady?: (ready: boolean) => void;
}

export function CoachSettings({ ru, model, onChange, onReady }: Props) {
  const { profiles } = useProviders();
  const route = coachRoute(model);
  const selected = profiles.find((p) => p.id === route.providerId);
  const builtin = Boolean(model && !route.providerId);
  const [configured, setConfigured] = useState(false);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!isTauri() || !builtin) return;
    let mounted = true;
    void invoke<boolean>('interview_coach_configured').then((saved) => {
      if (!mounted) return;
      setConfigured(saved);
      onReady?.(saved);
    }).catch(() => { if (mounted) setFailed(true); });
    return () => { mounted = false; };
  }, [onReady, builtin]);

  useEffect(() => {
    if (route.providerId) onReady?.(Boolean(selected && route.model.trim() && route.model.trim().toLowerCase() !== 'auto'));
  }, [selected, route.providerId, route.model, onReady]);

  const choose = (profile: ProviderProfile | null) => {
    setKey('');
    setFailed(false);
    onReady?.(Boolean(profile));
    onChange(profile ? `profile:${profile.id}:${profile.model}` : onReady ? freeRouter : '');
  };

  const save = async (value: string) => {
    setBusy(true);
    setFailed(false);
    try {
      await invoke('interview_coach_set_key', { key: value });
      setKey('');
      setConfigured(Boolean(value));
      onReady?.(Boolean(value));
      if (!value && !onReady) onChange('');
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <label className="block space-y-1.5">
        <span className="text-body font-medium">{ru ? 'Модель подсказок' : 'Hint model'}</span>
        <Select disabled={busy} value={route.providerId ?? model} onChange={(event) => {
          const value = event.target.value;
          const profile = profiles.find((p) => p.id === value);
          if (profile) choose(profile);
          else {
            setKey('');
            setFailed(false);
            if (!builtin) onReady?.(false);
            onChange(value);
          }
        }}>
          {!onReady && <option value="">{ru ? 'Основная модель Tempo' : 'Default Tempo model'}</option>}
          <option value={freeRouter}>{ru ? 'Автовыбор · OpenRouter Free' : 'Auto · OpenRouter Free'}</option>
          <option value={gemma}>Gemma 4 26B A4B · OpenRouter Free</option>
          {route.providerId && !selected && <option disabled value={route.providerId}>{ru ? 'Профиль недоступен' : 'Profile unavailable'}</option>}
          {profiles.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.id === selected?.id ? route.model : p.model}</option>)}
        </Select>
      </label>
      {selected && <label className="block space-y-1.5">
        <span className="text-meta text-[var(--text-secondary)]">{ru ? 'Модель только для интервью' : 'Interview model override'}</span>
        <Input value={route.model} onChange={(e) => onChange(`profile:${selected.id}:${e.target.value}`)} />
        {route.model.trim().toLowerCase() === 'auto' && <span role="alert">{ru ? 'Укажите конкретную модель или маршрут auto:chat.' : 'Enter a specific model or auto:chat.'}</span>}
      </label>}
      <ProviderEditor ru={ru} selectedId={selected?.id ?? ''} onSelect={choose} />
      {builtin && <>
        <div className="flex items-center justify-between gap-3 text-meta">
          <span>{configured ? (ru ? 'Ключ OpenRouter сохранён' : 'OpenRouter key saved') : 'openrouter.ai/keys'}</span>
          {configured && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save('')}>{ru ? 'Удалить ключ' : 'Remove key'}</Button>}
        </div>
        {!configured && <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); if (key.trim() && !busy) void save(key.trim()); }}>
          <Input className="min-w-0 flex-1" type="password" autoComplete="off" placeholder={ru ? 'Ключ OpenRouter' : 'OpenRouter key'} aria-label="OpenRouter API key" value={key} disabled={busy || !isTauri()} onChange={(e) => setKey(e.target.value)} />
          <Button type="submit" variant="secondary" disabled={busy || !key.trim()}>{ru ? 'Сохранить' : 'Save'}</Button>
        </form>}
        {failed && <p role="alert" className="text-meta text-[var(--danger-text)]">{ru ? 'Не удалось открыть хранилище ключей.' : 'Could not access credential storage.'}</p>}
      </>}
    </div>
  );
}
