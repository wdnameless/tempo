// src/services/interview/__tests__/answers.test.ts
import { describe, it, expect, vi } from 'vitest';
import {
  buildPrompt,
  streamAnswer,
  extractRuleCandidate,
  sanitizeErrorMessage,
  BUILTIN_PROMPTS,
  type Turn,
} from '../answers';
import { SCENARIO_PROFILES } from '../session';

describe('interview answers service', () => {
  describe('buildPrompt', () => {
    it('uses built-in prompt when base is not supplied', () => {
      const promptRu = buildPrompt({
        scenario: 'interview',
        question: 'Что такое event loop?',
        lang: 'ru',
      });

      expect(promptRu.system).toContain(BUILTIN_PROMPTS.interview.ru);
      expect(promptRu.system).toContain(`до ~${SCENARIO_PROFILES.interview.answerLen} символов`);
      expect(promptRu.user).toBe('Что такое event loop?');

      const promptEn = buildPrompt({
        scenario: 'code',
        question: 'Write a debounce function',
        lang: 'en',
      });

      expect(promptEn.system).toContain(BUILTIN_PROMPTS.code.en);
      expect(promptEn.system).toContain(`under ~${SCENARIO_PROFILES.code.answerLen} characters`);
      expect(promptEn.user).toBe('Write a debounce function');
    });

    it('uses custom base prompt when provided', () => {
      const customBase = 'You are a staff Rust systems programmer.';
      const prompt = buildPrompt({
        scenario: 'interview',
        base: customBase,
        question: 'Explain Arc and Mutex',
        lang: 'en',
      });

      expect(prompt.system).toContain(customBase);
      expect(prompt.system).not.toContain(BUILTIN_PROMPTS.interview.en);
      expect(prompt.system).toContain(`under ~${SCENARIO_PROFILES.interview.answerLen} characters`);
    });

    it('lands default prompt body in system prompt when base is supplied', () => {
      const defaultPromptBody = 'Custom default template prompt body';
      const prompt = buildPrompt({
        scenario: 'chat',
        base: defaultPromptBody,
        question: 'Hello world',
        lang: 'ru',
      });

      expect(prompt.system.startsWith(defaultPromptBody)).toBe(true);
      expect(prompt.system).not.toContain(BUILTIN_PROMPTS.chat.ru);
    });

    it('enforces history cap based on scenario profile', () => {
      const turns: Turn[] = [];
      for (let i = 1; i <= 20; i++) {
        turns.push({ role: 'question', text: `Question ${i}` });
        turns.push({ role: 'answer', text: `Answer ${i}` });
      }

      // 'code' scenario has maxHistory = 8
      const prompt = buildPrompt({
        scenario: 'code',
        history: turns,
        question: 'Current question',
      });

      expect(SCENARIO_PROFILES.code.maxHistory).toBe(8);

      // Context should contain only the last 8 turns (Question 17..20, Answer 17..20)
      expect(prompt.user).toContain('Context:');
      expect(prompt.user).toContain('Current Question:\nCurrent question');
      expect(prompt.user).toContain('Q: Question 20');
      expect(prompt.user).toContain('A: Answer 20');
      expect(prompt.user).not.toContain('Question 1\n');
      expect(prompt.user).not.toContain('Question 10\n');
    });

    it('formats note turns in context', () => {
      const history: Turn[] = [
        { role: 'question', text: 'Как дела?' },
        { role: 'note', text: 'Кандидат волнуется' },
        { role: 'answer', text: 'Все хорошо' },
      ];

      const prompt = buildPrompt({
        scenario: 'chat',
        history,
        question: 'Продолжим?',
      });

      expect(prompt.user).toContain('Q: Как дела?');
      expect(prompt.user).toContain('Note: Кандидат волнуется');
      expect(prompt.user).toContain('A: Все хорошо');
    });

    it('leaves user prompt unchanged when context is omitted or empty', () => {
      const noContext = buildPrompt({
        question: 'Single standalone question',
      });
      expect(noContext.user).toBe('Single standalone question');

      const emptyContext = buildPrompt({
        question: 'Single standalone question',
        context: [],
      });
      expect(emptyContext.user).toBe('Single standalone question');

      const withHistoryNoContext = buildPrompt({
        history: [{ role: 'question', text: 'Prior question' }],
        question: 'Follow up',
        context: [],
      });
      expect(withHistoryNoContext.user).toBe('Context:\nQ: Prior question\n\nCurrent Question:\nFollow up');
    });

    it('injects Reference block before history with exact order', () => {
      const prompt = buildPrompt({
        context: ['Architecture Guidelines: keep modules deep.', 'Domain rules: zero allocation.'],
        history: [
          { role: 'question', text: 'How do we design this?' },
          { role: 'answer', text: 'Use a narrow interface.' },
        ],
        question: 'What about data storage?',
      });

      const expected =
        'Reference:\n' +
        'Architecture Guidelines: keep modules deep.\n\n' +
        'Domain rules: zero allocation.\n\n' +
        'Context:\n' +
        'Q: How do we design this?\n' +
        'A: Use a narrow interface.\n\n' +
        'Current Question:\n' +
        'What about data storage?';

      expect(prompt.user).toBe(expected);
    });

    it('formats Reference block without history', () => {
      const prompt = buildPrompt({
        context: ['Single reference doc content.'],
        question: 'How does it work?',
      });

      const expected =
        'Reference:\n' +
        'Single reference doc content.\n\n' +
        'Current Question:\n' +
        'How does it work?';

      expect(prompt.user).toBe(expected);
    });

    it('enforces 4000 char per-doc cap and appends truncation marker', () => {
      const longDoc = 'A'.repeat(4500);
      const shortDoc = 'B'.repeat(100);

      const prompt = buildPrompt({
        context: [longDoc, shortDoc],
        question: 'Explain this doc',
      });

      const expectedLong = 'A'.repeat(4000) + '…[truncated]';
      expect(prompt.user).toContain(expectedLong);
      expect(prompt.user).toContain(shortDoc);
      expect(prompt.user).not.toContain('A'.repeat(4001));
    });

    it('skips empty and whitespace-only documents in context', () => {
      const prompt = buildPrompt({
        context: ['', '   ', '   Valid document text   ', '\n\t  '],
        question: 'Test question',
      });

      expect(prompt.user).toBe(
        'Reference:\n' +
        'Valid document text\n\n' +
        'Current Question:\n' +
        'Test question'
      );

      const allEmptyPrompt = buildPrompt({
        context: ['', '   ', '\n'],
        question: 'Bare question',
      });
      expect(allEmptyPrompt.user).toBe('Bare question');
    });

    it('injects Rules block into system prompt after base and before length constraint', () => {
      const prompt = buildPrompt({
        scenario: 'interview',
        base: 'Base prompt instructions.',
        rules: ['Speak in concise bullet points', 'Avoid buzzwords'],
        question: 'Explain RAII',
        lang: 'en',
      });

      expect(prompt.system).toContain('Base prompt instructions.');
      expect(prompt.system).toContain('Rules:\n- Speak in concise bullet points\n- Avoid buzzwords');
      expect(prompt.system).toContain('Constraint: keep the answer concise');

      // Check ordering: base -> rules -> constraint
      const baseIdx = prompt.system.indexOf('Base prompt instructions.');
      const rulesIdx = prompt.system.indexOf('Rules:\n- Speak in concise bullet points');
      const constraintIdx = prompt.system.indexOf('Constraint: keep the answer concise');

      expect(baseIdx).toBeLessThan(rulesIdx);
      expect(rulesIdx).toBeLessThan(constraintIdx);
    });

    it('skips empty and whitespace-only rules', () => {
      const prompt = buildPrompt({
        rules: ['', '   ', 'Rule A', '\n\t', 'Rule B'],
        question: 'Any question',
      });

      expect(prompt.system).toContain('Rules:\n- Rule A\n- Rule B');
      expect(prompt.system).not.toContain('- \n');
    });

    it('enforces maximum 5 rules limit', () => {
      const prompt = buildPrompt({
        rules: ['Rule 1', 'Rule 2', 'Rule 3', 'Rule 4', 'Rule 5', 'Rule 6', 'Rule 7'],
        question: 'Any question',
      });

      expect(prompt.system).toContain('Rule 1');
      expect(prompt.system).toContain('Rule 5');
      expect(prompt.system).not.toContain('Rule 6');
      expect(prompt.system).not.toContain('Rule 7');
    });

    it('truncates rules exceeding 500 characters and appends ellipsis', () => {
      const longRule = 'X'.repeat(600);
      const prompt = buildPrompt({
        rules: [longRule],
        question: 'Any question',
      });

      const expectedRule = `${'X'.repeat(500)}…`;
      expect(prompt.system).toContain(`Rules:\n- ${expectedRule}`);
    });

    it('leaves system prompt without Rules block when rules is omitted or empty', () => {
      const prompt = buildPrompt({
        question: 'Simple question',
      });

      expect(prompt.system).not.toContain('Rules:');
    });

    it('injects enabled style rules with feedback or candidate source into Rules block', () => {
      const prompt = buildPrompt({
        question: 'Refactor this module',
        rules: [
          { text: 'Avoid verbose filler', source: 'feedback', enabled: true },
          { text: 'Prefer functional style', source: 'candidate', enabled: true },
          { text: 'Disabled old rule', source: 'feedback', enabled: false },
          { text: 'Unknown source rule', source: 'unsupported_src', enabled: true },
        ],
      });

      expect(prompt.system).toContain('Rules:\n- Avoid verbose filler\n- Prefer functional style');
      expect(prompt.system).not.toContain('Disabled old rule');
      expect(prompt.system).not.toContain('Unknown source rule');
    });

    it('merges styleRules alongside rules without creating a separate block', () => {
      const prompt = buildPrompt({
        question: 'Any question',
        rules: ['Manual rule A'],
        styleRules: [{ text: 'Keep answers concise', source: 'feedback', enabled: true }],
      });

      expect(prompt.system).toContain('Rules:\n- Manual rule A\n- Keep answers concise');
      expect(prompt.system).not.toContain('Style Rules:');
    });

    it('appends thought mode instructions instructing <think> reasoning and spoken answer', () => {
      const promptRu = buildPrompt({
        question: 'Как оптимизировать SQL запрос?',
        mode: 'thought',
        lang: 'ru',
      });
      expect(promptRu.system).toContain('<think>...</think>');
      expect(promptRu.system).toContain('голосовой ответ');

      const promptEn = buildPrompt({
        question: 'How to optimize SQL query?',
        mode: 'thought',
        lang: 'en',
      });
      expect(promptEn.system).toContain('<think>...</think>');
      expect(promptEn.system).toContain('spoken answer');
    });

    it('appends livecode mode instructions instructing plan sentence, fenced code and explanation', () => {
      const promptRu = buildPrompt({
        question: 'Напиши binary search',
        mode: 'livecode',
        lang: 'ru',
      });
      expect(promptRu.system).toContain('планом решения');
      expect(promptRu.system).toContain('```...```');
      expect(promptRu.system).toContain('устное пояснение');

      const promptEn = buildPrompt({
        question: 'Write binary search',
        mode: 'livecode',
        lang: 'en',
      });
      expect(promptEn.system).toContain('plan');
      expect(promptEn.system).toContain('```...```');
      expect(promptEn.system).toContain('spoken explanation');
    });

    it('defaults to interview mode without thought/code format instructions', () => {
      const prompt = buildPrompt({
        question: 'Simple question',
        mode: 'interview',
      });
      expect(prompt.system).not.toContain('<think>');
      expect(prompt.system).not.toContain('```...```');
    });
  });

  describe('extractRuleCandidate', () => {
    it('extracts candidate from Russian imperative sentences with надо, нужно, лучше', () => {
      expect(extractRuleCandidate('Надо отвечать короче и без воды.')).toBe('Надо отвечать короче и без воды');
      expect(extractRuleCandidate('Здесь нужно использовать мемоизацию')).toBe('Здесь нужно использовать мемоизацию');
      expect(extractRuleCandidate('Лучше приводить практические примеры')).toBe('Лучше приводить практические примеры');
    });

    it('extracts candidate from English directive sentences with should and must', () => {
      expect(extractRuleCandidate('You should keep answers under 2 minutes.')).toBe('You should keep answers under 2 minutes');
      expect(extractRuleCandidate('Candidate must explain Big-O complexity')).toBe('Candidate must explain Big-O complexity');
    });

    it('returns null for non-directive questions or empty text', () => {
      expect(extractRuleCandidate('Расскажите о себе?')).toBeNull();
      expect(extractRuleCandidate('How does garbage collection work in V8?')).toBeNull();
      expect(extractRuleCandidate('')).toBeNull();
      expect(extractRuleCandidate('   ')).toBeNull();
    });
  });

  describe('streamAnswer', () => {
    it('streams tokens through callback and returns full content', async () => {
      const mockComplete = vi.fn().mockResolvedValue('Первое слово второе слово.');
      const receivedTokens: string[] = [];

      const result = await streamAnswer(
        { system: 'sys', user: 'usr' },
        (tok) => receivedTokens.push(tok),
        { completeFn: mockComplete },
      );

      expect(mockComplete).toHaveBeenCalledWith('sys', 'usr');
      expect(result).toBe('Первое слово второе слово.');
      expect(receivedTokens.join('')).toBe('Первое слово второе слово.');
      expect(receivedTokens).toEqual(['Первое слово второе слово.']);
    });

    it('handles string prompt format', async () => {
      const mockComplete = vi.fn().mockResolvedValue('Ответ');
      const tokens: string[] = [];

      const result = await streamAnswer('Простой запрос', (tok) => tokens.push(tok), {
        completeFn: mockComplete,
      });

      expect(mockComplete).toHaveBeenCalledWith('', 'Простой запрос');
      expect(result).toBe('Ответ');
      expect(tokens).toEqual(['Ответ']);
    });

    it('sanitizes error message when completeFn throws with API key', async () => {
      const mockComplete = vi.fn().mockRejectedValue(
        new Error('401 Unauthorized: Invalid API key provided: sk-32e95a8b7c6d4e2f1a0b9c8d7e6f5a4b3c2d1e0f24a7'),
      );
      await expect(
        streamAnswer('test prompt', () => {}, { completeFn: mockComplete }),
      ).rejects.toThrow('401 Unauthorized: Invalid API key provided: sk-***');
    });
  });

  describe('sanitizeErrorMessage', () => {
    it('masks 401 sample with OpenAI sk- key', () => {
      const raw = '401 Unauthorized: Invalid API key provided: sk-32e95a8b7c6d4e2f1a0b9c8d7e6f5a4b3c2d1e0f24a7';
      const result = sanitizeErrorMessage(raw);
      expect(result).toBe('401 Unauthorized: Invalid API key provided: sk-***');
    });

    it('masks server-masked 401 sample containing asterisks', () => {
      const raw = '401 Unauthorized: Invalid API key provided: sk-32e95***********************24a7';
      const result = sanitizeErrorMessage(raw);
      expect(result).toBe('401 Unauthorized: Invalid API key provided: sk-***');
      expect(result).toContain('sk-***');
      expect(result).not.toContain('32e95');
    });

    it('masks Bearer tokens', () => {
      const raw = 'Request failed with Bearer secret-bearer-token-12345';
      const result = sanitizeErrorMessage(raw);
      expect(result).toBe('Request failed with Bearer ***');
    });

    it('masks api_key, api-key and apiKey patterns', () => {
      expect(sanitizeErrorMessage('Error: api_key="secret-api-key-12345"')).toBe('Error: api_key ***"');
      expect(sanitizeErrorMessage('Error: api-key: secret-key-value-999')).toBe('Error: api_key ***');
      expect(sanitizeErrorMessage('Error: apiKey = supersecrettoken123')).toBe('Error: api_key ***');
    });

    it('leaves clean messages untouched', () => {
      expect(sanitizeErrorMessage('Network connection lost')).toBe('Network connection lost');
      expect(sanitizeErrorMessage('Gateway timeout 504')).toBe('Gateway timeout 504');
      expect(sanitizeErrorMessage('Model is currently overloaded')).toBe('Model is currently overloaded');
    });

    it('handles empty or non-string inputs safely', () => {
      expect(sanitizeErrorMessage('')).toBe('');
      // @ts-expect-error testing runtime robustness
      expect(sanitizeErrorMessage(null)).toBe('');
      // @ts-expect-error testing runtime robustness
      expect(sanitizeErrorMessage(undefined)).toBe('');
    });
  });
});
