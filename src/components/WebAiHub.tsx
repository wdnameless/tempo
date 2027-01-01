// src/components/WebAiHub.tsx
// Minimalist Hub for launching the user's own Web AI subscriptions (Gemini Pro,
// ChatGPT Plus, Claude Pro, Perplexity, Custom) inside persistent native Tempo windows.

import React, { useEffect, useState } from 'react';
import { ExternalLink, Globe, Pin, Plus, Trash2, X } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '../services/platform';
import { I18nService } from '../services/i18n';

interface WebAiApp {
  id: string;
  name: string;
  url: string;
  subtitleRu: string;
  subtitleEn: string;
  custom?: boolean;
}

const DEFAULT_WEB_APPS: WebAiApp[] = [
  {
    id: 'gemini',
    name: 'Gemini',
    url: 'https://gemini.google.com/app',
    subtitleRu: 'Gemini Pro · Deep Research · Gems',
    subtitleEn: 'Gemini Pro · Deep Research · Gems',
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    url: 'https://chatgpt.com',
    subtitleRu: 'ChatGPT Plus · Search · Canvas',
    subtitleEn: 'ChatGPT Plus · Search · Canvas',
  },
  {
    id: 'claude',
    name: 'Claude',
    url: 'https://claude.ai/new',
    subtitleRu: 'Claude Pro · Artifacts · Projects',
    subtitleEn: 'Claude Pro · Artifacts · Projects',
  },
  {
    id: 'perplexity',
    name: 'Perplexity',
    url: 'https://www.perplexity.ai',
    subtitleRu: 'Pro Search · Исследования',
    subtitleEn: 'Pro Search · Research',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    url: 'https://chat.deepseek.com',
    subtitleRu: 'DeepSeek V3 / R1',
    subtitleEn: 'DeepSeek V3 / R1',
  },
  {
    id: 'notebooklm',
    name: 'NotebookLM',
    url: 'https://notebooklm.google.com',
    subtitleRu: 'Анализ источников и видео',
    subtitleEn: 'Sources & Audio Overviews',
  },
];

const CUSTOM_KEY = 'tempo_web_ai_custom_v1';

