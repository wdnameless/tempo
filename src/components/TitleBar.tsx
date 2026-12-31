import React, { useState, useEffect, useRef } from 'react';
import { Minus, X, Maximize2, Minimize2, Pin, PinOff, RefreshCw, Download, RotateCw, AlertCircle, Camera, Search } from 'lucide-react';
import { openCapture } from '../services/screenshots';
import type { ThemeColors } from '../types';
import { WindowService } from '../services/window';
import { currentVersion, checkForUpdate, installUpdate, type UpdateInfo } from '../services/update';
import { I18nService } from '../services/i18n';
import { listShortcuts, subscribeShortcuts, formatKeyToken } from '../services/shortcuts';

export type UpdateButtonState =
  | { stage: 'idle' }
  | { stage: 'checking' }
  | { stage: 'up_to_date' }
  | { stage: 'available'; info: UpdateInfo }
  | { stage: 'downloading'; info: UpdateInfo; percent: number }
  | { stage: 'ready'; info: UpdateInfo }
  | { stage: 'failed'; message?: string };

export interface TitleBarProps {
  theme?: ThemeColors;
  isCompact: boolean;
  isPinned: boolean;
  onToggleCompact: () => void;
  onTogglePin: () => void;
  initialUpdateInfo?: UpdateInfo | null;
}

