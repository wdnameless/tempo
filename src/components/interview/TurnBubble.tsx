// src/components/interview/TurnBubble.tsx
// Shared visual bubble for interview turns across live session and history.

import React, { useState } from 'react';
import { User, Bot, StickyNote, BookmarkPlus, Check } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { I18nService } from '../../services/i18n';
import { isTauri } from '../../services/platform';
import { saveRule, type Invoker } from '../../services/interview/history';
import type { TurnRole } from '../../services/interview/session';

export interface TurnBubbleProps {
  role: TurnRole | string;
  text: string;
  invoker?: Invoker;
  onCaptureRule?: (text: string) => void | Promise<void>;
}
export function TurnBubble({
  role,
  text,
  invoker,
  onCaptureRule,
}: TurnBubbleProps): React.ReactElement {
  const t = I18nService.t();
  const [captured, setCaptured] = useState(false);
  const [saving, setSaving] = useState(false);
  const hasBackend = Boolean(invoker || isTauri() || onCaptureRule);

  if (role === 'question') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[75%] rounded-2xl p-4 bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] shadow-sm">
          <div className="flex items-center gap-2 mb-1.5 text-[10px] font-semibold text-[var(--accent)]">
            <User size={12} />
            <span>{t.interviewQuestion || 'Вопрос'}</span>
          </div>
          <p className="text-xs leading-relaxed whitespace-pre-wrap">{text}</p>
        </div>
      </div>
    );
  }

  if (role === 'note') {
    return (
      <div className="flex justify-center my-2">
        <div className="max-w-[80%] rounded-xl px-4 py-2 bg-amber-500/10 border border-amber-500/20 text-amber-200/90 text-xs flex items-start gap-2 shadow-sm">
          <StickyNote size={14} className="mt-0.5 shrink-0 text-amber-400" />
          <div className="flex-1 whitespace-pre-wrap">{text}</div>
        </div>
      </div>
    );
  }

  // Answer role
  const handleCapture = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (saving || captured) return;
    setSaving(true);
    try {
      if (onCaptureRule) {
        await onCaptureRule(text);
      } else if (invoker || isTauri()) {
        const activeInvoker = invoker ?? invoke;
        await saveRule(activeInvoker, text, 'answer');
      }
      setCaptured(true);
    } catch {
      // ignore
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex justify-start">
      <div className="group/turn max-w-[85%] rounded-2xl p-4 bg-[var(--card)] border border-[var(--border)] text-[var(--text)] shadow-sm">
        <div className="flex items-center justify-between mb-1.5">
          <div className="flex items-center gap-2 text-[10px] font-semibold text-emerald-400">
            <Bot size={12} />
            <span>{t.interviewAnswer}</span>
          </div>

          {hasBackend && (
            <button
              onClick={(e) => void handleCapture(e)}
              disabled={saving || captured}
              aria-label={t.interviewLearnCapture}
              title={t.interviewLearnCapture}
              className={`flex items-center gap-1 p-1 rounded-md text-[10px] transition-all ${
                captured
                  ? 'text-purple-400 bg-purple-500/10 opacity-100'
                  : 'text-[var(--text-muted)] hover:text-purple-400 hover:bg-white/5 opacity-0 group-hover/turn:opacity-100 focus:opacity-100'
              }`}
            >
              {captured ? <Check size={12} /> : <BookmarkPlus size={12} />}
            </button>
          )}
        </div>
        <div className="text-xs leading-relaxed whitespace-pre-wrap font-sans">
          {text}
        </div>
      </div>
    </div>
  );
}
