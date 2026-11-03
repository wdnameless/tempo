// src/services/interview/__tests__/history.test.ts
import { describe, it, expect, vi } from 'vitest';
import {
  listSessions,
  getSession,
  deleteSession,
  listPrompts,
  savePrompt,
  deletePrompt,
  setDefaultPrompt,
  getDefaultPrompt,
  listDocs,
  saveDoc,
  deleteDoc,
  setDocEnabled,
  getEnabledDocs,
  listRules,
  saveRule,
  deleteRule,
  setRuleEnabled,
  getEnabledRules,
  saveScore,
  listScores,
  type SessionSummary,
  type SessionDetail,
  type PromptRecord,
  type DocRecord,
  type RuleRecord,
  type ScoreRecord,
  type Invoker,
} from '../history';
import { buildPrompt } from '../answers';

describe('interview history client', () => {
  it('listSessions invokes interview_list_sessions and returns session summaries', async () => {
    const mockSessions: SessionSummary[] = [
      { id: 's1', title: 'Session 1', updated_at: 1000 },
      { id: 's2', title: null, updated_at: 2000 },
    ];
    const invoker: Invoker = vi.fn().mockResolvedValue(mockSessions);

    const result = await listSessions(invoker);

    expect(invoker).toHaveBeenCalledWith('interview_list_sessions');
    expect(result).toEqual(mockSessions);
  });

  it('getSession invokes interview_get_session with id and returns detail', async () => {
    const mockDetail: SessionDetail = {
      session: {
        id: 's1',
        title: 'Session 1',
        scenario: 'interview',
        created_at: 1000,
        updated_at: 1050,
      },
      turns: [
        { id: 't1', session_id: 's1', role: 'question', text: 'Q1', created_at: 1010 },
        { id: 't2', session_id: 's1', role: 'answer', text: 'A1', created_at: 1020 },
      ],
    };
    const invoker: Invoker = vi.fn().mockResolvedValue(mockDetail);

    const result = await getSession(invoker, 's1');

    expect(invoker).toHaveBeenCalledWith('interview_get_session', { id: 's1' });
    expect(result).toEqual(mockDetail);
  });

  it('getSession returns null when session does not exist', async () => {
    const invoker: Invoker = vi.fn().mockResolvedValue(null);

    const result = await getSession(invoker, 'nonexistent');

    expect(invoker).toHaveBeenCalledWith('interview_get_session', { id: 'nonexistent' });
    expect(result).toBeNull();
  });

  it('deleteSession invokes interview_delete_session with id', async () => {
    const invoker: Invoker = vi.fn().mockResolvedValue(undefined);

    await deleteSession(invoker, 's1');

    expect(invoker).toHaveBeenCalledWith('interview_delete_session', { id: 's1' });
  });

  it('listPrompts invokes interview_list_prompts and returns prompts', async () => {
    const mockPrompts: PromptRecord[] = [
      { id: 'p1', name: 'Custom Default', body: 'Act as a senior engineer', is_default: true, updated_at: 100 },
      { id: 'p2', name: 'Other Prompt', body: 'Act as an interviewer', is_default: false, updated_at: 90 },
    ];
    const invoker: Invoker = vi.fn().mockResolvedValue(mockPrompts);

    const result = await listPrompts(invoker);

    expect(invoker).toHaveBeenCalledWith('interview_list_prompts');
    expect(result).toEqual(mockPrompts);
  });

  it('savePrompt passes explicit arguments with id when editing', async () => {
    const invoker: Invoker = vi.fn().mockResolvedValue('p1');

    const result = await savePrompt(invoker, 'Updated Name', 'Updated Body', 'p1');

    expect(invoker).toHaveBeenCalledWith('interview_save_prompt', {
      name: 'Updated Name',
      body: 'Updated Body',
      id: 'p1',
    });
    expect(result).toBe('p1');
  });

  it('savePrompt maps omitted or undefined id to null', async () => {
    const invoker: Invoker = vi.fn().mockResolvedValue('p_new');

    const result = await savePrompt(invoker, 'New Prompt', 'New Body');

    expect(invoker).toHaveBeenCalledWith('interview_save_prompt', {
      name: 'New Prompt',
      body: 'New Body',
      id: null,
    });
    expect(result).toBe('p_new');
  });

  it('deletePrompt invokes interview_delete_prompt with id', async () => {
    const invoker: Invoker = vi.fn().mockResolvedValue(undefined);

    await deletePrompt(invoker, 'p1');

    expect(invoker).toHaveBeenCalledWith('interview_delete_prompt', { id: 'p1' });
  });

  it('setDefaultPrompt sets a default prompt by id', async () => {
    const invoker: Invoker = vi.fn().mockResolvedValue(undefined);

    await setDefaultPrompt(invoker, 'p1');

    expect(invoker).toHaveBeenCalledWith('interview_set_default_prompt', { id: 'p1' });
  });

  it('setDefaultPrompt allows unsetting default by passing null or undefined', async () => {
    const invoker: Invoker = vi.fn().mockResolvedValue(undefined);

    await setDefaultPrompt(invoker, null);
    expect(invoker).toHaveBeenCalledWith('interview_set_default_prompt', { id: null });

    await setDefaultPrompt(invoker);
    expect(invoker).toHaveBeenLastCalledWith('interview_set_default_prompt', { id: null });
  });

  it('getDefaultPrompt returns the prompt marked with is_default', async () => {
    const mockPrompts: PromptRecord[] = [
      { id: 'p1', name: 'Standard', body: 'Standard body', is_default: false, updated_at: 10 },
      { id: 'p2', name: 'Primary', body: 'Primary body', is_default: true, updated_at: 20 },
    ];
    const invoker: Invoker = vi.fn().mockResolvedValue(mockPrompts);

    const def = await getDefaultPrompt(invoker);

    expect(def).toEqual(mockPrompts[1]);
  });

  it('getDefaultPrompt returns null when no default prompt is configured', async () => {
    const mockPrompts: PromptRecord[] = [
      { id: 'p1', name: 'Standard', body: 'Standard body', is_default: false, updated_at: 10 },
    ];
    const invoker: Invoker = vi.fn().mockResolvedValue(mockPrompts);

    const def = await getDefaultPrompt(invoker);

    expect(def).toBeNull();
  });

  it('propagates backend errors cleanly through invoker', async () => {
    const invoker: Invoker = vi.fn().mockRejectedValue(new Error('DB failure'));

    await expect(listSessions(invoker)).rejects.toThrow('DB failure');
    await expect(getSession(invoker, 's1')).rejects.toThrow('DB failure');
    await expect(deleteSession(invoker, 's1')).rejects.toThrow('DB failure');
    await expect(listPrompts(invoker)).rejects.toThrow('DB failure');
    await expect(savePrompt(invoker, 'a', 'b')).rejects.toThrow('DB failure');
    await expect(deletePrompt(invoker, 'p1')).rejects.toThrow('DB failure');
    await expect(setDefaultPrompt(invoker, 'p1')).rejects.toThrow('DB failure');
    await expect(listDocs(invoker)).rejects.toThrow('DB failure');
    await expect(saveDoc(invoker, 'd', 'b')).rejects.toThrow('DB failure');
    await expect(deleteDoc(invoker, 'd1')).rejects.toThrow('DB failure');
    await expect(setDocEnabled(invoker, 'd1', true)).rejects.toThrow('DB failure');
  });

  it('proves default prompt body lands in buildPrompt system prompt', async () => {
    const defaultPromptBody = 'Custom corporate interviewer for Staff Systems roles.';
    const mockPrompts: PromptRecord[] = [
      { id: 'p_def', name: 'Staff Sys', body: defaultPromptBody, is_default: true, updated_at: 123 },
    ];
    const invoker: Invoker = vi.fn().mockResolvedValue(mockPrompts);

    const def = await getDefaultPrompt(invoker);
    expect(def).not.toBeNull();

    const built = buildPrompt({
      scenario: 'interview',
      base: def?.body,
      question: 'Explain memory barriers in multi-core systems',
      lang: 'en',
    });

    expect(built.system).toContain(defaultPromptBody);
    expect(built.user).toBe('Explain memory barriers in multi-core systems');
  });

  it('listDocs invokes interview_list_docs and returns documents', async () => {
    const mockDocs: DocRecord[] = [
      { id: 'd1', name: 'resume.txt', kind: 'txt', body: 'Senior engineer', enabled: true, updated_at: 100 },
      { id: 'd2', name: 'guidelines.md', kind: 'md', body: '# System Rules', enabled: false, updated_at: 200 },
    ];
    const invoker: Invoker = vi.fn().mockResolvedValue(mockDocs);

    const result = await listDocs(invoker);
    expect(invoker).toHaveBeenCalledWith('interview_list_docs');
    expect(result).toEqual(mockDocs);
  });

  it('saveDoc invokes interview_save_doc with all provided arguments', async () => {
    const invoker: Invoker = vi.fn().mockResolvedValue('doc_123');

    const res = await saveDoc(invoker, 'specs.md', 'Architecture text', 'md', 'doc_123');
    expect(invoker).toHaveBeenCalledWith('interview_save_doc', {
      name: 'specs.md',
      body: 'Architecture text',
      kind: 'md',
      id: 'doc_123',
    });
    expect(res).toBe('doc_123');
  });

  it('saveDoc maps omitted or undefined kind and id to null', async () => {
    const invoker: Invoker = vi.fn().mockResolvedValue('doc_new');

    const res = await saveDoc(invoker, 'notes.txt', 'Quick note');
    expect(invoker).toHaveBeenCalledWith('interview_save_doc', {
      name: 'notes.txt',
      body: 'Quick note',
      kind: null,
      id: null,
    });
    expect(res).toBe('doc_new');
  });

  it('deleteDoc invokes interview_delete_doc with id', async () => {
    const invoker: Invoker = vi.fn().mockResolvedValue(undefined);

    await deleteDoc(invoker, 'd_456');
    expect(invoker).toHaveBeenCalledWith('interview_delete_doc', { id: 'd_456' });
  });

  it('setDocEnabled invokes interview_set_doc_enabled with id and enabled boolean', async () => {
    const invoker: Invoker = vi.fn().mockResolvedValue(undefined);

    await setDocEnabled(invoker, 'd_456', true);
    expect(invoker).toHaveBeenCalledWith('interview_set_doc_enabled', { id: 'd_456', enabled: true });

    await setDocEnabled(invoker, 'd_456', false);
    expect(invoker).toHaveBeenCalledWith('interview_set_doc_enabled', { id: 'd_456', enabled: false });
  });

  it('getEnabledDocs filters for enabled documents preserving order', async () => {
    const mockDocs: DocRecord[] = [
      { id: 'd1', name: 'first.md', kind: 'md', body: 'First body', enabled: true, updated_at: 300 },
      { id: 'd2', name: 'second.txt', kind: 'txt', body: 'Second body', enabled: false, updated_at: 200 },
      { id: 'd3', name: 'third.md', kind: 'md', body: 'Third body', enabled: true, updated_at: 100 },
    ];
    const invoker: Invoker = vi.fn().mockResolvedValue(mockDocs);

    const enabled = await getEnabledDocs(invoker);
    expect(invoker).toHaveBeenCalledWith('interview_list_docs');
    expect(enabled).toHaveLength(2);
    expect(enabled[0].id).toBe('d1');
    expect(enabled[1].id).toBe('d3');
  });

  it('listRules invokes interview_list_rules and returns rules', async () => {
    const mockRules: RuleRecord[] = [
      { id: 'r1', text: 'Rule 1', source: 'manual', enabled: true, updated_at: 100 },
      { id: 'r2', text: 'Rule 2', source: 'answer', enabled: false, updated_at: 200 },
    ];
    const invoker: Invoker = vi.fn().mockResolvedValue(mockRules);

    const res = await listRules(invoker);
    expect(invoker).toHaveBeenCalledWith('interview_list_rules');
    expect(res).toEqual(mockRules);
  });

  it('saveRule invokes interview_save_rule with text, source and id', async () => {
    const invoker: Invoker = vi.fn().mockResolvedValue('r_new');

    const res = await saveRule(invoker, 'Always be concise', 'manual', 'r1');
    expect(invoker).toHaveBeenCalledWith('interview_save_rule', {
      text: 'Always be concise',
      source: 'manual',
      id: 'r1',
    });
    expect(res).toBe('r_new');
  });

  it('saveRule maps omitted source and id to null', async () => {
    const invoker: Invoker = vi.fn().mockResolvedValue('r_new');

    const res = await saveRule(invoker, 'Prefer immutability');
    expect(invoker).toHaveBeenCalledWith('interview_save_rule', {
      text: 'Prefer immutability',
      source: null,
      id: null,
    });
    expect(res).toBe('r_new');
  });

  it('deleteRule invokes interview_delete_rule with id', async () => {
    const invoker: Invoker = vi.fn().mockResolvedValue(undefined);

    await deleteRule(invoker, 'r_to_del');
    expect(invoker).toHaveBeenCalledWith('interview_delete_rule', { id: 'r_to_del' });
  });

  it('setRuleEnabled invokes interview_set_rule_enabled with id and enabled boolean', async () => {
    const invoker: Invoker = vi.fn().mockResolvedValue(undefined);

    await setRuleEnabled(invoker, 'r1', false);
    expect(invoker).toHaveBeenCalledWith('interview_set_rule_enabled', { id: 'r1', enabled: false });
  });

  it('getEnabledRules filters for enabled rules preserving order', async () => {
    const mockRules: RuleRecord[] = [
      { id: 'r1', text: 'Enabled 1', source: 'manual', enabled: true, updated_at: 100 },
      { id: 'r2', text: 'Disabled', source: 'manual', enabled: false, updated_at: 200 },
      { id: 'r3', text: 'Enabled 2', source: 'answer', enabled: true, updated_at: 300 },
    ];
    const invoker: Invoker = vi.fn().mockResolvedValue(mockRules);

    const enabled = await getEnabledRules(invoker);
    expect(invoker).toHaveBeenCalledWith('interview_list_rules');
    expect(enabled).toHaveLength(2);
    expect(enabled[0].id).toBe('r1');
    expect(enabled[1].id).toBe('r3');
  });

  it('saveScore invokes interview_save_score with sessionId, score, and summary', async () => {
    const invoker: Invoker = vi.fn().mockResolvedValue('score_123');

    const res = await saveScore(invoker, 's1', 8, 'Strong performance on systems architecture');
    expect(invoker).toHaveBeenCalledWith('interview_save_score', {
      sessionId: 's1',
      score: 8,
      summary: 'Strong performance on systems architecture',
    });
    expect(res).toBe('score_123');
  });

  it('listScores invokes interview_list_scores with sessionId', async () => {
    const mockScores: ScoreRecord[] = [
      { id: 'sc1', session_id: 's1', score: 9, summary: 'Good job', created_at: 1000 },
    ];
    const invoker: Invoker = vi.fn().mockResolvedValue(mockScores);

    const res = await listScores(invoker, 's1');
    expect(invoker).toHaveBeenCalledWith('interview_list_scores', {
      sessionId: 's1',
    });
    expect(res).toEqual(mockScores);
  });
});
