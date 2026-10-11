import { describe, expect, it } from 'vitest';
import { applyRules, type TranslateRule } from '../translateRules';

describe('translateRules service', () => {
  describe('applyRules', () => {
    it('applies rules sequentially in exact order (порядок)', () => {
      const rulesInOrder: TranslateRule[] = [
        { id: '1', find: 'world', replace: 'universe', enabled: true },
        { id: '2', find: 'universe', replace: 'cosmos', enabled: true },
      ];

      const res = applyRules('Hello world', rulesInOrder);
      expect(res.text).toBe('Hello cosmos');
      expect(res.count).toBe(2);

      const rulesReversed: TranslateRule[] = [
        { id: '2', find: 'universe', replace: 'cosmos', enabled: true },
        { id: '1', find: 'world', replace: 'universe', enabled: true },
      ];

      const resReversed = applyRules('Hello world', rulesReversed);
      expect(resReversed.text).toBe('Hello universe');
      expect(resReversed.count).toBe(1);
    });

    it('ignores disabled rules (disabled)', () => {
      const rules: TranslateRule[] = [
        { id: '1', find: 'alpha', replace: 'omega', enabled: false },
        { id: '2', find: 'beta', replace: 'gamma', enabled: true },
        { id: '3', find: 'delta', replace: 'epsilon', enabled: false },
      ];

      const res = applyRules('alpha beta delta', rules);
      expect(res.text).toBe('alpha gamma delta');
      expect(res.count).toBe(1);
    });

    it('handles intersecting and overlapping patterns properly (пересечения)', () => {
      // Overlapping token test: longer token vs shorter substring token
      const rulesLongFirst: TranslateRule[] = [
        { id: '1', find: 'pineapple', replace: 'tropical-fruit', enabled: true },
        { id: '2', find: 'apple', replace: 'pear', enabled: true },
      ];

      const res1 = applyRules('I like pineapple and apple', rulesLongFirst);
      expect(res1.text).toBe('I like tropical-fruit and pear');
      expect(res1.count).toBe(2);

      const rulesShortFirst: TranslateRule[] = [
        { id: '2', find: 'apple', replace: 'pear', enabled: true },
        { id: '1', find: 'pineapple', replace: 'tropical-fruit', enabled: true },
      ];

      // If 'apple' matches inside 'pineapple', it turns into 'pinepear', so 'pineapple' won't match
      const res2 = applyRules('I like pineapple and apple', rulesShortFirst);
      expect(res2.text).toBe('I like pinepear and pear');
      expect(res2.count).toBe(1);
    });

    it('handles empty input and rules gracefully', () => {
      expect(applyRules('', [])).toEqual({ text: '', count: 0 });
      expect(applyRules('No change', [])).toEqual({ text: 'No change', count: 0 });
      expect(
        applyRules('Test', [{ id: '1', find: '', replace: 'X', enabled: true }]),
      ).toEqual({ text: 'Test', count: 0 });
    });
  });
});
