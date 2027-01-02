// src/components/WebChatsPane.tsx
// Clean, full-height Ferdium/Station-style Web AI tab (Gemini, ChatGPT, Claude, Perplexity, DeepSeek)
// with persistent WebView2 sessions and ZERO duplicate composer underneath.

import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, Globe, Plus, RefreshCw, X } from 'lucide-react';
import {
  addCustomWebAiService,
  embedHideAllWebAi,
  embedReloadWebAi,
  embedShowWebAi,
  embedUpdateWebAiBounds,
  loadWebAiServices,
  openWebAiPopout,
  removeCustomWebAiService,
  type WebAiService,
} from '../services/webAi';

interface WebChatsPaneProps {
  active: boolean;
  ru: boolean;
}

const ACTIVE_SERVICE_KEY = 'tempo_web_chats_active_id_v1';

export const WebChatsPane: React.FC<WebChatsPaneProps> = ({ active, ru }) => {
  const [services, setServices] = useState<WebAiService[]>(loadWebAiServices);
  const [activeId, setActiveId] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(ACTIVE_SERVICE_KEY);
      if (saved) return saved;
    } catch {
      // ignore
    }
    return 'gemini';
  });
  const [addingCustom, setAddingCustom] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customUrl, setCustomUrl] = useState('');

  const hostRef = useRef<HTMLDivElement | null>(null);
  const activeService = services.find((s) => s.id === activeId) ?? services[0];

  const handleSelectService = (id: string) => {
    setActiveId(id);
    setAddingCustom(false);
    try {
      localStorage.setItem(ACTIVE_SERVICE_KEY, id);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (!active || addingCustom || !activeService) {
      void embedHideAllWebAi();
      return;
    }
    const host = hostRef.current;
    if (!host) return;

    const syncBounds = (initial: boolean) => {
      const rect = host.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 40) return;
      const box = { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
      if (initial) {
        void embedShowWebAi(activeService.id, activeService.url, box).catch(() => {});
      } else {
        void embedUpdateWebAiBounds(activeService.id, box).catch(() => {});
      }
    };

    const rafId = window.requestAnimationFrame(() => syncBounds(true));
    const onResize = () => syncBounds(false);
    window.addEventListener('resize', onResize);

    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => syncBounds(false));
      observer.observe(host);
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
      observer?.disconnect();
    };
  }, [active, addingCustom, activeService]);

  useEffect(() => {
    return () => {
      void embedHideAllWebAi();
    };
  }, []);

  const handleAddCustom = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customName.trim() || !customUrl.trim()) return;
    const next = addCustomWebAiService(customName, customUrl);
    setServices(next);
    const created = next[next.length - 1];
    if (created) handleSelectService(created.id);
    setCustomName('');
    setCustomUrl('');
    setAddingCustom(false);
  };

  const handleRemoveCustom = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const next = removeCustomWebAiService(id);
    setServices(next);
    if (activeId === id && next[0]) {
      handleSelectService(next[0].id);
    }
  };

  return (
    <div
      data-testid="web-chats-pane"
      className="flex h-full min-h-0 w-full flex-col bg-[var(--bg)] overflow-hidden"
    >
      {/* Ultra-minimal top service switcher bar (36px) */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg)] px-3">
        <div className="flex items-center gap-1 overflow-x-auto scrollbar-none min-w-0">
          {services.map((svc) => {
            const isSelected = activeService?.id === svc.id && !addingCustom;
            return (
              <div
                key={svc.id}
                role="tab"
                tabIndex={0}
                aria-selected={isSelected}
                data-testid={`web-chat-tab-${svc.id}`}
                onClick={() => handleSelectService(svc.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleSelectService(svc.id);
                  }
                }}
                className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors cursor-pointer shrink-0 select-none ${
                  isSelected
                    ? 'bg-white/[0.11] font-medium text-[var(--text)]'
                    : 'text-[var(--text-muted)] hover:bg-white/[0.05] hover:text-[var(--text)]'
                }`}
              >
                <span>{svc.name}</span>
                {svc.custom && (
                  <button
                    type="button"
                    onClick={(e) => handleRemoveCustom(svc.id, e)}
                    aria-label={ru ? `Удалить ${svc.name}` : `Remove ${svc.name}`}
                    className="rounded p-0.5 text-[var(--text-muted)] hover:text-rose-400"
                  >
                    <X size={10} />
                  </button>
                )}
              </div>
            );
          })}
          <button
            type="button"
            data-testid="web-chat-add-btn"
            onClick={() => setAddingCustom((v) => !v)}
            title={ru ? 'Добавить свой веб-чат (Grok, Qwen, Kimi…)' : 'Add custom web AI'}
            className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors cursor-pointer shrink-0 ${
              addingCustom
                ? 'bg-white/[0.12] text-[var(--text)]'
                : 'text-[var(--text-muted)] hover:bg-white/[0.05] hover:text-[var(--text)]'
            }`}
          >
            <Plus size={13} />
          </button>
        </div>

        {activeService && !addingCustom && (
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => void embedReloadWebAi(activeService.id)}
              title={ru ? 'Обновить страницу' : 'Reload page'}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-white/[0.06] hover:text-[var(--text)] cursor-pointer"
            >
              <RefreshCw size={12} />
            </button>
            <button
              type="button"
              onClick={() => void openWebAiPopout(activeService)}
              title={ru ? 'Открыть в отдельном окне' : 'Open in separate window'}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-white/[0.06] hover:text-[var(--text)] cursor-pointer"
            >
              <ExternalLink size={12} />
            </button>
          </div>
        )}
      </div>

      {/* Full-height live WebView viewport (or inline Add Custom form) */}
      {addingCustom ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <form
            onSubmit={handleAddCustom}
            className="w-full max-w-md space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5"
          >
            <div className="text-sm font-semibold text-[var(--text)]">
              {ru ? 'Добавить веб-чат' : 'Add web AI service'}
            </div>
            <p className="text-xs text-[var(--text-muted)]">
              {ru
                ? 'Сессия и вход сохранятся локально в профиле Tempo.'
                : 'Your sign-in session persists locally in Tempo.'}
            </p>
            <input
              type="text"
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              placeholder={ru ? 'Название (напр. Grok, Qwen, Kimi)' : 'Name (e.g. Grok, Qwen, Kimi)'}
              className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-3 text-xs text-[var(--text)] outline-none focus:border-[var(--accent)]"
            />
            <input
              type="text"
              value={customUrl}
              onChange={(e) => setCustomUrl(e.target.value)}
              placeholder="https://grok.com"
              className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-3 font-mono text-xs text-[var(--text)] outline-none focus:border-[var(--accent)]"
            />
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setAddingCustom(false)}
                className="h-8 rounded-lg border border-[var(--border)] px-3 text-xs text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
              >
                {ru ? 'Отмена' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={!customName.trim() || !customUrl.trim()}
                className="h-8 rounded-lg bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--accent-fg)] disabled:opacity-40 cursor-pointer"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
              >
                {ru ? 'Добавить' : 'Add'}
              </button>
            </div>
          </form>
        </div>
      ) : (
        <div
          ref={hostRef}
          data-testid="web-chats-viewport"
          className="flex flex-1 min-h-0 w-full flex-col items-center justify-center bg-[var(--bg)] text-xs text-[var(--text-muted)]"
        >
          <Globe size={20} className="mb-2 opacity-50" />
          <span>
            {activeService
              ? `${activeService.name} · ${activeService.url.replace(/^https?:\/\//, '')}`
              : ru ? 'Выберите веб-сервис выше' : 'Select a web service above'}
          </span>
        </div>
      )}
    </div>
  );
};
