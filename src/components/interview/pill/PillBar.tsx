// src/components/interview/pill/PillBar.tsx
// Pluely-style floating monochrome capsule bar for TEMPO interview & dictation mode.

import React, { useEffect, useRef } from 'react';
import {
  Pin,
  Eye,
  EyeOff,
  CodeXml,
  ChevronDown,
  ChevronUp,
  Mic,
  Headphones,
  Loader2,
  AppWindow,
  X,
} from 'lucide-react';
import { getCurrentWindow, LogicalPosition } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '../../../services/platform';
import { I18nService } from '../../../services/i18n';
import { clampOpacity, formatOpacityPercent } from './helpers';
import { InterviewModelPicker } from '../InterviewModelPicker';

export { type PillMode } from '../../../services/interview/pillMode';
import type { PillMode } from '../../../services/interview/pillMode';
export type PillStatus = 'idle' | 'listening' | 'answering' | 'error';

export interface PillBarProps {
  mode: PillMode;
  onModeChange: (mode: PillMode) => void;
  status: PillStatus;
  isPinned: boolean;
  onTogglePin: () => void;
  isStealth: boolean;
  onToggleStealth: () => void;
  codeMode: boolean;
  onToggleCodeMode: () => void;
  opacity: number;
  onOpacityChange: (opacity: number) => void;
  isExpanded: boolean;
  onToggleExpand: () => void;
  onDockBack?: () => void;
  isMicActive?: boolean;
  isMeActive?: boolean;
  isThemActive?: boolean;
  insertTargetHint?: string;
}

