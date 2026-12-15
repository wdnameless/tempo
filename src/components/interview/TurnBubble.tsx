// src/components/interview/TurnBubble.tsx
// Shared visual bubble for interview turns across live session and history.

import React, { useState } from 'react';
import { User, Bot, StickyNote, BookmarkPlus, Check, Copy, Pencil, X } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { I18nService } from '../../services/i18n';
import { isTauri } from '../../services/platform';
import { saveRule, saveVocab, type Invoker } from '../../services/interview/history';
import type { TurnRole } from '../../services/interview/session';

export interface TurnBubbleProps {
  role: TurnRole | string;
  text: string;
  invoker?: Invoker;
  onCaptureRule?: (text: string) => void | Promise<void>;
  onSaveVocab?: (wrong: string, right: string) => void | Promise<void>;
}
export function TurnBubble({
  role,
  text,
  invoker,
  onCaptureRule,
  onSaveVocab,
}: TurnBubbleProps): React.ReactElement {
  const t = I18nService.t();
  const [captured, setCaptured] = useState(false);
  const [saving, setSaving] = useState(false);
  const hasBackend = Boolean(invoker || isTauri() || onCaptureRule);
  const [copied, setCopied] = useState(false);
  const [editingVocab, setEditingVocab] = useState(false);
  const [wrongText, setWrongText] = useState('');
  const [rightText, setRightText] = useState('');
  const [savingVocab, setSavingVocab] = useState(false);
  const [vocabSaved, setVocabSaved] = useState(false);

  const handleOpenVocab = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (editingVocab) {
      setEditingVocab(false);
      return;
    }
    const selection =
      typeof window !== 'undefined' ? window.getSelection()?.toString().trim() : '';
    setWrongText(selection || '');
    setRightText('');
    setVocabSaved(false);
    setEditingVocab(true);
  };

  const handleSaveVocab = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!wrongText.trim() || !rightText.trim() || savingVocab) return;
    setSavingVocab(true);
    try {
      if (onSaveVocab) {
        await onSaveVocab(wrongText.trim(), rightText.trim());
      } else if (invoker || isTauri()) {
        const activeInvoker = invoker ?? invoke;
        await saveVocab(activeInvoker, wrongText.trim(), rightText.trim());
      }
      setVocabSaved(true);
      setTimeout(() => {
        setEditingVocab(false);
        setVocabSaved(false);
      }, 1200);
    } catch {
      // ignore
    } finally {
      setSavingVocab(false);
    }
  };

  const renderVocabEditor = () => (
    <form
      onSubmit={handleSaveVocab}
      onClick={(e) => e.stopPropagation()}
      data-testid="vocab-inline-editor"
      className="mt-2.5 p-2.5 rounded-xl bg-black/40 border border-amber-500/30 text-xs space-y-2 font-sans"
    >
      <div className="flex items-center justify-between text-[11px] font-medium text-amber-300">
        <span>{t.vocab_title || 'Коррекция словаря'}</span>
        <button
          type="button"
          onClick={() => setEditingVocab(false)}
          className="text-neutral-400 hover:text-neutral-200 cursor-pointer"
        >
          <X size={12} />
        </button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="text-[10px] text-neutral-400 block mb-0.5">
            {t.vocab_wrong || 'Слышно'}
          </label>
          <input
            type="text"
            value={wrongText}
            onChange={(e) => setWrongText(e.target.value)}
            placeholder="TypeScript"
            required
            className="w-full px-2 py-1 text-xs rounded bg-neutral-900 border border-neutral-700 text-neutral-100 focus:outline-none focus:border-amber-400"
          />
        </div>
        <div>
          <label className="text-[10px] text-neutral-400 block mb-0.5">
            {t.vocab_right || 'Правильно'}
          </label>
          <input
            type="text"
            value={rightText}
            onChange={(e) => setRightText(e.target.value)}
            placeholder="TypeScript"
            required
            className="w-full px-2 py-1 text-xs rounded bg-neutral-900 border border-neutral-700 text-neutral-100 focus:outline-none focus:border-amber-400"
          />
        </div>
      </div>
      <div className="flex justify-end gap-1.5 pt-1">
        <button
          type="button"
          onClick={() => setEditingVocab(false)}
          className="px-2 py-0.5 text-[11px] rounded bg-white/5 hover:bg-white/10 text-neutral-300 cursor-pointer"
        >
          {t.vocab_cancel || 'Отмена'}
        </button>
        <button
          type="submit"
          disabled={savingVocab || !wrongText.trim() || !rightText.trim()}
          className="px-2 py-0.5 text-[11px] font-medium rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 cursor-pointer disabled:opacity-50"
        >
          {vocabSaved
            ? (t.vocab_saved || 'Сохранено!')
            : (t.vocab_save || 'Сохранить')}
        </button>
      </div>
    </form>
  );

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard unavailable in some WebView contexts
    }
  };

  if (role === 'question') {
    return (
      <div className="flex justify-end">
        <div className="group/turn max-w-[75%] rounded-2xl p-4 bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] shadow-sm">
          <div className="flex items-center justify-between mb-1.5 text-[10px] font-semibold text-[var(--accent)]">
            <div className="flex items-center gap-2">
              <User size={12} />
              <span>{t.interviewQuestion || 'Вопрос'}</span>
            </div>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={handleCopy}
                aria-label="Copy"
                title="Copy"
                className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/5 opacity-0 group-hover/turn:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
              >
                {copied ? <Check size={11} /> : <Copy size={11} />}
              </button>
              {hasBackend && (
                <button
                  type="button"
                  onClick={handleOpenVocab}
                  aria-label={t.vocab_edit || 'Коррекция'}
                  title={t.vocab_edit || 'Добавить в словарь'}
                  className="p-1 rounded text-[var(--text-muted)] hover:text-amber-400 hover:bg-white/5 opacity-0 group-hover/turn:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
                >
                  <Pencil size={11} />
                </button>
              )}
            </div>
          </div>
          <p className="text-xs leading-relaxed whitespace-pre-wrap">{text}</p>
          {editingVocab && renderVocabEditor()}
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

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handleCopy}
              aria-label="Copy"
              title="Copy"
              className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/5 opacity-0 group-hover/turn:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
            </button>
            {hasBackend && (
              <button
                type="button"
                onClick={handleOpenVocab}
                aria-label={t.vocab_edit || 'Коррекция'}
                title={t.vocab_edit || 'Добавить в словарь'}
                className="p-1 rounded text-[var(--text-muted)] hover:text-amber-400 hover:bg-white/5 opacity-0 group-hover/turn:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
              >
                <Pencil size={11} />
              </button>
            )}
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
        </div>
        <div className="text-xs leading-relaxed whitespace-pre-wrap font-sans">
          {text}
        </div>
        {editingVocab && renderVocabEditor()}
      </div>
    </div>
  );
}
