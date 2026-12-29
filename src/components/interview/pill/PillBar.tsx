// src/components/interview/pill/PillBar.tsx
// Floating 620x56 Echo-style transparent overlay bar for TEMPO interview mode.

import React, { useState, useEffect, useRef } from 'react';
import {
  Pin,
  Eye,
  EyeOff,
  Code,
  Sliders,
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
  const [showOpacityPopover, setShowOpacityPopover] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);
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

  // Close opacity popover on outside click
  useEffect(() => {
    if (!showOpacityPopover) return;
    const handleOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setShowOpacityPopover(false);
      }
    };
    window.addEventListener('mousedown', handleOutside);
    return () => window.removeEventListener('mousedown', handleOutside);
  }, [showOpacityPopover]);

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
    if ((e.target as HTMLElement).closest('button, input, [data-no-drag="true"]')) {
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

  const handleStealthClick = () => {
    onToggleStealth();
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
        ? 'Невидимка ВКЛ: скрыто от скриншотов, показа экрана, панели задач, Alt-Tab и трея (Ctrl+\\ — скрыть/показать)'
        : 'Invisible ON: hidden from screenshots, screen share, taskbar, Alt-Tab & tray (Ctrl+\\ to toggle)')
    : (ru
        ? 'Включить режим невидимки (скрыть от записи, показа экрана, панели задач и трея)'
        : 'Enable Invisible mode (hide from screen share, capture, taskbar & tray)');

  return (
    <div
      data-testid="pill-bar"
      data-tauri-drag-region="true"
      onMouseDown={handleMouseDown}
      className="relative w-[620px] h-[56px] select-none flex items-center justify-between gap-2 px-3 rounded-2xl border backdrop-blur-xl shadow-2xl transition-all duration-200 cursor-move shrink-0"
      style={{
        backgroundColor: `rgba(11, 11, 15, ${opacity})`,
        borderColor: isStealth ? 'rgba(16, 185, 129, 0.35)' : 'var(--border)',
        color: 'var(--text)',
      }}
    >
      {/* LEFT: Two-mode segmented control (Dictation / Meeting) */}
      <div
        data-no-drag="true"
        onMouseDown={(e) => e.stopPropagation()}
        className="flex items-center p-0.5 rounded-xl bg-white/[0.04] border border-white/[0.08] shrink-0"
      >
        <button
          type="button"
          data-testid="pill-mode-dictation"
          onClick={() => onModeChange('dictation')}
          title={t.pillModeDictation}
          aria-pressed={mode === 'dictation'}
          className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer ${
            mode === 'dictation'
              ? 'bg-white/15 text-white shadow-sm'
              : 'text-neutral-400 hover:text-white hover:bg-white/5'
          }`}
        >
          <Mic className="w-3.5 h-3.5" />
          <span>{t.pillModeDictation}</span>
        </button>

        <button
          type="button"
          data-testid="pill-mode-meeting"
          onClick={() => onModeChange('meeting')}
          title={t.pillModeMeeting}
          aria-pressed={mode === 'meeting'}
          className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer ${
            mode === 'meeting'
              ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/35 shadow-sm'
              : 'text-neutral-400 hover:text-white hover:bg-white/5'
          }`}
        >
          <Headphones className="w-3.5 h-3.5" />
          <span>{t.pillModeMeeting}</span>
        </button>
      </div>

      {/* CENTER: Live status indicators + drag affordance */}
      <div className="flex-1 flex items-center justify-center gap-2 min-w-0 px-1">
        {mode === 'dictation' ? (
          <div
            data-no-drag="true"
            onMouseDown={(e) => e.stopPropagation()}
            className="flex items-center gap-2 min-w-0"
          >
            <div
              data-testid="pill-mic-badge"
              title={isMicActive ? t.pillMicActive : t.pillMicMuted}
              className={`flex items-center gap-1 text-[11px] font-mono px-1.5 py-0.5 rounded ${
                isMicActive ? 'text-emerald-400 bg-emerald-500/10' : 'text-zinc-500 bg-white/5'
              }`}
            >
              <Mic className="w-3 h-3" />
            </div>

            <div
              data-testid="pill-insert-target-hint"
              title={insertTargetHint || t.pillMode_dictation_hint}
              className="flex items-center gap-1.5 text-[11px] text-zinc-400 bg-white/[0.04] px-2 py-0.5 rounded-md border border-white/[0.08] font-sans min-w-0"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400/80 shrink-0" />
              <span className="truncate max-w-[150px]">
                {insertTargetHint || t.pillMode_dictation_hint}
              </span>
            </div>
          </div>
        ) : (
          <div
            data-no-drag="true"
            onMouseDown={(e) => e.stopPropagation()}
            className="flex items-center gap-2"
          >
            <div
              data-testid="pill-dual-dots"
              className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08]"
            >
              <span
                data-testid="pill-dot-me"
                title={t.pillMode_meeting_dual_me}
                className={`w-2 h-2 rounded-full transition-colors ${
                  isMeActive || (status === 'listening' && !isThemActive)
                    ? 'bg-emerald-400 ring-2 ring-emerald-400/30'
                    : 'bg-zinc-600'
                }`}
              />
              <span
                data-testid="pill-dot-them"
                title={t.pillMode_meeting_dual_them}
                className={`w-2 h-2 rounded-full transition-colors ${
                  isThemActive
                    ? 'bg-sky-400 ring-2 ring-sky-400/30'
                    : 'bg-zinc-600'
                }`}
              />
            </div>

            {(isMeActive || isThemActive || status === 'listening') && (
              <div
                data-testid="pill-waveform"
                className="flex items-center gap-0.5 h-5 px-1.5 rounded-md bg-emerald-500/10 text-emerald-400"
                title={t.pillListening}
              >
                <div className="w-0.5 h-2 bg-emerald-400 rounded-full animate-pulse" />
                <div className="w-0.5 h-3.5 bg-emerald-400 rounded-full animate-bounce" style={{ animationDelay: '100ms' }} />
                <div className="w-0.5 h-4 bg-emerald-400 rounded-full animate-pulse" style={{ animationDelay: '200ms' }} />
                <div className="w-0.5 h-2.5 bg-emerald-400 rounded-full animate-bounce" style={{ animationDelay: '300ms' }} />
              </div>
            )}

            {status === 'answering' ? (
              <div
                data-testid="pill-ai-spinner"
                title={t.pillAnswering}
                className="flex items-center gap-1 text-xs text-amber-300 font-medium"
              >
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              </div>
            ) : !(isMeActive || isThemActive || status === 'listening') && (
              <div
                data-testid="pill-status-dot"
                className={`w-2 h-2 rounded-full transition-colors ${
                  status === 'error' ? 'bg-rose-500' : 'bg-zinc-600'
                }`}
                title={status === 'error' ? 'Error' : t.pillIdle}
              />
            )}
          </div>
        )}
      </div>

      {/* RIGHT: Compact Echo-style Action Cluster */}
      <div
        data-no-drag="true"
        onMouseDown={(e) => e.stopPropagation()}
        className="relative flex items-center gap-1 shrink-0"
      >
        {/* Invisible / Stealth mode button */}
        <button
          type="button"
          data-testid="pill-stealth-btn"
          onClick={handleStealthClick}
          title={stealthTitle}
          aria-pressed={isStealth}
          className={`flex items-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
            isStealth
              ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40'
              : 'text-neutral-400 hover:text-white hover:bg-white/5'
          }`}
        >
          {isStealth ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
          {isStealth && <span>{ru ? 'Скрыт' : 'Hidden'}</span>}
        </button>

        {/* Pin button */}
        <button
          type="button"
          data-testid="pill-pin-btn"
          onClick={handlePinClick}
          title={isPinned ? t.pillPinned : t.pillPin}
          aria-pressed={isPinned}
          className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
            isPinned
              ? 'bg-white/15 text-white'
              : 'text-neutral-400 hover:text-white hover:bg-white/5'
          }`}
        >
          <Pin className="w-3.5 h-3.5" />
        </button>

        {/* Code mode button */}
        <button
          type="button"
          data-testid="pill-code-mode-btn"
          onClick={onToggleCodeMode}
          title={codeMode ? t.pillCodeModeOn : t.pillCodeMode}
          aria-pressed={codeMode}
          className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
            codeMode
              ? 'bg-indigo-500/20 text-indigo-300 ring-1 ring-indigo-500/40'
              : 'text-neutral-400 hover:text-white hover:bg-white/5'
          }`}
        >
          <Code className="w-3.5 h-3.5" />
        </button>

        {/* Opacity slider popover button */}
        <div className="relative" ref={popoverRef}>
          <button
            type="button"
            data-testid="pill-opacity-btn"
            onClick={() => setShowOpacityPopover(!showOpacityPopover)}
            title={`${t.pillOpacity} (${formatOpacityPercent(opacity)})`}
            aria-expanded={showOpacityPopover}
            className={`flex items-center gap-1 px-1.5 py-1.5 rounded-lg text-xs font-mono transition-colors cursor-pointer ${
              showOpacityPopover
                ? 'bg-white/15 text-white'
                : 'text-neutral-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
          </button>

          {showOpacityPopover && (
            <div
              data-testid="pill-opacity-popover"
              className="absolute right-0 top-full mt-2 w-48 p-3 rounded-xl border border-white/10 bg-[#111116]/95 backdrop-blur-xl shadow-2xl z-50 flex flex-col gap-2"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="text-neutral-400">{t.pillOpacity}</span>
                <span className="font-mono font-medium text-white">
                  {formatOpacityPercent(opacity)}
                </span>
              </div>
              <input
                type="range"
                data-testid="pill-opacity-slider"
                min="20"
                max="100"
                step="5"
                value={Math.round(opacity * 100)}
                onChange={handleSliderChange}
                className="w-full accent-white cursor-pointer h-1.5 bg-white/10 rounded-lg appearance-none"
              />
              <div className="flex justify-between text-[10px] text-neutral-500 font-mono">
                <span>20%</span>
                <span>100%</span>
              </div>
            </div>
          )}
        </div>

        {/* Dock back into main Tempo window */}
        {onDockBack && (
          <button
            type="button"
            data-testid="pill-dock-back-btn"
            onClick={onDockBack}
            title={ru ? 'Вернуться в основное окно Tempo' : 'Dock back into Tempo'}
            aria-label={ru ? 'Вернуться в основное окно Tempo' : 'Dock back into Tempo'}
            className="p-1.5 rounded-lg text-neutral-400 hover:text-white hover:bg-white/5 transition-colors cursor-pointer"
          >
            <AppWindow className="w-3.5 h-3.5" />
          </button>
        )}

        {/* Collapse / Expand docked panel button */}
        <button
          type="button"
          data-testid="pill-toggle-panel-btn"
          onClick={onToggleExpand}
          title={isExpanded ? t.pillCollapse : t.pillExpand}
          aria-expanded={isExpanded}
          className="p-1.5 rounded-lg text-neutral-400 hover:text-white hover:bg-white/5 transition-colors cursor-pointer"
        >
          {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </button>

        {/* Hide floating window */}
        <button
          type="button"
          data-testid="pill-hide-btn"
          onClick={handleHideClick}
          title={ru ? 'Скрыть окно (Esc или Ctrl+\\)' : 'Hide window (Esc or Ctrl+\\)'}
          aria-label={ru ? 'Скрыть окно' : 'Hide window'}
          className="p-1.5 rounded-lg text-neutral-400 hover:text-rose-300 hover:bg-white/5 transition-colors cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
