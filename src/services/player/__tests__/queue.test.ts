import { describe, it, expect } from 'vitest';
import {
  createQueue, currentTrack, next, prev, addTracks, removeAt, moveTrack, jumpTo, clearQueue,
  type Track,
} from '../queue';

const t = (id: string): Track => ({ id, name: id, src: `s:${id}`, mime: 'audio/mpeg' });

describe('queue', () => {
  it('empty queue has no current and ignores advance', () => {
    const q = createQueue();
    expect(currentTrack(q)).toBeNull();
    expect(next(q)).toBe(q);
    expect(prev(q)).toBe(q);
  });

  it('wraps next/prev around ends', () => {
    const q = createQueue([t('a'), t('b')]);
    expect(currentTrack(next(next(q)))?.id).toBe('a');
    expect(currentTrack(prev(q))?.id).toBe('b');
  });

  it('addTracks starts an empty queue at head', () => {
    const q = addTracks(createQueue(), [t('a')]);
    expect(q.currentIndex).toBe(0);
    expect(addTracks(q, [])).toBe(q);
  });

  it('removeAt keeps current pointing at the same track', () => {
    const q = createQueue([t('a'), t('b'), t('c')], 1);
    expect(currentTrack(removeAt(q, 0))?.id).toBe('b');
    expect(currentTrack(removeAt(q, 2))?.id).toBe('b');
    // Removing current falls to the next occupant of the slot.
    expect(currentTrack(removeAt(q, 1))?.id).toBe('c');
    expect(removeAt(createQueue([t('a')]), 0)).toEqual({ items: [], currentIndex: -1 });
    expect(removeAt(q, 9)).toBe(q);
  });

  it('moveTrack carries current along', () => {
    const q = createQueue([t('a'), t('b'), t('c')], 0);
    const moved = moveTrack(q, 0, 2);
    expect(moved.items.map((x) => x.id)).toEqual(['b', 'c', 'a']);
    expect(currentTrack(moved)?.id).toBe('a');
    expect(moveTrack(q, 0, 0)).toBe(q);
    expect(moveTrack(q, -1, 2)).toBe(q);
  });

  it('jumpTo/clear clamp and reset', () => {
    const q = createQueue([t('a'), t('b')]);
    expect(jumpTo(q, 1).currentIndex).toBe(1);
    expect(jumpTo(q, 5)).toBe(q);
    expect(clearQueue()).toEqual({ items: [], currentIndex: -1 });
  });
});
