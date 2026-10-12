/** Pure queue state machine for the player. No React, no Video.js. */

export interface Track {
  /** Stable id: `import:<assets-path>` or `local:<name>-<size>-<mtime>`. */
  id: string;
  name: string;
  /** Playable URL: convertFileSrc output or object URL. */
  src: string;
  mime: string;
}

export interface QueueState {
  items: Track[];
  /** Index into items, -1 when empty. */
  currentIndex: number;
}

export function createQueue(items: Track[] = [], currentIndex = 0): QueueState {
  if (items.length === 0) return { items: [], currentIndex: -1 };
  const clamped = Math.min(Math.max(currentIndex, 0), items.length - 1);
  return { items: [...items], currentIndex: clamped };
}

export function currentTrack(q: QueueState): Track | null {
  if (q.currentIndex < 0 || q.currentIndex >= q.items.length) return null;
  return q.items[q.currentIndex];
}

/** Advance; wraps to head. Empty queue stays put. */
export function next(q: QueueState): QueueState {
  if (q.items.length === 0) return q;
  return { items: q.items, currentIndex: (q.currentIndex + 1) % q.items.length };
}

export function prev(q: QueueState): QueueState {
  if (q.items.length === 0) return q;
  return {
    items: q.items,
    currentIndex: (q.currentIndex - 1 + q.items.length) % q.items.length,
  };
}

export function addTracks(q: QueueState, tracks: Track[]): QueueState {
  if (tracks.length === 0) return q;
  const items = [...q.items, ...tracks];
  return { items, currentIndex: q.currentIndex < 0 ? 0 : q.currentIndex };
}

export function removeAt(q: QueueState, index: number): QueueState {
  if (index < 0 || index >= q.items.length) return q;
  const items = q.items.filter((_, i) => i !== index);
  if (items.length === 0) return { items, currentIndex: -1 };
  let currentIndex = q.currentIndex;
  if (index < currentIndex) currentIndex -= 1;
  else if (index === currentIndex) currentIndex = Math.min(currentIndex, items.length - 1);
  return { items, currentIndex };
}

export function moveTrack(q: QueueState, from: number, to: number): QueueState {
  if (from < 0 || from >= q.items.length || to < 0 || to >= q.items.length || from === to) return q;
  const items = [...q.items];
  const [t] = items.splice(from, 1);
  items.splice(to, 0, t);
  let currentIndex = q.currentIndex;
  if (q.currentIndex === from) currentIndex = to;
  else if (from < q.currentIndex && q.currentIndex <= to) currentIndex -= 1;
  else if (to <= q.currentIndex && q.currentIndex < from) currentIndex += 1;
  return { items, currentIndex };
}

export function jumpTo(q: QueueState, index: number): QueueState {
  if (index < 0 || index >= q.items.length) return q;
  return { items: q.items, currentIndex: index };
}

export function clearQueue(): QueueState {
  return { items: [], currentIndex: -1 };
}
