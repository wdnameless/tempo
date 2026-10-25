import React, { useEffect, useRef } from 'react';
import { ConfirmPreview } from './AIChatDrawer';
import { AIActionPlan } from '../services/aiCompiler';
import { LiveVoice, type LiveStatus } from '../services/liveVoice';

export interface LiveConfirmCardProps {
  actionPlan: AIActionPlan;
  title?: string;
  description?: string;
  impactDetails?: Array<{ label: string; value: string }>;
  isDestructive?: boolean;
  onConfirm?: () => Promise<void> | void;
  onCancel?: () => void;
  onApprove?: () => Promise<void> | void;
  onDecline?: () => void;
  timeoutMs?: number;
}

export const LiveConfirmCard: React.FC<LiveConfirmCardProps> = ({
  actionPlan,
  title = 'Подтверждение опасного действия',
  description = 'Это действие необратимо и требует вашего подтверждения.',
  impactDetails,
  isDestructive = true,
  onConfirm,
  onCancel,
  onApprove,
  onDecline,
  timeoutMs = 120_000,
}) => {
  const settledRef = useRef(false);
  // The timeout fires long after the first render, so it must call the callback
  // from the latest render — a captured `onDecline` would settle against a card
  // the drawer has already replaced (or unmounted), leaving the model waiting.
  // The sync happens in an effect because writing a ref during render is not
  // allowed and would break concurrent rendering.
  const declineRef = useRef<() => void>(() => {});

  const handleDecline = () => {
    if (settledRef.current) return;
    settledRef.current = true;
    (onCancel || onDecline)?.();
  };

  const handleConfirm = async () => {
    if (settledRef.current) return;
    settledRef.current = true;
    if (onConfirm) await onConfirm();
    else if (onApprove) await onApprove();
  };

  useEffect(() => {
    declineRef.current = handleDecline;
  });

  useEffect(() => {
    const timer = setTimeout(() => {
      declineRef.current();
    }, timeoutMs);

    const unsub = LiveVoice.subscribe((status: LiveStatus) => {
      if (status.state === 'idle' || status.state === 'error') {
        declineRef.current();
      }
    });

    return () => {
      clearTimeout(timer);
      unsub();
    };
  }, [timeoutMs]);

  return (
    <div data-testid="live-confirm-card" className="w-full">
      <ConfirmPreview
        actionPlan={actionPlan}
        title={title}
        description={description}
        impactDetails={impactDetails}
        isDestructive={isDestructive}
        onConfirm={handleConfirm}
        onCancel={handleDecline}
      />
    </div>
  );
};
