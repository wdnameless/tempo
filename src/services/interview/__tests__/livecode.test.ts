// src/services/interview/__tests__/livecode.test.ts
import { describe, it, expect } from 'vitest';
import { splitThought, parseLivecode, detectAnswerMode } from '../livecode';

describe('splitThought', () => {
  it('extracts thought inside <think>...</think> and preserves spoken answer', () => {
    const text = '<think>Analyzing the array bounds and edge cases.</think>We can solve this using two pointers.';
    const result = splitThought(text);
    expect(result.thought).toBe('Analyzing the array bounds and edge cases.');
    expect(result.spoken).toBe('We can solve this using two pointers.');
  });

  it('handles multi-line thought and spoken content', () => {
    const text = `<think>
Step 1: Check inputs.
Step 2: Initialize hash map.
</think>
Here is the optimal approach for your problem.`;
    const result = splitThought(text);
    expect(result.thought).toBe('Step 1: Check inputs.\nStep 2: Initialize hash map.');
    expect(result.spoken).toBe('Here is the optimal approach for your problem.');
  });

  it('handles streaming unclosed <think> tag gracefully', () => {
    const text = '<think>Still reasoning about the graph traversal...';
    const result = splitThought(text);
    expect(result.thought).toBe('Still reasoning about the graph traversal...');
    expect(result.spoken).toBe('');
  });

  it('returns empty thought and full text when no <think> tag present', () => {
    const text = 'Direct spoken answer without reasoning.';
    const result = splitThought(text);
    expect(result.thought).toBe('');
    expect(result.spoken).toBe('Direct spoken answer without reasoning.');
  });

  it('handles text before <think> and after </think>', () => {
    const text = 'Preamble note <think>Internal logic</think> Final answer';
    const result = splitThought(text);
    expect(result.thought).toBe('Internal logic');
    expect(result.spoken).toBe('Preamble note\n\nFinal answer');
  });

  it('handles empty input', () => {
    expect(splitThought('')).toEqual({ thought: '', spoken: '' });
  });
});

describe('parseLivecode', () => {
  it('parses plan line, fenced code, language, and narration', () => {
    const text = `We will iterate over the array with two pointers.
\`\`\`typescript
export function twoSum(nums: number[], target: number): number[] {
  const map = new Map<number, number>();
  for (let i = 0; i < nums.length; i++) {
    const diff = target - nums[i];
    if (map.has(diff)) return [map.get(diff)!, i];
    map.set(nums[i], i);
  }
  return [];
}
\`\`\`
This achieves O(n) time complexity and O(n) space complexity.`;

    const result = parseLivecode(text);
    expect(result.plan).toBe('We will iterate over the array with two pointers.');
    expect(result.language).toBe('typescript');
    expect(result.code).toContain('export function twoSum');
    expect(result.code).toContain('  const map = new Map<number, number>();'); // Indent preserved!
    expect(result.narration).toBe('This achieves O(n) time complexity and O(n) space complexity.');
  });

  it('handles streaming unclosed code block', () => {
    const text = `First initialize the result array.
\`\`\`python
def search(arr, target):
    left, right = 0, len(arr) - 1`;

    const result = parseLivecode(text);
    expect(result.plan).toBe('First initialize the result array.');
    expect(result.language).toBe('python');
    expect(result.code).toBe('def search(arr, target):\n    left, right = 0, len(arr) - 1');
    expect(result.narration).toBe('');
  });

  it('handles code block without plan line', () => {
    const text = `\`\`\`json
{ "status": "ok" }
\`\`\`
Server returned success status.`;

    const result = parseLivecode(text);
    expect(result.plan).toBe('');
    expect(result.language).toBe('json');
    expect(result.code).toBe('{ "status": "ok" }');
    expect(result.narration).toBe('Server returned success status.');
  });

  it('handles text without code block as narration', () => {
    const text = 'No code here, just a verbal explanation.';
    const result = parseLivecode(text);
    expect(result.plan).toBe('');
    expect(result.code).toBe('');
    expect(result.language).toBeUndefined();
    expect(result.narration).toBe('No code here, just a verbal explanation.');
  });

  it('handles empty input', () => {
    expect(parseLivecode('')).toEqual({ plan: '', code: '', narration: '' });
  });
});

describe('detectAnswerMode', () => {
  it('detects thought mode when <think> tag is present and non-empty', () => {
    const text = '<think>Reasoning step</think>Spoken answer';
    expect(detectAnswerMode(text)).toBe('thought');
  });

  it('detects livecode mode when code fence is present', () => {
    const text = 'Plan line\n```python\nprint("hello")\n```\nExplanation';
    expect(detectAnswerMode(text)).toBe('livecode');
  });

  it('defaults to interview mode for standard text without thought or code fences', () => {
    const text = 'Standard interview verbal response.';
    expect(detectAnswerMode(text)).toBe('interview');
  });

  it('handles empty input cleanly by returning interview', () => {
    expect(detectAnswerMode('')).toBe('interview');
  });
});
