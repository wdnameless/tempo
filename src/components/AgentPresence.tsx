// src/components/AgentPresence.tsx
// Gemini-style fluid voice orb presence wrapper preserving the AgentPresence contract.

import React from 'react';
import { GeminiLiveOrb, type GeminiOrbState } from './GeminiLiveOrb';

export type AgentPresenceState = GeminiOrbState;

export interface AgentPresenceProps {
  /** Smoothed audio output/input level 0..1. `null` while unknown. */
  level: number | null;
  state: AgentPresenceState;
  /** Canvas box size in CSS pixels. */
  size?: number;
  onClick?: () => void;
}

export const AgentPresence: React.FC<AgentPresenceProps> = ({
  level,
  state,
  size = 72,
  onClick,
}) => (
  <GeminiLiveOrb
    level={level}
    state={state}
    size={size}
    onClick={onClick}
    testId="agent-presence"
    ariaLabel={`agent ${state}`}
  />
);

export default AgentPresence;
