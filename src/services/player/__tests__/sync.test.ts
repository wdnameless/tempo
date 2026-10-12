import { describe, it, expect } from 'vitest';
import { PingService, correct, SYNC_TUNE, type RoomStateMsg } from '../sync';

const msg = (over: Partial<RoomStateMsg> = {}): RoomStateMsg => ({
  pos: 100,
  paused: false,
  item: null,
  serverTs: 10_000,
  ...over,
});

describe('PingService', () => {
  it('returns 0 with no samples', () => {
    const p = new PingService();
    expect(p.getRtt()).toBe(0);
    expect(p.getForwardDelayMs()).toBe(0);
  });

  it('smooths RTT with median over window', () => {
    const p = new PingService();
    for (const rtt of [20, 22, 200, 21, 23]) p.feedPong(0, rtt);
    // Median of [20,21,22,23,200] = 22; spike ignored.
    expect(p.getRtt()).toBe(22);
    expect(p.getForwardDelayMs()).toBe(11);
  });

  it('clamps negative RTT to 0', () => {
    const p = new PingService();
    expect(p.feedPong(1000, 500)).toBe(0);
  });
});

describe('correct', () => {
  it('in-sync within epsilon', () => {
    // Target = 100 + (10_100 - 10_000 + 20)/1000 = 100.12; client 100.1 → 20ms drift.
    const c = correct(msg(), 100.1, 20, 10_100);
    expect(c.op).toBe('in-sync');
    expect(c.rate).toBe(1);
    expect(Math.abs(c.driftMs)).toBeLessThanOrEqual(SYNC_TUNE.epsilonMs);
  });

  it('rate 1.05 when behind, 0.95 when ahead', () => {
    const behind = correct(msg(), 99.5, 20, 10_100); // ~620ms behind
    expect(behind.op).toBe('rate');
    expect(behind.rate).toBeCloseTo(1.05, 5);
    const ahead = correct(msg(), 100.9, 20, 10_100); // ~780ms ahead
    expect(ahead.op).toBe('rate');
    expect(ahead.rate).toBeCloseTo(0.95, 5);
  });

  it('hard seeks beyond the gate', () => {
    const c = correct(msg(), 90, 20, 10_100); // ~10s behind
    expect(c.op).toBe('seek');
    expect(c.seekTo).toBeCloseTo(100.12, 2);
    expect(c.rate).toBe(1);
  });

  it('freezes target while paused (no clock advance)', () => {
    const c = correct(msg({ paused: true }), 99.5, 20, 60_000);
    expect(c.seekTo).toBe(100);
    expect(c.op).toBe('rate'); // 500ms drift → rate, not seek
  });

  it('forward delay shifts target (message age compensation)', () => {
    const noDelay = correct(msg(), 100, 0, 10_000);
    expect(noDelay.driftMs).toBeCloseTo(0, 1);
    const delayed = correct(msg(), 100, 200, 10_000);
    expect(delayed.driftMs).toBeCloseTo(200, 1);
  });

  it('converges: repeated rate corrections close drift under epsilon', () => {
    // Simulate a client 800ms behind, ticking 100ms at rate 1.05.
    let client = 99.32; // target 100.12 → drift +800ms
    let op = '';
    for (let i = 0; i < 40; i++) {
      const c = correct(msg(), client, 20, 10_100);
      op = c.op;
      if (op === 'in-sync') break;
      client += 0.1 * c.rate; // 100ms tick at corrected rate
    }
    expect(op).toBe('in-sync');
    expect(Math.abs(100.12 - client) * 1000).toBeLessThanOrEqual(SYNC_TUNE.epsilonMs);
  });
});
