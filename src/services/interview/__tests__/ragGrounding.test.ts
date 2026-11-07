// src/services/interview/__tests__/ragGrounding.test.ts
import { describe, it, expect } from 'vitest';
import { buildPrompt } from '../answers';

describe('RAG grounding memory prompt assembly', () => {
  it('places Memory block AFTER Rules and BEFORE length-constraint', () => {
    const prompt = buildPrompt({
      question: 'What is your experience with microservices?',
      rules: ['Always highlight system resilience', 'Be concise and direct'],
      memory: ['Led migration from monolith to 15 microservices at PreviousCorp'],
      lang: 'en',
    });

    expect(prompt.system).toContain('Rules:\n- Always highlight system resilience\n- Be concise and direct');
    expect(prompt.system).toContain('Memory:\n- Led migration from monolith to 15 microservices at PreviousCorp');
    expect(prompt.system).toContain('Constraint: keep the answer concise');

    const rulesIdx = prompt.system.indexOf('Rules:');
    const memoryIdx = prompt.system.indexOf('Memory:');
    const constraintIdx = prompt.system.indexOf('Constraint:');

    expect(rulesIdx).toBeGreaterThanOrEqual(0);
    expect(memoryIdx).toBeGreaterThan(rulesIdx);
    expect(constraintIdx).toBeGreaterThan(memoryIdx);
  });

  it('places Memory block BEFORE length-constraint when rules are absent', () => {
    const prompt = buildPrompt({
      question: 'Describe concurrency in Go',
      memory: ['Candidate previously built a goroutine pool worker system'],
      lang: 'ru',
    });

    expect(prompt.system).not.toContain('Rules:');
    expect(prompt.system).toContain('Memory:\n- Candidate previously built a goroutine pool worker system');
    expect(prompt.system).toContain('Ограничение:');

    const memoryIdx = prompt.system.indexOf('Memory:');
    const constraintIdx = prompt.system.indexOf('Ограничение:');

    expect(memoryIdx).toBeGreaterThanOrEqual(0);
    expect(constraintIdx).toBeGreaterThan(memoryIdx);
  });

  it('enforces maximum 3 items cap', () => {
    const prompt = buildPrompt({
      question: 'Tell me about databases',
      memory: [
        'Memory item 1: PostgreSQL indexing',
        'Memory item 2: Redis caching layer',
        'Memory item 3: ClickHouse analytics',
        'Memory item 4: Cassandra distributed tables',
      ],
    });

    expect(prompt.system).toContain('Memory item 1: PostgreSQL indexing');
    expect(prompt.system).toContain('Memory item 2: Redis caching layer');
    expect(prompt.system).toContain('Memory item 3: ClickHouse analytics');
    expect(prompt.system).not.toContain('Memory item 4: Cassandra distributed tables');
  });

  it('caps each memory item to at most 500 characters', () => {
    const longMemory = 'A'.repeat(600);
    const normalMemory = 'Short snippet';

    const prompt = buildPrompt({
      question: 'Explain garbage collection',
      memory: [longMemory, normalMemory],
    });

    expect(prompt.system).toContain('Memory:');
    const memorySection = prompt.system.split('Memory:\n')[1].split('\nОграничение:')[0];
    const lines = memorySection.split('\n');

    expect(lines).toHaveLength(2);
    // Line starts with "- " (2 chars) + at most 500 chars of snippet
    expect(lines[0].replace(/^- /, '').length).toBe(500);
    expect(lines[0]).toBe(`- ${'A'.repeat(500)}`);
    expect(lines[1]).toBe('- Short snippet');
  });

  it('skips empty and whitespace-only memory entries', () => {
    const prompt = buildPrompt({
      question: 'Explain CI/CD pipelines',
      memory: [
        '',
        '   ',
        null as unknown as string,
        undefined as unknown as string,
        'Configured GitHub Actions with matrix builds',
        '   ',
      ],
    });

    expect(prompt.system).toContain('Memory:\n- Configured GitHub Actions with matrix builds');
    const memorySection = prompt.system.split('Memory:\n')[1].split('\nОграничение:')[0];
    const lines = memorySection.split('\n');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe('- Configured GitHub Actions with matrix builds');
  });

  it('omits Memory block entirely if memory input is empty or contains only empties', () => {
    const promptEmpty = buildPrompt({
      question: 'Explain CI/CD pipelines',
      memory: [],
    });
    expect(promptEmpty.system).not.toContain('Memory:');

    const promptWhitespaces = buildPrompt({
      question: 'Explain CI/CD pipelines',
      memory: ['   ', '', '  \n  '],
    });
    expect(promptWhitespaces.system).not.toContain('Memory:');

    const promptUndefined = buildPrompt({
      question: 'Explain CI/CD pipelines',
    });
    expect(promptUndefined.system).not.toContain('Memory:');
  });

  it('is pure and does not mutate the passed memory array', () => {
    const originalMemory = ['First fact', 'Second fact', 'Third fact'];
    const frozenCopy = [...originalMemory];

    buildPrompt({
      question: 'Test purity',
      memory: originalMemory,
    });

    expect(originalMemory).toEqual(frozenCopy);
  });
});
