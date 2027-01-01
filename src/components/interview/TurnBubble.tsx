// src/components/interview/TurnBubble.tsx
// Editorial Q&A turn renderer: whisper-quiet notes/questions and crystal-clear
// structured AI answer blocks for instant scanning during live interviews.

import React, { useState } from 'react';
import { BookmarkPlus, Check, Copy, Pencil, X } from 'lucide-react';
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

/** Renders structured interview answers with clear lead-in line, crisp bullets, and example callout. */
function FormattedAnswer({ text }: { text: string }): React.ReactElement {
  const nonEmptyLines = text.split('\n').map((l) => l.trimEnd());
  const firstContentIdx = nonEmptyLines.findIndex((l) => l.trim().length > 0);

  return (
    <div className="space-y-1.5 text-[13.5px] leading-[1.6] text-neutral-100 font-sans select-text">
      {nonEmptyLines.map((line, idx) => {
        const trimmed = line.trim();
        if (!trimmed) return null;

        // Bullet line (`- ...`, `• ...`, `* ...`)
        const bulletMatch = trimmed.match(/^(?:[-•*]|\d+[.)])\s+(.*)$/);
        if (bulletMatch) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-0.5 text-[13px] text-neutral-200">
              <span className="mt-[7px] w-1 h-1 rounded-full bg-neutral-400 shrink-0" />
              <span className="flex-1 whitespace-pre-wrap">{bulletMatch[1]}</span>
            </div>
          );
        }

        // First-person example template (`Пример: ...` / `Example: ...`)
        if (/^(?:пример|example)\s*:/i.test(trimmed)) {
          return (
            <div
              key={idx}
              className="mt-2 pt-2 border-t border-white/[0.07] text-[12.5px] text-neutral-300 leading-relaxed whitespace-pre-wrap"
            >
              {trimmed}
            </div>
          );
        }

        // Lead-in sentence (first line gets subtle bold contrast for instant eye anchor)
        if (idx === firstContentIdx) {
          return (
            <p key={idx} className="font-medium text-white whitespace-pre-wrap">
              {trimmed}
            </p>
          );
        }

        return (
          <p key={idx} className="text-neutral-200 whitespace-pre-wrap">
            {trimmed}
          </p>
        );
      })}
    </div>
  );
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
      className="mt-2.5 p-2.5 rounded-xl bg-[#121318] border border-white/15 text-xs space-y-2 font-sans"
    >
      <div className="flex items-center justify-between text-[11px] font-medium text-neutral-200">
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
            className="w-full px-2 py-1 text-xs rounded bg-neutral-900 border border-neutral-700 text-neutral-100 focus:outline-none focus:border-white/40"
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
            className="w-full px-2 py-1 text-xs rounded bg-neutral-900 border border-neutral-700 text-neutral-100 focus:outline-none focus:border-white/40"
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
          className="px-2.5 py-0.5 text-[11px] font-medium rounded bg-white text-black cursor-pointer disabled:opacity-50"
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
      // clipboard unavailable
    }
  };

  if (role === 'question') {
    return (
      <div className="group/turn border-l-2 border-white/30 pl-3 py-0.5">
        <div className="flex items-center justify-between gap-2 mb-0.5">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
            {t.interviewQuestion || 'Вопрос'}
          </span>
          <div className="flex items-center gap-0.5 opacity-0 group-hover/turn:opacity-100 focus-within:opacity-100 transition-opacity">
            <button
              type="button"
              onClick={handleCopy}
              aria-label="Copy"
              title="Copy"
              className="p-0.5 rounded text-neutral-400 hover:text-white cursor-pointer"
            >
              {copied ? <Check size={11} /> : <Copy size={11} />}
            </button>
            {hasBackend && (
              <button
                type="button"
                onClick={handleOpenVocab}
                aria-label={t.vocab_edit || 'Коррекция'}
                title={t.vocab_edit || 'Добавить в словарь'}
                className="p-0.5 rounded text-neutral-400 hover:text-white cursor-pointer"
              >
                <Pencil size={11} />
              </button>
            )}
          </div>
        </div>
        <p className="text-[12.5px] text-neutral-300 leading-snug whitespace-pre-wrap">{text}</p>
        {editingVocab && renderVocabEditor()}
      </div>
    );
  }

  if (role === 'note') {
    return (
      <div className="border-l-2 border-white/15 pl-3 py-0.5 text-[11.5px] text-neutral-400 italic whitespace-pre-wrap">
        {text}
      </div>
    );
  }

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
    <div className="group/turn w-full rounded-xl bg-white/[0.045] border border-white/[0.08] px-4 py-3 text-[var(--text)]">
      <div className="flex items-center justify-between mb-1.5">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
          {t.interviewAnswer}
        </span>

        <div className="flex items-center gap-1 opacity-0 group-hover/turn:opacity-100 focus-within:opacity-100 transition-opacity">
          <button
            type="button"
            onClick={handleCopy}
            aria-label="Copy"
            title="Copy"
            className="p-1 rounded text-neutral-400 hover:text-white hover:bg-white/[0.08] cursor-pointer"
          >
            {copied ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
          </button>
          {hasBackend && (
            <button
              type="button"
              onClick={handleOpenVocab}
              aria-label={t.vocab_edit || 'Коррекция'}
              title={t.vocab_edit || 'Добавить в словарь'}
              className="p-1 rounded text-neutral-400 hover:text-white hover:bg-white/[0.08] cursor-pointer"
            >
              <Pencil size={11} />
            </button>
          )}
          {hasBackend && (
            <button
              type="button"
              onClick={(e) => void handleCapture(e)}
              disabled={saving || captured}
              aria-label={t.interviewLearnCapture}
              title={t.interviewLearnCapture}
              className={`p-1 rounded text-[10px] transition-colors cursor-pointer ${
                captured
                  ? 'text-emerald-400 opacity-100'
                  : 'text-neutral-400 hover:text-white hover:bg-white/[0.08]'
              }`}
            >
              {captured ? <Check size={12} /> : <BookmarkPlus size={12} />}
            </button>
          )}
        </div>
      </div>

      <FormattedAnswer text={text} />
      {editingVocab && renderVocabEditor()}
    </div>
  );
}
