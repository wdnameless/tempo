// src/services/interview/__tests__/dashboardParity.test.ts
// Pure unit tests for dashboard parity: export builders, search filters, prompt templates, wizard, and length presets.

import { describe, it, expect, vi } from 'vitest';
import {
  exportSessionsToJson,
  exportSingleSessionToJson,
  exportSingleSessionToMarkdown,
  exportSessionsToMarkdown,
  filterSessions,
  filterPrompts,
} from '../historyExport';
import {
  BUILTIN_TEMPLATES,
  getTemplate,
  applyTemplate,
  generatePromptWithWizard,
  WIZARD_SYSTEM_PROMPT,
} from '../promptsTemplates';
import {
  resolveAnswerLen,
  buildPrompt,
  LENGTH_PRESET_MAP,
} from '../answers';
import type { SessionDetail, SessionSummary, PromptRecord } from '../history';

describe('1. Export builders (JSON & Markdown)', () => {
  const mockDetail1: SessionDetail = {
    session: {
      id: 'sess-1',
      title: 'Frontend React Interview',
      scenario: 'interview',
      created_at: 1700000000000,
      updated_at: 1700000100000,
    },
    turns: [
      { id: 't1', session_id: 'sess-1', role: 'question', text: 'Explain useEffect cleanup', created_at: 1700000010000 },
      { id: 't2', session_id: 'sess-1', role: 'answer', text: 'Cleanup runs before the component unmounts.', created_at: 1700000020000 },
      { id: 't3', session_id: 'sess-1', role: 'note', text: 'Candidate showed clear understanding', created_at: 1700000030000 },
    ],
  };

  const mockDetail2: SessionDetail = {
    session: {
      id: 'sess-2',
      title: 'System Design Session',
      scenario: 'code',
      created_at: 1700001000000,
      updated_at: 1700001100000,
    },
    turns: [],
  };

  it('exportSingleSessionToJson returns formatted JSON string with turns and session metadata', () => {
    const jsonStr = exportSingleSessionToJson(mockDetail1);
    const parsed = JSON.parse(jsonStr) as SessionDetail;
    expect(parsed.session.id).toBe('sess-1');
    expect(parsed.turns).toHaveLength(3);
    expect(parsed.turns[0].text).toBe('Explain useEffect cleanup');
  });

  it('exportSessionsToJson returns formatted JSON array of all sessions', () => {
    const jsonStr = exportSessionsToJson([mockDetail1, mockDetail2]);
    const parsed = JSON.parse(jsonStr) as SessionDetail[];
    expect(parsed).toHaveLength(2);
    expect(parsed[0].session.title).toBe('Frontend React Interview');
    expect(parsed[1].session.title).toBe('System Design Session');
  });

  it('exportSingleSessionToMarkdown formats title, scenario, id, and turns with role headings', () => {
    const md = exportSingleSessionToMarkdown(mockDetail1);
    expect(md).toContain('# Frontend React Interview');
    expect(md).toContain('**Session ID**: sess-1');
    expect(md).toContain('**Scenario**: interview');
    expect(md).toContain('### Interviewer (Q)');
    expect(md).toContain('Explain useEffect cleanup');
    expect(md).toContain('### Candidate (A)');
    expect(md).toContain('Cleanup runs before the component unmounts.');
    expect(md).toContain('### Note');
    expect(md).toContain('Candidate showed clear understanding');
  });

  it('exportSingleSessionToMarkdown handles sessions with no turns gracefully', () => {
    const md = exportSingleSessionToMarkdown(mockDetail2);
    expect(md).toContain('# System Design Session');
    expect(md).toContain('_No turns recorded in this session._');
  });

  it('exportSessionsToMarkdown joins multiple sessions with markdown dividers', () => {
    const md = exportSessionsToMarkdown([mockDetail1, mockDetail2]);
    expect(md).toContain('# Frontend React Interview');
    expect(md).toContain('# System Design Session');
    expect(md).toContain('---');
  });
});

