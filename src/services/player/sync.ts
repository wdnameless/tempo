/**
 * Syncplay-style room sync core. Pure logic — no Video.js, no WebSocket.
 *
 * Contract (interfaces.md): targetPos = broadcastPos + forwardDelay;
 * drift in [50ms, 1.5s] → playbackRate ±5%; drift > 1.5s or manual jump →
 * hard seek. Drift budget <500ms (R19).
 *
 * Clean-room design from the Syncplay protocol idea (no GPL code in tree).
 */

/** Tunables; exported for tests, frozen for v1. */
export const SYNC_TUNE = {
  /** Below this drift: in sync, rate 1.0. */
  epsilonMs: 50,
  /** Above this drift: hard seek instead of rate regulation. */
  seekGateMs: 1500,
  /** Rate push while correcting (1 ± push). */
  ratePush: 0.05,
  /** Ping samples kept for smoothing. */
  pingWindow: 10,
} as const;

export interface RoomStateMsg {
  pos: number;
  paused: boolean;
  item: unknown;
  serverTs: number;
}

export interface Correction {
  /** What the client should do. */
  op: 'in-sync' | 'rate' | 'seek';
  /** Target rate when op === 'rate'. */
  rate: number;
  /** Target position (seconds) when op === 'seek'. */
  seekTo: number;
  /** Signed drift in ms (positive = client behind). */
  driftMs: number;
}

/**
 * NTP-style ping tracker. Client stamps t0, server echoes {t0, serverTs};
 * forward delay ≈ rtt/2, smoothed over a window.
 */
export class PingService {
  private samples: number[] = [];

  /** Feeds one pong; returns smoothed RTT estimate in ms. */
  feedPong(t0: number, nowMs: number): number {
    const rtt = Math.max(0, nowMs - t0);
    this.samples.push(rtt);
    if (this.samples.length > SYNC_TUNE.pingWindow) this.samples.shift();
    return this.getRtt();
  }

  getRtt(): number {
    if (this.samples.length === 0) return 0;
    const sorted = [...this.samples].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }

  /** Estimated one-way server→client delay in ms. */
  getForwardDelayMs(): number {
    return this.getRtt() / 2;
  }
}

/**
 * Computes the correction for one broadcast state.
 *
 * @param msg broadcast state + server timestamp
 * @param clientPos current client position (seconds)
 * @param clientPaused current client paused flag
 * @param forwardDelayMs from PingService
 * @param nowMs local clock now
 */
export function correct(
  msg: RoomStateMsg,
  clientPos: number,
  forwardDelayMs: number,
  nowMs: number,
): Correction {
  // While paused, position is frozen at broadcast time: no clock advance.
  const target = msg.paused
    ? msg.pos
    : msg.pos + (nowMs - msg.serverTs + forwardDelayMs) / 1000;
  const driftMs = (target - clientPos) * 1000;
  const abs = Math.abs(driftMs);

  if (abs <= SYNC_TUNE.epsilonMs) {
    return { op: 'in-sync', rate: 1, seekTo: target, driftMs };
  }
  if (abs > SYNC_TUNE.seekGateMs) {
    return { op: 'seek', rate: 1, seekTo: target, driftMs };
  }
  return {
    op: 'rate',
    rate: driftMs > 0 ? 1 + SYNC_TUNE.ratePush : 1 - SYNC_TUNE.ratePush,
    seekTo: target,
    driftMs,
  };
}