export const TitleBar: React.FC<TitleBarProps> = ({
  isCompact,
  isPinned,
  onToggleCompact,
  onTogglePin,
  initialUpdateInfo,
}) => {
  const [version, setVersion] = useState<string | null>(null);
  const [updateState, setUpdateState] = useState<UpdateButtonState>({ stage: 'idle' });
  const resetTimerRef = useRef<number | undefined>(undefined);

  const t = I18nService.t();
  const searchKeys = React.useSyncExternalStore(subscribeShortcuts, () =>
    listShortcuts().find((shortcut) => shortcut.id === 'spotlight')?.keys.map(formatKeyToken).join(' '),
  );

  useEffect(() => {
    let active = true;
    void currentVersion()
      .then((v) => {
        if (!active) return;
        const trimmed = v?.trim();
        if (trimmed && trimmed !== 'dev' && trimmed !== 'unknown') {
          setVersion(trimmed);
        }
      })
      .catch(() => {
        // Fallback: show nothing if resolution fails
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  // An update reported from outside counts as available until the user acts on
  // it. Derived rather than copied into state: an effect that mirrors a prop is
  // both a lint error here and a source of stale-state bugs.
  const effectiveUpdateState: UpdateButtonState =
    updateState.stage === 'idle' && initialUpdateInfo
      ? { stage: 'available', info: initialUpdateInfo }
      : updateState;

  const triggerFailed = (message?: string) => {
    setUpdateState({ stage: 'failed', message });
    resetTimerRef.current = window.setTimeout(() => {
      setUpdateState({ stage: 'idle' });
    }, 3000);
  };

  const handleUpdateClick = async (e: React.MouseEvent) => {
    e.stopPropagation();

    if (effectiveUpdateState.stage === 'idle' || effectiveUpdateState.stage === 'failed') {
      if (resetTimerRef.current) {
        window.clearTimeout(resetTimerRef.current);
        resetTimerRef.current = undefined;
      }
      setUpdateState({ stage: 'checking' });
      try {
        const res = await checkForUpdate();
        if (res.status === 'update') {
          setUpdateState({ stage: 'available', info: res.info });
        } else if (res.status === 'current') {
          setUpdateState({ stage: 'up_to_date' });
          resetTimerRef.current = window.setTimeout(() => {
            setUpdateState({ stage: 'idle' });
          }, 3000);
        } else {
          triggerFailed(res.message);
        }
      } catch (err) {
        triggerFailed(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    if (effectiveUpdateState.stage === 'available') {
      const info = effectiveUpdateState.info;
      setUpdateState({ stage: 'downloading', info, percent: 0 });
      try {
        const result = await installUpdate(info, (downloaded, total) => {
          const pct = total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;
          setUpdateState({ stage: 'downloading', info, percent: pct });
        });
        if (result && !result.ok) {
          triggerFailed(result.message);
        } else {
          setUpdateState({ stage: 'ready', info });
        }
      } catch (err) {
        triggerFailed(err instanceof Error ? err.message : String(err));
      }
      return;
    }

  };

  const displayVersion = version
    ? version.startsWith('v') || version.startsWith('V')
      ? version
      : `v${version}`
    : null;

  const renderUpdateButton = () => {
    switch (effectiveUpdateState.stage) {
      case 'idle':
        return (
          <button
            type="button"
            data-testid="update-button"
            onClick={handleUpdateClick}
            title={t.updateIdle}
            aria-label={t.updateIdle}
            className="h-7 px-2 rounded-lg flex items-center space-x-1.5 bg-transparent hover:bg-[var(--surface-hover)] text-[var(--text-muted)] hover:text-[var(--text)] transition-colors text-[11px] font-medium cursor-pointer"
          >
            <RefreshCw size={11} />
            <span>{t.updateIdle}</span>
          </button>
        );
      case 'checking':
        return (
          <button
            type="button"
            data-testid="update-button"
            disabled
            title={t.updateChecking}
            aria-label={t.updateChecking}
            className="h-6 px-2 rounded-lg flex items-center space-x-1.5 bg-white/5 text-[var(--text-muted)] opacity-80 cursor-wait text-[10px] font-medium"
          >
            <RefreshCw size={11} className="animate-spin text-[var(--accent)]" />
            <span>{t.updateChecking}</span>
          </button>
        );
      case 'up_to_date':
        return (
          <button
            type="button"
            data-testid="update-button"
            disabled
            title={t.updateUpToDate}
            aria-label={t.updateUpToDate}
            className="h-6 px-2 rounded-lg flex items-center space-x-1.5 bg-white/5 text-emerald-400 text-[10px] font-medium"
          >
            <RefreshCw size={11} />
            <span>{t.updateUpToDate}</span>
          </button>
        );
      case 'available': {
        const label = t.updateAvailable.replace('{version}', effectiveUpdateState.info.version);
        return (
          <button
            type="button"
            data-testid="update-button"
            onClick={handleUpdateClick}
            title={label}
            aria-label={label}
            className="h-6 px-2.5 rounded-lg flex items-center space-x-1.5 bg-[var(--accent)] text-black font-semibold hover:brightness-110 active:scale-95 transition-all text-[10px]"
          >
            <Download size={11} />
            <span>{label}</span>
          </button>
        );
      }
      case 'downloading': {
        const label = t.updateDownloading.replace('{percent}', String(effectiveUpdateState.percent));
        return (
          <button
            type="button"
            data-testid="update-button"
            disabled
            title={label}
            aria-label={label}
            className="h-6 px-2.5 rounded-lg flex items-center space-x-1.5 bg-[var(--accent)]/80 text-black font-semibold text-[10px] cursor-wait"
          >
            <Download size={11} className="animate-pulse" />
            <span>{label}</span>
          </button>
        );
      }
      case 'ready':
        return (
          <button
            type="button"
            data-testid="update-button"
            disabled
            title={t.updateReady}
            aria-label={t.updateReady}
            className="h-6 px-2.5 rounded-lg flex items-center space-x-1.5 bg-emerald-500 text-black font-semibold hover:bg-emerald-400 active:scale-95 transition-all text-[10px]"
          >
            <RotateCw size={11} />
            <span>{t.updateReady}</span>
          </button>
        );
      case 'failed':
        return (
          <button
            type="button"
            data-testid="update-button"
            onClick={handleUpdateClick}
            title={effectiveUpdateState.message || t.updateFailed}
            aria-label={t.updateFailed}
            className="h-6 px-2 rounded-lg flex items-center space-x-1.5 bg-red-500/20 hover:bg-red-500/30 text-red-400 text-[10px] font-medium cursor-pointer"
          >
            <AlertCircle size={11} />
            <span>{t.updateFailed}</span>
          </button>
        );
    }
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.button !== 0) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest('button, a, input, select, textarea, [role="button"], [data-no-drag]')) {
          return;
        }
        if (e.detail === 2) {
          void WindowService.toggleMaximize();
          return;
        }
        void WindowService.startDragging();
      }}
      className="relative z-40 w-full flex items-center justify-between gap-4 px-4 h-11 select-none cursor-default bg-[var(--bg)] border-b border-[var(--border-subtle)] shrink-0"
    >
      <div className="flex items-center space-x-1.5">
        {!isCompact && (
          <div className="flex flex-col select-none">
            <span className="text-xs font-bold tracking-[0.22em] uppercase text-[var(--text)] font-sans leading-none">
              TEMPO
            </span>
          </div>
        )}
        {isCompact && (
          <div className="flex items-center space-x-1" data-no-drag>
            <button
              type="button"
              data-testid="compact-expand-button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleCompact();
              }}
              title={t.titleBarMaximize}
              aria-label={t.titleBarMaximize}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
            >
              <Maximize2 size={12} />
            </button>
          </div>
        )}
      </div>

      {!isCompact && (
        <button
          type="button"
          title={t.searchPlaceholder}
          aria-label={t.paletteDialogLabel}
          onClick={() => window.dispatchEvent(new CustomEvent('tempo:spotlight'))}
          className="ml-auto hidden sm:flex h-7 w-[min(32vw,340px)] min-w-0 items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)]/70 px-2.5 text-meta text-[var(--text-muted)] hover:text-[var(--text)] hover:border-[var(--border-strong)] transition-colors cursor-pointer xl:absolute xl:left-1/2 xl:-translate-x-1/2"
        >
          <Search size={13} className="shrink-0 opacity-70" />
          <span className="truncate max-lg:hidden">{t.searchPlaceholder}</span>
          <span className="lg:hidden">{t.searchGroupCommands}</span>
          {searchKeys && <kbd className="ml-auto shrink-0 font-mono text-[10px] opacity-60">{searchKeys}</kbd>}
        </button>
      )}

      <div className="flex items-center gap-0.5" data-no-drag>
        {displayVersion && (
          <div className="h-7 px-1.5 flex items-center select-none leading-none opacity-50 hover:opacity-80 transition-opacity">
            <span className="text-[11px] font-mono text-[var(--text-muted)]">
              {displayVersion}
            </span>
          </div>
        )}

        {/* Unified Update button right next to the version */}
        {renderUpdateButton()}

        {!isCompact && (
          <>
            <span className="w-px h-3.5 bg-[var(--border)] mx-1" aria-hidden="true" />
            {/* Screenshot button */}
            <button
              onClick={() => void openCapture()}
              title="Снимок экрана (PrintScreen)"
              aria-label="Снимок экрана"
              className="w-7 h-7 rounded-lg flex items-center justify-center bg-transparent hover:bg-[var(--surface-hover)] transition-colors text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
            >
              <Camera size={13} />
            </button>

            <button
              onClick={onTogglePin}
              title={isPinned ? t.titleBarUnpin : t.titleBarPin}
              aria-label={isPinned ? t.titleBarUnpin : t.titleBarPin}
              className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                isPinned
                  ? 'bg-[var(--surface-active)] text-[var(--text)]'
                  : 'bg-transparent hover:bg-[var(--surface-hover)] text-[var(--text-muted)] hover:text-[var(--text)]'
              }`}
            >
              {isPinned ? <Pin size={13} /> : <PinOff size={13} />}
            </button>

            {/* Toggle Compact mode */}
            <button
              onClick={onToggleCompact}
              title={t.titleBarCompact}
              aria-label={t.titleBarCompact}
              className="w-7 h-7 rounded-lg flex items-center justify-center bg-transparent hover:bg-[var(--surface-hover)] transition-colors text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
            >
              <Minimize2 size={13} />
            </button>
          </>
        )}

        <span className="w-px h-3.5 bg-[var(--border)] mx-1" aria-hidden="true" />

        {/* Minimize */}
        <button
          onClick={() => WindowService.minimize()}
          title={t.titleBarMinimize}
          aria-label={t.titleBarMinimize}
          className="w-7 h-7 rounded-lg flex items-center justify-center bg-transparent hover:bg-[var(--surface-hover)] transition-colors text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
        >
          <Minus size={14} strokeWidth={2} />
        </button>

        {/* Maximize / Restore */}
        <button
          onClick={() => WindowService.toggleMaximize()}
          title={t.titleBarMaximize}
          aria-label={t.titleBarMaximize}
          className="w-7 h-7 rounded-lg flex items-center justify-center bg-transparent hover:bg-[var(--surface-hover)] transition-colors text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
        >
          <Maximize2 size={12} strokeWidth={2} />
        </button>

        {/* Close */}
        <button
          onClick={async () => {
            await WindowService.close();
          }}
          title={t.titleBarCloseToTray}
          aria-label={t.titleBarCloseToTray}
          className="w-7 h-7 rounded-lg flex items-center justify-center bg-transparent hover:bg-red-500/80 hover:text-white transition-colors text-[var(--text-muted)] cursor-pointer"
        >
          <X size={14} strokeWidth={2} />
        </button>
      </div>
    </div>
  );
};
