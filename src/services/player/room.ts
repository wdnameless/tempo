import { PingService, correct } from './sync';
import type { Track } from './queue';

export interface RoomJoinOpts {
  server: string;
  room: string;
  client: string;
  onState: (pos: number, paused: boolean, item: RoomItem | null) => void;
  onQueue: (items: RoomItem[], qrev: number) => void;
  onPresence: (clients: string[], host: string | null) => void;
  onConn: (status: 'connecting' | 'connected' | 'reconnecting' | 'closed' | 'kicked', detail?: string) => void;
}

export interface RoomItem {
  id: string;
  kind: 'upload' | 'live' | 'vk';
  name: string;
  sha?: string | null;
  mime?: string | null;
  url?: string | null;
}

export interface RoomHandle {
  close: () => void;
  sendState: (pos: number, paused: boolean, item: RoomItem | null, qrev?: number) => void;
  queueOp: (op: object) => void;
  /** Runs one sync correction against last known state; returns drift ms. */
  tick: (clientPos: number) => { op: string; rate: number; seekTo: number; driftMs: number };
  isOpen: () => boolean;
}

function wsUrl(server: string): string {
  const base = server.replace(/\/$/, '');
  if (base.startsWith('ws://') || base.startsWith('wss://')) return `${base}/ws`;
  if (base.startsWith('https://')) return `${base.slice(8)}/ws`.replace(/^/, 'wss://');
  if (base.startsWith('http://')) return `${base.slice(7)}/ws`.replace(/^/, 'ws://');
  return `ws://${base}/ws`;
}

/**
 * Minimal room WS client: hello/welcome, ping/pong clock, state + queue
 * fan-out, backoff reconnect. Transport only — playback stays in the view.
 */

type WsMsg = Record<string, unknown>;

function isObj(v: unknown): v is WsMsg {
  return typeof v === 'object' && v !== null;
}

function asNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function asRoomItem(v: unknown): RoomItem | null {
  if (!isObj(v) || typeof v.id !== 'string' || typeof v.name !== 'string') return null;
  if (v.kind !== 'upload' && v.kind !== 'live' && v.kind !== 'vk') return null;
  return {
    id: v.id,
    kind: v.kind,
    name: v.name,
    sha: typeof v.sha === 'string' ? v.sha : null,
    mime: typeof v.mime === 'string' ? v.mime : null,
    url: typeof v.url === 'string' ? v.url : null,
  };
}
/**
 * Minimal room WS client: hello/welcome, ping/pong clock, state + queue
 * fan-out, backoff reconnect. Transport only — playback stays in the view.
 */
export function joinRoom(opts: RoomJoinOpts): RoomHandle {
  const ping = new PingService();
  let ws: WebSocket | null = null;
  let backoffMs = 1000;
  let dead = false;
  let last: { pos: number; paused: boolean; serverTs: number } = { pos: 0, paused: true, serverTs: Date.now() };

  function connect() {
    if (dead) return;
    opts.onConn('connecting');
    const sock = new WebSocket(wsUrl(opts.server));
    ws = sock;
    sock.onopen = () => {
      backoffMs = 1000;
      opts.onConn('connected');
      sock.send(JSON.stringify({ t: 'hello', room: opts.room, client: opts.client }));
      const t0 = Date.now();
      sock.send(JSON.stringify({ t: 'ping', t0 }));
    };

    sock.onmessage = (ev: MessageEvent) => {
      let m: unknown;
      try {
        m = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (!isObj(m) || typeof m.t !== 'string') return;
      if (m.t === 'welcome' && isObj(m.state) && isObj(m.clock) && Array.isArray(m.queue)) {
        const pos = asNum(m.state.pos) ?? 0;
        const paused = m.state.paused === true;
        const serverTs = asNum(m.clock.serverTs) ?? Date.now();
        const item = 'item' in m.state ? asRoomItem(m.state.item) : null;
        const queue = m.queue.map(asRoomItem).filter((x): x is RoomItem => x !== null);
        const qrev = asNum(m.qrev) ?? 0;
        last = { pos, paused, serverTs };
        opts.onQueue(queue, qrev);
        opts.onState(pos, paused, item);
        sock.send(JSON.stringify({ t: 'ping', t0: Date.now() }));
      } else if (m.t === 'pong') {
        const t0 = asNum(m.t0);
        if (t0 !== null) ping.feedPong(t0, Date.now());
      } else if (m.t === 'state') {
        const pos = asNum(m.pos);
        const serverTs = asNum(m.serverTs);
        if (pos === null || serverTs === null || typeof m.paused !== 'boolean') return;
        const item = 'item' in m ? asRoomItem(m.item) : null;
        last = { pos, paused: m.paused, serverTs };
        opts.onState(pos, m.paused, item);
      } else if (m.t === 'queue' && Array.isArray(m.patch)) {
        const queue = m.patch.map(asRoomItem).filter((x): x is RoomItem => x !== null);
        opts.onQueue(queue, asNum(m.qrev) ?? 0);
      } else if (m.t === 'presence' && Array.isArray(m.clients)) {
        const clients = m.clients.filter((c): c is string => typeof c === 'string');
        const host = typeof m.host === 'string' ? m.host : null;
        opts.onPresence(clients, host);
      } else if (m.t === 'kicked' || m.t === 'closed') {
        opts.onConn(m.t, typeof m.reason === 'string' ? m.reason : '');
        dead = true;
        try {
          sock.close();
        } catch {
          /* closed already */
        }
      }
    };

    sock.onclose = () => {
      if (dead) return;
      opts.onConn('reconnecting');
      const wait = Math.min(30000, backoffMs * (0.5 + Math.random()));
      backoffMs = Math.min(30000, backoffMs * 2);
      window.setTimeout(connect, wait);
    };
  }

  connect();

  return {
    close() {
      dead = true;
      try {
        ws?.close();
      } catch {
        /* already closed */
      }
      ws = null;
    },
    sendState(pos, paused, item, qrev) {
      if (ws?.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ t: 'state', pos, paused, item, ...(qrev !== undefined ? { qrev } : {}) }));
    },
    queueOp(op) {
      if (ws?.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ t: 'queue', ...op }));
    },
    tick(clientPos) {
      return correct(
        { pos: last.pos, paused: last.paused, item: null, serverTs: last.serverTs },
        clientPos,
        ping.getForwardDelayMs(),
        Date.now(),
      );
    },
    isOpen() {
      return ws?.readyState === WebSocket.OPEN;
    },
  };
}

/** Room item → playable URL using the same rules as the web guest. */
export function roomItemUrl(server: string, room: string, item: RoomItem): string | null {
  const base = server.replace(/\/$/, '');
  if (item.kind === 'upload' && item.sha) {
    return `${base}/api/rooms/${encodeURIComponent(room)}/media/${item.sha}`;
  }
  if (item.kind === 'live') {
    return `${base}/api/rooms/${encodeURIComponent(room)}/live/index.m3u8`;
  }
  if (item.kind === 'vk' && item.url) return item.url;
  return null;
}

/** Room item → local Track for the queue FSM. */
export function roomItemToTrack(server: string, room: string, item: RoomItem): Track | null {
  const src = roomItemUrl(server, room, item);
  if (!src) return null;
  return { id: `room:${item.id}`, name: item.name, src, mime: item.mime ?? 'audio/mpeg' };
}