export const PillBar: React.FC<PillBarProps> = ({
  mode,
  onModeChange,
  status,
  isPinned,
  onTogglePin,
  isStealth,
  onToggleStealth,
  codeMode,
  onToggleCodeMode,
  opacity,
  onOpacityChange,
  isExpanded,
  onToggleExpand,
  onDockBack,
  isMicActive = true,
  isMeActive = false,
  isThemActive = false,
  insertTargetHint,
}) => {
  const t = I18nService.t();
  const ru = I18nService.getLang() === 'ru';
  const modeRef = useRef(mode);
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  // DOM keyboard events only arrive at the focused webview. Never reserve
  // Esc or editor navigation globally merely because this overlay is visible.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      if (event.key === 'Escape' && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
        event.preventDefault();
        if (isTauri()) void invoke('pill_hide').catch(console.error);
        else window.dispatchEvent(new CustomEvent('pill://hide'));
        return;
      }
      const target = event.target;
      if (target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (!event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
      const dx = event.key === 'ArrowLeft' ? -20 : event.key === 'ArrowRight' ? 20 : 0;
      const dy = event.key === 'ArrowUp' ? -20 : event.key === 'ArrowDown' ? 20 : 0;
      if ((!dx && !dy) || !isTauri()) return;
      event.preventDefault();
      const win = getCurrentWindow();
      void Promise.all([win.outerPosition(), win.scaleFactor()])
        .then(([pos, scale]) => win.setPosition(new LogicalPosition(pos.x / scale + dx, pos.y / scale + dy)))
        .catch(console.error);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Listen to pill:// events
  useEffect(() => {
    let cancelled = false;
    const unlistens: Array<() => void> = [];

    const onWebLoopbackToggle = () => onModeChange(modeRef.current === 'meeting' ? 'dictation' : 'meeting');
    const onWebLangSwitch = () => {
      const next = I18nService.getLang() === 'ru' ? 'en' : 'ru';
      I18nService.setLang(next);
    };
    const onWebSetOpacity = (e: Event) => {
      const custom = e as CustomEvent<{ opacity: number }>;
      if (custom.detail?.opacity !== undefined) {
        onOpacityChange(clampOpacity(custom.detail.opacity));
      }
    };

    window.addEventListener('pill://loopback-toggle', onWebLoopbackToggle);
    window.addEventListener('pill://code-mode', onToggleCodeMode);
    window.addEventListener('pill://lang-switch', onWebLangSwitch);
    window.addEventListener('pill://toggle-pin', onTogglePin);
    window.addEventListener('pill://toggle-stealth', onToggleStealth);
    window.addEventListener('pill://set-opacity', onWebSetOpacity);

    if (isTauri()) {
      void listen('pill://loopback-toggle', () => {
        onModeChange(modeRef.current === 'meeting' ? 'dictation' : 'meeting');
      }).then((u) => {
        if (cancelled) u();
        else unlistens.push(u);
      });

      void listen('pill://code-mode', () => {
        onToggleCodeMode();
      }).then((u) => {
        if (cancelled) u();
        else unlistens.push(u);
      });

      void listen('pill://lang-switch', () => {
        const next = I18nService.getLang() === 'ru' ? 'en' : 'ru';
        I18nService.setLang(next);
      }).then((u) => {
        if (cancelled) u();
        else unlistens.push(u);
      });

      void listen<{ opacity: number }>('pill://set-opacity', (event) => {
        if (event.payload?.opacity !== undefined) {
          onOpacityChange(clampOpacity(event.payload.opacity));
        }
      }).then((u) => {
        if (cancelled) u();
        else unlistens.push(u);
      });
    }

    return () => {
      cancelled = true;
      window.removeEventListener('pill://loopback-toggle', onWebLoopbackToggle);
      window.removeEventListener('pill://code-mode', onToggleCodeMode);
      window.removeEventListener('pill://lang-switch', onWebLangSwitch);
      window.removeEventListener('pill://toggle-pin', onTogglePin);
      window.removeEventListener('pill://toggle-stealth', onToggleStealth);
      window.removeEventListener('pill://set-opacity', onWebSetOpacity);
      for (const u of unlistens) {
        try {
          u();
        } catch {
          // listener already removed
        }
      }
    };
  }, [onModeChange, onToggleCodeMode, onTogglePin, onToggleStealth, onOpacityChange]);

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, input, textarea, select, [data-no-drag="true"]')) {
      return;
    }
    try {
      if (isTauri()) {
        void getCurrentWindow().startDragging();
      }
    } catch {
      // Ignored outside Tauri
    }
  };

  const handleSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value) / 100;
    const clamped = clampOpacity(val);
    onOpacityChange(clamped);
    if (isTauri()) {
      void invoke('pill_set_opacity', { opacity: clamped }).catch(() => {});
    }
  };

  const handlePinClick = () => {
    const next = !isPinned;
    onTogglePin();
    if (isTauri()) {
      void invoke('pill_set_pinned', { pinned: next }).catch(() => {});
    }
  };

  const handleHideClick = () => {
    if (isTauri()) {
      void invoke('pill_hide').catch(console.error);
    } else {
      window.dispatchEvent(new CustomEvent('pill://hide'));
    }
  };

  const stealthTitle = isStealth
    ? (ru
        ? 'Невидимка ВКЛ: скрыто от скриншотов, записи экрана и трея (Ctrl+\\ — скрыть/показать)'
        : 'Invisible ON: hidden from screenshots, screen share & tray (Ctrl+\\ to toggle)')
    : (ru
        ? 'Включить режим невидимки (скрыть от записи, показа экрана и трея)'
        : 'Enable Invisible mode (hide from screen share, capture & tray)');

  return (
    <div
      data-testid="pill-bar"
      data-tauri-drag-region="true"
      onMouseDown={handleMouseDown}
      className="relative z-30 w-full h-[52px] select-none flex items-center justify-between gap-2 px-2.5 rounded-2xl border backdrop-blur-xl shadow-2xl transition-colors duration-150 cursor-move shrink-0"
      style={{
        backgroundColor: `rgba(12, 12, 14, ${opacity})`,
        borderColor: 'var(--border)',
        color: 'var(--text)',
      }}
    >
      {/* LEFT: Pluely-style tight segmented mode switch */}
      <div
        data-no-drag="true"
        onMouseDown={(e) => e.stopPropagation()}
        className="flex items-center rounded-lg border border-white/[0.08] bg-white/[0.03] overflow-hidden shrink-0"
      >
        <button
          type="button"
          data-testid="pill-mode-dictation"
          onClick={() => onModeChange('dictation')}
          title={t.pillModeDictation}
          aria-pressed={mode === 'dictation'}
          className={`flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium transition-colors cursor-pointer ${
            mode === 'dictation'
              ? 'bg-white text-black'
              : 'text-neutral-400 hover:text-white hover:bg-white/[0.05]'
          }`}
        >
          <Mic className="w-3 h-3" />
          <span>{t.pillModeDictation}</span>
        </button>

        <button
          type="button"
          data-testid="pill-mode-meeting"
          onClick={() => onModeChange('meeting')}
          title={t.pillModeMeeting}
          aria-pressed={mode === 'meeting'}
          className={`flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium transition-colors cursor-pointer ${
            mode === 'meeting'
              ? 'bg-white/15 text-white'
              : 'text-neutral-400 hover:text-white hover:bg-white/[0.05]'
          }`}
        >
          <Headphones className="w-3 h-3" />
          <span>{t.pillModeMeeting}</span>
          {mode === 'meeting' && (
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 ml-0.5" />
          )}
        </button>
      </div>

      {/* CENTER: Minimal live activity / audio bars (Pluely ergonomics) */}
      <div className="flex-1 flex items-center justify-center gap-2 min-w-0 px-1">
        {mode === 'dictation' ? (
          <div
            data-no-drag="true"
            onMouseDown={(e) => e.stopPropagation()}
            className="flex items-center gap-1.5 min-w-0 text-[11px] text-neutral-400"
          >
            <span
              data-testid="pill-mic-badge"
              title={isMicActive ? t.pillMicActive : t.pillMicMuted}
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                isMicActive ? 'bg-emerald-400' : 'bg-neutral-600'
              }`}
            />
            <span
              data-testid="pill-insert-target-hint"
              title={insertTargetHint || t.pillMode_dictation_hint}
              className="truncate max-w-[130px]"
            >
              {insertTargetHint || t.pillMode_dictation_hint}
            </span>
          </div>
        ) : (
          <div
            data-no-drag="true"
            onMouseDown={(e) => e.stopPropagation()}
            className="flex items-center gap-2"
          >
            <div data-testid="pill-dual-dots" className="flex items-center gap-1">
              <span
                data-testid="pill-dot-me"
                title={t.pillMode_meeting_dual_me}
                className={`w-1.5 h-1.5 rounded-full transition-colors ${
                  isMeActive || (status === 'listening' && !isThemActive)
                    ? 'bg-white'
                    : 'bg-neutral-700'
                }`}
              />
              <span
                data-testid="pill-dot-them"
                title={t.pillMode_meeting_dual_them}
                className={`w-1.5 h-1.5 rounded-full transition-colors ${
                  isThemActive ? 'bg-emerald-400' : 'bg-neutral-700'
                }`}
              />
            </div>

            {(isMeActive || isThemActive || status === 'listening') && (
              <div
                data-testid="pill-waveform"
                className="flex items-center gap-0.5 h-4 text-neutral-300"
                title={t.pillListening}
              >
                <div className="w-0.5 h-1.5 bg-current rounded-full animate-pulse" />
                <div className="w-0.5 h-3 bg-current rounded-full animate-bounce" style={{ animationDelay: '100ms' }} />
                <div className="w-0.5 h-3.5 bg-current rounded-full animate-pulse" style={{ animationDelay: '200ms' }} />
                <div className="w-0.5 h-2 bg-current rounded-full animate-bounce" style={{ animationDelay: '300ms' }} />
              </div>
            )}

            {status === 'answering' ? (
              <Loader2
                data-testid="pill-ai-spinner"
                className="w-3.5 h-3.5 animate-spin text-neutral-200"
              />
            ) : !(isMeActive || isThemActive || status === 'listening') && (
              <span
                data-testid="pill-status-dot"
                className={`w-1.5 h-1.5 rounded-full ${
                  status === 'error' ? 'bg-rose-400' : 'bg-neutral-600'
                }`}
                title={status === 'error' ? 'Error' : t.pillIdle}
              />
            )}
          </div>
        )}
      </div>

      {/* RIGHT: Model Picker + Pluely Icon Controls + Inline Opacity Slider */}
      <div
        data-no-drag="true"
        onMouseDown={(e) => e.stopPropagation()}
        className="flex items-center gap-0.5 shrink-0"
      >
        <div className="mr-1">
          <InterviewModelPicker ru={ru} compact />
        </div>

        <button
          type="button"
          data-testid="pill-pin-btn"
          onClick={handlePinClick}
          title={isPinned ? t.pillPinned : t.pillPin}
          aria-pressed={isPinned}
          className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
            isPinned
              ? 'text-white bg-white/10'
              : 'text-neutral-500 hover:text-neutral-200 hover:bg-white/[0.06]'
          }`}
        >
          <Pin className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          data-testid="pill-stealth-btn"
          onClick={onToggleStealth}
          title={stealthTitle}
          aria-pressed={isStealth}
          className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
            isStealth
              ? 'text-emerald-400 bg-white/10'
              : 'text-neutral-500 hover:text-neutral-200 hover:bg-white/[0.06]'
          }`}
        >
          {isStealth ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
        </button>

        <button
          type="button"
          data-testid="pill-code-mode-btn"
          onClick={onToggleCodeMode}
          title={codeMode ? t.pillCodeModeOn : t.pillCodeMode}
          aria-pressed={codeMode}
          className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
            codeMode
              ? 'text-white bg-white/15'
              : 'text-neutral-500 hover:text-neutral-200 hover:bg-white/[0.06]'
          }`}
        >
          <CodeXml className="w-3.5 h-3.5" />
        </button>

        {/* Pluely-style inline compact opacity slider */}
        <input
          type="range"
          data-testid="pill-opacity-slider"
          min="20"
          max="100"
          step="5"
          value={Math.round(opacity * 100)}
          onChange={handleSliderChange}
          title={`${t.pillOpacity}: ${formatOpacityPercent(opacity)}`}
          aria-label={t.pillOpacity}
          className="w-12 h-1 mx-1 cursor-pointer shrink-0 accent-white bg-white/15 rounded-full appearance-none"
        />

        <span className="w-px h-3.5 bg-white/10 mx-0.5" aria-hidden="true" />

        {onDockBack && (
          <button
            type="button"
            data-testid="pill-dock-back-btn"
            onClick={onDockBack}
            title={ru ? 'Вернуться в основное окно Tempo' : 'Dock back into Tempo'}
            aria-label={ru ? 'Вернуться в основное окно Tempo' : 'Dock back into Tempo'}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-neutral-500 hover:text-neutral-200 hover:bg-white/[0.06] transition-colors cursor-pointer"
          >
            <AppWindow className="w-3.5 h-3.5" />
          </button>
        )}

        <button
          type="button"
          data-testid="pill-toggle-panel-btn"
          onClick={onToggleExpand}
          title={isExpanded ? t.pillCollapse : t.pillExpand}
          aria-expanded={isExpanded}
          className="w-7 h-7 rounded-lg flex items-center justify-center text-neutral-500 hover:text-neutral-200 hover:bg-white/[0.06] transition-colors cursor-pointer"
        >
          {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>

        <button
          type="button"
          data-testid="pill-hide-btn"
          onClick={handleHideClick}
          title={ru ? 'Скрыть окно (Esc или Ctrl+\\)' : 'Hide window (Esc or Ctrl+\\)'}
          aria-label={ru ? 'Скрыть окно' : 'Hide window'}
          className="w-7 h-7 rounded-lg flex items-center justify-center text-neutral-500 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
