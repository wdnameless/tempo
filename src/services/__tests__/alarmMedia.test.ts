import { describe, it, expect, beforeEach } from 'vitest';
import {
  detectMediaKind,
  getAlarmMedia,
  parseScheduleLocally,
  resolveAlarmMediaSrc,
  setAlarmMedia,
} from '../alarmMedia';

describe('alarmMedia service', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('detects image, gif, and video extensions accurately', () => {
    expect(detectMediaKind('C:\\pics\\morning.png')).toBe('image');
    expect(detectMediaKind('https://example.com/party.gif?v=2')).toBe('gif');
    expect(detectMediaKind('D:\\clips\\stretch.mp4')).toBe('video');
    expect(detectMediaKind('workout.webm')).toBe('video');
  });

  it('persists and clears per-alarm media attachments', () => {
    expect(getAlarmMedia('a1')).toBeNull();
    setAlarmMedia('a1', {
      src: 'https://example.com/demo.gif',
      kind: 'gif',
      name: 'demo.gif',
    });
    expect(getAlarmMedia('a1')).toEqual({
      src: 'https://example.com/demo.gif',
      kind: 'gif',
      name: 'demo.gif',
    });
    expect(resolveAlarmMediaSrc('https://example.com/demo.gif')).toBe('https://example.com/demo.gif');

    setAlarmMedia('a1', null);
    expect(getAlarmMedia('a1')).toBeNull();
  });

  it('parses natural-language task descriptions into structured alarm drafts', () => {
    const drafts = parseScheduleLocally(
      'в 08:30 утренняя зарядка каждый день; в 10:00 созвон с командой по будням; 18:45 подвести итоги дня',
    );
    expect(drafts).toHaveLength(3);
    expect(drafts[0]).toMatchObject({ time: '08:30', repeat: 'daily' });
    expect(drafts[0].label).toContain('утренняя зарядка');
    expect(drafts[1]).toMatchObject({ time: '10:00', repeat: 'days', days: [1, 2, 3, 4, 5] });
    expect(drafts[2]).toMatchObject({ time: '18:45', repeat: 'once' });
  });
});
