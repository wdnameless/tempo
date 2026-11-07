// src/services/interview/dualStream.ts
// Pure dual-stream segment tagger and combiner for the TEMPO interview module.

export interface TaggedSegment {
  stream: 'me' | 'them';
  text: string;
  ts: number;
}

export interface LoopbackEvent {
  stream: string;
  text: string;
  is_final?: boolean;
  final?: boolean;
}

/**
 * Checks whether a loopback event represents a final segment.
 */
export function isLoopbackFinal(e: LoopbackEvent): boolean {
  return Boolean(e && (e.final ?? e.is_final));
}

/**
 * Converts batches of microphone finals and loopback events into tagged segments.
 * Only final loopback events (is_final === true) are included.
 * Order is stable per batch: all mic segments ('me') followed by loopback segments ('them').
 */
export function toTaggedSegments(
  micFinals: string[],
  loopEvents: LoopbackEvent[],
  now: number = Date.now(),
): TaggedSegment[] {
  const segments: TaggedSegment[] = [];

  for (const text of micFinals) {
    if (typeof text !== 'string') continue;
    const trimmed = text.trim();
    if (!trimmed) continue;
    segments.push({
      stream: 'me',
      text: trimmed,
      ts: now,
    });
  }

  for (const event of loopEvents) {
    if (!isLoopbackFinal(event)) continue;
    if (typeof event.text !== 'string') continue;
    const trimmed = event.text.trim();
    if (!trimmed) continue;
    segments.push({
      stream: 'them',
      text: trimmed,
      ts: now,
    });
  }

  return segments;
}