describe('2. Search filters', () => {
  const summaries: SessionSummary[] = [
    { id: 's1', title: 'React Senior Architect', updated_at: 1000 },
    { id: 's2', title: 'Rust Systems Dev', updated_at: 2000 },
    { id: 's3', title: null, updated_at: 3000 },
  ];

  const detailsMap: Record<string, SessionDetail> = {
    s1: {
      session: { id: 's1', title: 'React Senior Architect', scenario: 'interview', created_at: 1000, updated_at: 1000 },
      turns: [{ id: 't1', session_id: 's1', role: 'question', text: 'How do you handle hydration?', created_at: 1000 }],
    },
    s2: {
      session: { id: 's2', title: 'Rust Systems Dev', scenario: 'code', created_at: 2000, updated_at: 2000 },
      turns: [{ id: 't2', session_id: 's2', role: 'question', text: 'Explain Pin and Unpin', created_at: 2000 }],
    },
    s3: {
      session: { id: 's3', title: null, scenario: 'interview', created_at: 3000, updated_at: 3000 },
      turns: [{ id: 't3', session_id: 's3', role: 'answer', text: 'Concurrency via actors', created_at: 3000 }],
    },
  };

  it('filterSessions returns all sessions when query is empty', () => {
    expect(filterSessions(summaries, '')).toEqual(summaries);
    expect(filterSessions(summaries, '   ')).toEqual(summaries);
  });

  it('filterSessions filters by session title case-insensitively', () => {
    const res = filterSessions(summaries, 'architect');
    expect(res).toHaveLength(1);
    expect(res[0].id).toBe('s1');
  });

  it('filterSessions filters by turn text using detailsMap case-insensitively', () => {
    const res = filterSessions(summaries, 'hydration', detailsMap);
    expect(res).toHaveLength(1);
    expect(res[0].id).toBe('s1');

    const resActor = filterSessions(summaries, 'actors', detailsMap);
    expect(resActor).toHaveLength(1);
    expect(resActor[0].id).toBe('s3');
  });

  it('filterSessions returns empty when neither title nor turns match', () => {
    const res = filterSessions(summaries, 'kubernetes', detailsMap);
    expect(res).toHaveLength(0);
  });

  it('filterPrompts filters prompt records by name and body case-insensitively', () => {
    const prompts: PromptRecord[] = [
      { id: 'p1', name: 'STAR behavioral', body: 'Structure by Situation Task Action Result', is_default: false, updated_at: 100 },
      { id: 'p2', name: 'Technical concise', body: 'Keep answers strictly under 3 bullets', is_default: true, updated_at: 200 },
    ];

    expect(filterPrompts(prompts, '')).toEqual(prompts);
    expect(filterPrompts(prompts, 'star')).toEqual([prompts[0]]);
    expect(filterPrompts(prompts, 'bullets')).toEqual([prompts[1]]);
    expect(filterPrompts(prompts, 'unknown')).toEqual([]);
  });
});

describe('3. Built-in templates', () => {
  it('BUILTIN_TEMPLATES contains seeded IT interview and friends fact-check templates', () => {
    expect(BUILTIN_TEMPLATES).toHaveLength(6);
    const ids = BUILTIN_TEMPLATES.map((t) => t.id);
    expect(ids).toContain('concise');
    expect(ids).toContain('star');
    expect(ids).toContain('behavioral');
    expect(ids).toContain('technical');
    expect(ids).toContain('it_interview_coach');
    expect(ids).toContain('friends_factcheck');
  });

  it('getTemplate returns template by id or undefined', () => {
    const concise = getTemplate('concise');
    expect(concise).toBeDefined();
    expect(concise?.id).toBe('concise');
    expect(getTemplate('non-existent')).toBeUndefined();
  });

  it('applyTemplate copies name and body based on language', () => {
    const tpl = getTemplate('star')!;
    const ru = applyTemplate(tpl, 'ru');
    expect(ru.name).toBe(tpl.name.ru);
    expect(ru.body).toBe(tpl.body.ru);

    const en = applyTemplate(tpl, 'en');
    expect(en.name).toBe(tpl.name.en);
    expect(en.body).toBe(tpl.body.en);
  });
});

