// src/services/interview/__tests__/dualStream.test.ts
import { describe, it, expect } from 'vitest';
import {
  isLoopbackFinal,
  toTaggedSegments,
  type LoopbackEvent,
} from '../dualStream';

describe('dualStream', () => {
  describe('isLoopbackFinal', () => {
    it('returns true when is_final is true', () => {
      const event: LoopbackEvent = {
        stream: 'loopback',
        text: 'Final transcript',
        is_final: true,
      };
      expect(isLoopbackFinal(event)).toBe(true);
    });

    it('returns false when is_final is false', () => {
      const event: LoopbackEvent = {
        stream: 'loopback',
        text: 'Partial transcript',
        is_final: false,
      };
      expect(isLoopbackFinal(event)).toBe(false);
    });

    it('returns true when final is true (Rust serde rename parity)', () => {
      const event: LoopbackEvent = {
        stream: 'loopback',
        text: 'Final transcript',
        final: true,
      };
      expect(isLoopbackFinal(event)).toBe(true);
    });

    it('returns false when final is false', () => {
      const event: LoopbackEvent = {
        stream: 'loopback',
        text: 'Partial transcript',
        final: false,
      };
      expect(isLoopbackFinal(event)).toBe(false);
    });

    it('prioritizes final over is_final when both are provided', () => {
      const eventA: LoopbackEvent = {
        stream: 'loopback',
        text: 'Transcript',
        final: false,
        is_final: true,
      };
      expect(isLoopbackFinal(eventA)).toBe(false);

      const eventB: LoopbackEvent = {
        stream: 'loopback',
        text: 'Transcript',
        final: true,
        is_final: false,
      };
      expect(isLoopbackFinal(eventB)).toBe(true);
    });

    it('returns false for null or undefined values', () => {
      expect(isLoopbackFinal(null as unknown as LoopbackEvent)).toBe(false);
      expect(isLoopbackFinal(undefined as unknown as LoopbackEvent)).toBe(false);
    });
  });

  describe('toTaggedSegments', () => {
    it('returns empty array when given empty inputs', () => {
      expect(toTaggedSegments([], [], 12345)).toEqual([]);
    });

    it('tags mic finals as stream "me" with provided timestamp', () => {
      const micFinals = ['Привет', 'Я готов к интервью'];
      const fixedTs = 1700000000000;

      const segments = toTaggedSegments(micFinals, [], fixedTs);

      expect(segments).toEqual([
        { stream: 'me', text: 'Привет', ts: fixedTs },
        { stream: 'me', text: 'Я готов к интервью', ts: fixedTs },
      ]);
    });

    it('includes only final loopback events and tags them as "them"', () => {
      const loopEvents: LoopbackEvent[] = [
        { stream: 'interviewer', text: 'Расскажите о себе', is_final: true },
        { stream: 'interviewer', text: 'какой опыт...', is_final: false },
        { stream: 'interviewer', text: 'в TypeScript?', is_final: true },
      ];
      const fixedTs = 1700000005000;

      const segments = toTaggedSegments([], loopEvents, fixedTs);

      expect(segments).toEqual([
        { stream: 'them', text: 'Расскажите о себе', ts: fixedTs },
        { stream: 'them', text: 'в TypeScript?', ts: fixedTs },
      ]);
    });

    it('includes loopback events using "final" key from Rust serde rename', () => {
      const loopEvents: LoopbackEvent[] = [
        { stream: 'interviewer', text: 'Первый вопрос', final: true },
        { stream: 'interviewer', text: 'не завершено', final: false },
        { stream: 'interviewer', text: 'Второй вопрос', final: true },
      ];
      const fixedTs = 1700000006000;

      const segments = toTaggedSegments([], loopEvents, fixedTs);

      expect(segments).toEqual([
        { stream: 'them', text: 'Первый вопрос', ts: fixedTs },
        { stream: 'them', text: 'Второй вопрос', ts: fixedTs },
      ]);
    });

    it('maintains stable mic-then-loop ordering per batch', () => {
      const micFinals = ['Мой ответ готов'];
      const loopEvents: LoopbackEvent[] = [
        { stream: 'loopback', text: 'Следующий вопрос', is_final: true },
        { stream: 'loopback', text: 'пропущено', is_final: false },
      ];
      const fixedTs = 1700000010000;

      const segments = toTaggedSegments(micFinals, loopEvents, fixedTs);

      expect(segments).toEqual([
        { stream: 'me', text: 'Мой ответ готов', ts: fixedTs },
        { stream: 'them', text: 'Следующий вопрос', ts: fixedTs },
      ]);
    });

    it('filters out empty or whitespace-only strings', () => {
      const micFinals = ['   ', 'Валидный текст', ''];
      const loopEvents: LoopbackEvent[] = [
        { stream: 'loopback', text: '   ', is_final: true },
        { stream: 'loopback', text: 'Вопрос', is_final: true },
      ];

      const segments = toTaggedSegments(micFinals, loopEvents, 1000);

      expect(segments).toEqual([
        { stream: 'me', text: 'Валидный текст', ts: 1000 },
        { stream: 'them', text: 'Вопрос', ts: 1000 },
      ]);
    });

    it('defaults now to Date.now() when timestamp is omitted', () => {
      const before = Date.now();
      const segments = toTaggedSegments(['Тест'], []);
      const after = Date.now();

      expect(segments).toHaveLength(1);
      expect(segments[0].ts).toBeGreaterThanOrEqual(before);
      expect(segments[0].ts).toBeLessThanOrEqual(after);
    });
  });
});