function loadCustomApps(): WebAiApp[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CUSTOM_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export const WebAiHub: React.FC = () => {
  const ru = I18nService.getLang() === 'ru';
  const [customApps, setCustomApps] = useState<WebAiApp[]>(loadCustomApps);
  const [openIds, setOpenIds] = useState<string[]>([]);
  const [pinOnTop, setPinOnTop] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [error, setError] = useState<string | null>(null);

  const refreshOpen = async () => {
    if (!isTauri()) return;
    try {
      const list = await invoke<string[]>('web_ai_list_open');
      setOpenIds(Array.isArray(list) ? list : []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void invoke<string[]>('web_ai_list_open')
      .then((list) => {
        if (active && Array.isArray(list)) setOpenIds(list);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const allApps = [...DEFAULT_WEB_APPS, ...customApps];

  const handleOpen = async (app: WebAiApp) => {
    setError(null);
    if (!isTauri()) {
      window.open(app.url, '_blank', 'noopener,noreferrer');
      return;
    }
    try {
      await invoke('web_ai_open', {
        id: app.id,
        title: `${app.name} — Tempo`,
        url: app.url,
        alwaysOnTop: pinOnTop,
      });
      await refreshOpen();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleClose = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (!isTauri()) return;
    try {
      await invoke('web_ai_close', { id });
      await refreshOpen();
    } catch {
      // ignore
    }
  };

  const handleAddCustom = (e: React.FormEvent) => {
    e.preventDefault();
    const name = newName.trim();
    let url = newUrl.trim();
    if (!name || !url) return;
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
    const item: WebAiApp = {
      id: `custom-${Date.now()}`,
      name,
      url,
      subtitleRu: url.replace(/^https?:\/\//, ''),
      subtitleEn: url.replace(/^https?:\/\//, ''),
      custom: true,
    };
    const next = [...customApps, item];
    setCustomApps(next);
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(next));
    setNewName('');
    setNewUrl('');
    setAdding(false);
  };

  const handleRemoveCustom = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    const next = customApps.filter((a) => a.id !== id);
    setCustomApps(next);
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(next));
  };

  return (
    <div
      data-testid="web-ai-hub"
      className="flex-1 min-h-0 overflow-y-auto px-6 py-8 bg-[var(--bg)] text-[var(--text)]"
    >
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-[var(--text)]">
              {ru ? 'Веб-подписки AI' : 'Web AI Subscriptions'}
            </h2>
            <p className="mt-1 text-xs text-[var(--text-muted)] leading-relaxed max-w-xl">
              {ru
                ? 'Используйте свои подписки Gemini Pro, ChatGPT и Claude прямо внутри Tempo. Авторизация сохраняется в локальном профиле окна — безопасно и без риска блокировки аккаунта.'
                : 'Use your Gemini Pro, ChatGPT, and Claude subscriptions inside native Tempo windows. Official sign-in persists in a local profile — safe and account-friendly.'}
            </p>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPinOnTop((v) => !v)}
              aria-pressed={pinOnTop}
              className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs border transition-colors cursor-pointer ${
                pinOnTop
                  ? 'bg-[var(--surface-active)] text-[var(--text)] border-[var(--border-strong)]'
                  : 'bg-transparent text-[var(--text-muted)] border-[var(--border)] hover:text-[var(--text)]'
              }`}
            >
              <Pin size={12} />
              <span>{ru ? 'Поверх окон' : 'Pin on top'}</span>
            </button>
            <button
              type="button"
              onClick={() => setAdding((v) => !v)}
              className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium bg-[var(--text)] text-[var(--bg)] hover:opacity-90 transition-opacity cursor-pointer"
            >
              <Plus size={12} />
              <span>{ru ? 'Добавить' : 'Add'}</span>
            </button>
          </div>
        </div>

        {adding && (
          <form
            onSubmit={handleAddCustom}
            className="flex items-center gap-2 p-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] flex-wrap"
          >
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder={ru ? 'Название (например, Grok)' : 'Name (e.g. Grok)'}
              className="h-8 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-xs text-[var(--text)] placeholder-[var(--text-muted)] focus:outline-none focus:border-[var(--border-strong)] w-40"
            />
            <input
              type="text"
              value={newUrl}
              onChange={(e) => setNewUrl(e.target.value)}
              placeholder="https://..."
              className="flex-1 min-w-[180px] h-8 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-xs font-mono text-[var(--text)] placeholder-[var(--text-muted)] focus:outline-none focus:border-[var(--border-strong)]"
            />
            <button
              type="submit"
              className="h-8 px-3 rounded-lg bg-[var(--text)] text-[var(--bg)] text-xs font-medium cursor-pointer"
            >
              {ru ? 'Сохранить' : 'Save'}
            </button>
          </form>
        )}

        {error && (
          <div className="px-3 py-2 rounded-lg bg-[var(--danger-soft)] border border-[var(--danger-border)] text-xs text-[var(--danger-text)]">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {allApps.map((app) => {
            const isOpen = openIds.includes(app.id);
            return (
              <div
                key={app.id}
                role="button"
                tabIndex={0}
                data-testid={`web-ai-card-${app.id}`}
                onClick={() => void handleOpen(app)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    void handleOpen(app);
                  }
                }}
                className="group relative flex flex-col justify-between p-4 rounded-xl border border-[var(--border)] bg-[var(--surface)]/50 hover:bg-[var(--surface)] hover:border-[var(--border-strong)] transition-colors cursor-pointer min-h-[104px]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Globe size={14} className="text-[var(--text-muted)] shrink-0" />
                    <span className="text-sm font-medium text-[var(--text)] truncate">
                      {app.name}
                    </span>
                    {isOpen && (
                      <span
                        className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0"
                        title={ru ? 'Открыто' : 'Open'}
                      />
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {isOpen && (
                      <button
                        type="button"
                        onClick={(e) => void handleClose(e, app.id)}
                        title={ru ? 'Закрыть окно' : 'Close window'}
                        className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)] cursor-pointer"
                      >
                        <X size={12} />
                      </button>
                    )}
                    {app.custom && (
                      <button
                        type="button"
                        onClick={(e) => handleRemoveCustom(e, app.id)}
                        title={ru ? 'Удалить' : 'Remove'}
                        className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--danger-text)] hover:bg-[var(--surface-hover)] cursor-pointer"
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                    <ExternalLink
                      size={12}
                      className="text-[var(--text-muted)] opacity-50 group-hover:opacity-100 transition-opacity"
                    />
                  </div>
                </div>
                <p className="mt-3 text-[11px] text-[var(--text-muted)] truncate">
                  {ru ? app.subtitleRu : app.subtitleEn}
                </p>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
