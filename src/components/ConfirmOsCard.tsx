import React, { useEffect, useRef } from 'react';
import { Terminal, XSquare, Trash2, ShieldAlert } from 'lucide-react';
import { LiveConfirmRequest, LiveVoice } from '../services/liveVoice';
import { I18nService } from '../services/i18n';

export interface ConfirmOsCardProps {
  request: LiveConfirmRequest;
  onApprove: () => void;
  onDecline: () => void;
  timeoutMs?: number;
}

export const ConfirmOsCard: React.FC<ConfirmOsCardProps> = ({
  request,
  onApprove,
  onDecline,
  timeoutMs = 120_000,
}) => {
  const t = I18nService.t();
  const declinedRef = useRef(false);
  // Same staleness trap as LiveConfirmCard: the 120 s timer and the session
  // subscription outlive the render that created them, so they reach the
  // callbacks through a ref refreshed in an effect.
  const declineRef = useRef<() => void>(() => {});

  const handleDecline = () => {
    if (declinedRef.current) return;
    declinedRef.current = true;
    onDecline();
  };

  const handleApprove = () => {
    if (declinedRef.current) return;
    onApprove();
  };

  useEffect(() => {
    declineRef.current = handleDecline;
  });

  // Auto-decline after timeoutMs so the model never waits on a dead session
  useEffect(() => {
    const timer = setTimeout(() => {
      declineRef.current();
    }, timeoutMs);

    return () => clearTimeout(timer);
  }, [timeoutMs]);

  // Also auto-decline if live voice session stops or errors
  useEffect(() => {
    const unsub = LiveVoice.subscribe((status) => {
      if (status.state === 'idle' || status.state === 'error') {
        declineRef.current();
      }
    });

    return () => unsub();
  }, []);

  const getKindDetails = () => {
    switch (request.kind) {
      case 'shell':
        return {
          title: t.confirmOsShell,
          badge: 'Shell',
          icon: <Terminal className="w-4 h-4 text-[var(--danger)]" />,
          isDestructive: true,
        };
      case 'window-close':
        return {
          title: t.confirmOsWindowClose,
          badge: 'Window',
          icon: <XSquare className="w-4 h-4 text-[var(--danger)]" />,
          isDestructive: true,
        };
      case 'recycle-file':
        return {
          title: t.confirmOsRecycleFile,
          badge: 'Recycle',
          icon: <Trash2 className="w-4 h-4 text-[var(--danger)]" />,
          isDestructive: true,
        };
      default:
        return {
          title: t.liveConfirmTitle,
          badge: request.kind,
          icon: <ShieldAlert className="w-4 h-4 text-[var(--accent)]" />,
          isDestructive: false,
        };
    }
  };

  const details = getKindDetails();

  return (
    <div
      data-testid="confirm-os-card"
      className="rounded-2xl border border-[var(--border)] bg-[var(--surface-glass)] backdrop-blur-xl p-3.5 space-y-3 shadow-xl animate-fadeIn"
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          {details.icon}
          <div
            data-testid="confirm-os-kind"
            className="text-xs font-semibold tracking-wide uppercase text-[var(--danger)]"
          >
            {details.title}
          </div>
        </div>
        <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-[var(--danger-soft)] text-[var(--danger)] border border-[var(--danger-border)]">
          {details.badge}
        </span>
      </div>

      <div className="space-y-1">
        <div className="text-[11px] text-[var(--text-muted)] font-medium">
          {request.kind === 'recycle-file' ? 'Файл:' : 'Команда:'}
        </div>
        <pre
          data-testid="confirm-os-command"
          className="bg-[var(--surface)] text-[var(--text)] font-mono text-xs p-2.5 rounded-xl border border-[var(--border)] overflow-x-auto whitespace-pre-wrap break-all select-text"
        >
          {request.command}
        </pre>
      </div>

      <div className="flex items-center space-x-2 pt-1">
        <button
          type="button"
          data-testid="confirm-os-approve-btn"
          onClick={handleApprove}
          className="flex-1 py-1.5 px-3 rounded-xl text-xs font-medium transition-all cursor-pointer bg-[var(--danger)] hover:opacity-90 text-white"
        >
          {t.confirmOsApprove}
        </button>
        <button
          type="button"
          data-testid="confirm-os-decline-btn"
          onClick={handleDecline}
          className="px-3 py-1.5 rounded-xl text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] border border-[var(--border)] transition-all cursor-pointer"
        >
          {t.confirmOsDecline}
        </button>
      </div>
    </div>
  );
};
