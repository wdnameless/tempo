import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { joinRoom, roomItemUrl, roomItemToTrack } from '../room';

class FakeSocket {
  static instances: FakeSocket[] = [];
  sent: string[] = [];
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  send(s: string) {
    this.sent.push(s);
  }
  close() {
    this.readyState = 3;
  }
  emit(obj: unknown) {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }
}

describe('room client', () => {
  beforeEach(() => {
    FakeSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeSocket);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function join(over = {}) {
    const events: string[] = [];
    const handle = joinRoom({
      server: 'http://x:3101',
      room: 'r1',
      client: 'me',
      onState: (pos, paused) => events.push(`state:${pos}:${paused}`),
      onQueue: (items, qrev) => events.push(`queue:${items.length}:${qrev}`),
      onPresence: (clients) => events.push(`presence:${clients.join(',')}`),
      onConn: (s) => events.push(`conn:${s}`),
      ...over,
    });
    const sock = FakeSocket.instances[0];
    sock.onopen?.();
    return { handle, sock, events };
  }

  it('hellos, pings, and routes welcome', () => {
    const { sock, events } = join();
    const hello = JSON.parse(sock.sent[0]);
    expect(hello).toMatchObject({ t: 'hello', room: 'r1', client: 'me' });
    expect(JSON.parse(sock.sent[1]).t).toBe('ping');
    sock.emit({
      t: 'welcome',
      state: { pos: 5, paused: false, item: null },
      queue: [{ id: 'q1', kind: 'upload', name: 'a.mp3', sha: 'x', mime: 'audio/mpeg' }],
      qrev: 3,
      clock: { serverTs: Date.now() },
    });
    expect(events).toContain('queue:1:3');
    expect(events).toContain('state:5:false');
  });

  it('ignores malformed messages without throwing', () => {
    const { sock, events } = join();
    const n = events.length;
    sock.emit({ t: 'state', pos: 'NaN', paused: 'yes' });
    sock.emit({ nope: true });
    sock.onmessage?.({ data: '{broken' });
    expect(events.length).toBe(n);
  });

  it('routes state/queue/presence/kicked', () => {
    const { sock, events } = join();
    sock.emit({ t: 'state', pos: 1, paused: true, item: null, serverTs: Date.now() });
    sock.emit({ t: 'queue', patch: [], qrev: 4 });
    sock.emit({ t: 'presence', clients: ['me', 'u2'], host: 'me' });
    sock.emit({ t: 'kicked' });
    expect(events).toContain('state:1:true');
    expect(events).toContain('queue:0:4');
    expect(events).toContain('presence:me,u2');
    expect(events).toContain('conn:kicked');
  });

  it('reconnects with backoff on close', () => {
    vi.useFakeTimers();
    try {
      const { sock, events } = join();
      sock.onclose?.();
      expect(events).toContain('conn:reconnecting');
      vi.advanceTimersByTime(35000);
      expect(FakeSocket.instances.length).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('tick() corrects against last state', () => {
    const { sock, handle } = join();
    const now = Date.now();
    sock.emit({ t: 'state', pos: 10, paused: false, item: null, serverTs: now });
    const c = handle.tick(10);
    expect(c.op).toBe('in-sync');
    const behind = handle.tick(9.5);
    expect(behind.op).toBe('rate');
  });
});

describe('roomItemUrl', () => {
  it('builds upload/live/vk urls', () => {
    expect(roomItemUrl('http://x', 'r', { id: '1', kind: 'upload', name: 'a', sha: 'abc' })).toBe(
      'http://x/api/rooms/r/media/abc',
    );
    expect(roomItemUrl('http://x', 'r', { id: '1', kind: 'live', name: 'L' })).toBe(
      'http://x/api/rooms/r/live/index.m3u8',
    );
    expect(roomItemUrl('http://x', 'r', { id: '1', kind: 'vk', name: 'V', url: 'http://v/x.mp3' })).toBe(
      'http://v/x.mp3',
    );
    expect(roomItemUrl('http://x', 'r', { id: '1', kind: 'vk', name: 'V' })).toBeNull();
  });

  it('roomItemToTrack maps playable items', () => {
    const t = roomItemToTrack('http://x', 'r', { id: 'q1', kind: 'upload', name: 'a', sha: 's', mime: 'audio/mpeg' });
    expect(t).toMatchObject({ id: 'room:q1', name: 'a' });
    expect(roomItemToTrack('http://x', 'r', { id: 'q2', kind: 'vk', name: 'V' })).toBeNull();
  });
});