describe('4. AI Wizard with mocked completeFn', () => {
  it('calls completeFn with WIZARD_SYSTEM_PROMPT and user description', async () => {
    const mockCompleteFn = vi.fn().mockResolvedValue('You are a senior Golang interviewer focusing on microservices.');

    const res = await generatePromptWithWizard('Go backend developer', mockCompleteFn, 'en');
    expect(mockCompleteFn).toHaveBeenCalledTimes(1);
    expect(mockCompleteFn).toHaveBeenCalledWith(
      WIZARD_SYSTEM_PROMPT,
      expect.stringContaining('Go backend developer'),
    );
    expect(res).toBe('You are a senior Golang interviewer focusing on microservices.');
  });

  it('strips markdown code block fences if returned by model', async () => {
    const mockCompleteFn = vi.fn().mockResolvedValue('```markdown\nAct as a technical lead.\n```');

    const res = await generatePromptWithWizard('Tech Lead', mockCompleteFn, 'ru');
    expect(res).toBe('Act as a technical lead.');
  });

  it('throws an error if description is empty or whitespace', async () => {
    const mockCompleteFn = vi.fn();
    await expect(generatePromptWithWizard('', mockCompleteFn)).rejects.toThrow('Description cannot be empty');
    await expect(generatePromptWithWizard('   ', mockCompleteFn)).rejects.toThrow('Description cannot be empty');
    expect(mockCompleteFn).not.toHaveBeenCalled();
  });

  it('propagates errors from completeFn', async () => {
    const mockCompleteFn = vi.fn().mockRejectedValue(new Error('Network gateway timeout'));
    await expect(generatePromptWithWizard('Junior QA', mockCompleteFn)).rejects.toThrow('Network gateway timeout');
  });
});

describe('5. Length-preset mapping and buildPrompt', () => {
  it('resolveAnswerLen maps presets to target lengths', () => {
    expect(LENGTH_PRESET_MAP.short).toBe(200);
    expect(LENGTH_PRESET_MAP.medium).toBe(600);
    expect(LENGTH_PRESET_MAP.long).toBe(1200);
    expect(LENGTH_PRESET_MAP.auto).toBeNull();

    expect(resolveAnswerLen('short', 400)).toBe(200);
    expect(resolveAnswerLen('medium', 400)).toBe(600);
    expect(resolveAnswerLen('long', 400)).toBe(1200);
    expect(resolveAnswerLen('auto', 400)).toBe(400);
    expect(resolveAnswerLen(undefined, 400)).toBe(400);
  });

  it('buildPrompt injects length constraint based on lengthPreset in Russian', () => {
    const promptShort = buildPrompt({
      question: 'What is a closure?',
      lang: 'ru',
      lengthPreset: 'short',
    });
    expect(promptShort.system).toContain('до ~200 символов');

    const promptMedium = buildPrompt({
      question: 'What is a closure?',
      lang: 'ru',
      lengthPreset: 'medium',
    });
    expect(promptMedium.system).toContain('до ~600 символов');

    const promptLong = buildPrompt({
      question: 'What is a closure?',
      lang: 'ru',
      lengthPreset: 'long',
    });
    expect(promptLong.system).toContain('до ~1200 символов');

    const promptAuto = buildPrompt({
      question: 'What is a closure?',
      lang: 'ru',
      lengthPreset: 'auto',
      scenario: 'interview',
    });
    expect(promptAuto.system).toContain('до ~400 символов');
  });

  it('buildPrompt injects length constraint based on lengthPreset in English', () => {
    const promptShort = buildPrompt({
      question: 'What is a closure?',
      lang: 'en',
      lengthPreset: 'short',
    });
    expect(promptShort.system).toContain('under ~200 characters');

    const promptLong = buildPrompt({
      question: 'What is a closure?',
      lang: 'en',
      lengthPreset: 'long',
    });
    expect(promptLong.system).toContain('under ~1200 characters');
  });
});
