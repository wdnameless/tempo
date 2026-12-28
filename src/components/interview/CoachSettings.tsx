import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '../../services/platform';
import { Button, Input, Select } from '../ui';
import { freeRouter, gemma } from '../../services/interview/coach';

interface Props {
  ru: boolean;
  model: string;
  onChange: (model: string) => void;
  onReady?: (ready: boolean) => void;
}

export function CoachSettings({ ru, model, onChange, onReady }: Props) {
  const [configured, setConfigured] = useState(false);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(() => isTauri() && Boolean(model));
  const [failed, setFailed] = useState(false);
  const enabled = Boolean(model);
  useEffect(() => {
    if (!isTauri() || !enabled) return;
    let mounted = true;
    void invoke<boolean>('interview_coach_configured').then((saved) => {
      if (!mounted) return;
      setConfigured(saved);
      onReady?.(saved);
    }).catch(() => { if (mounted) setFailed(true); }).finally(() => { if (mounted) setBusy(false); });
    return () => { mounted = false; };
  }, [onReady, enabled]);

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
        <Select disabled={busy} value={model} onChange={(event) => {
          if (!enabled && isTauri()) setBusy(true);
          onChange(event.target.value);
        }}>
          {!onReady && <option value="">{ru ? 'Основная модель Tempo' : 'Default Tempo model'}</option>}
          <option value={gemma}>Gemma 4 26B A4B · OpenRouter Free</option>
          <option value={freeRouter}>{ru ? 'Автовыбор · OpenRouter Free' : 'Auto · OpenRouter Free'}</option>
        </Select>
      </label>
      {model && <>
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
