// src/services/interview/__tests__/vocab.test.ts
import { describe, it, expect, vi } from 'vitest';
import { applyCorrections } from '../vocab';
import { listVocab, saveVocab, deleteVocab, type VocabRecord } from '../history';

describe('applyCorrections', () => {
  it('replaces wrong terms with right terms case-insensitively', () => {
    const corrections = [
      { wrong: 'тайпскрипт', right: 'TypeScript' },
      { wrong: 'реакт', right: 'React' },
    ];
    const text = 'Мы используем Тайпскрипт и РЕАКТ в продакшене.';
    const result = applyCorrections(text, corrections);
    expect(result).toBe('Мы используем TypeScript и React в продакшене.');
  });

  it('escapes special regex characters in wrong terms', () => {
    const corrections = [
      { wrong: 'c++', right: 'C++' },
      { wrong: 'node.js', right: 'Node.js' },
    ];
    const text = 'Знание c++ и node.js обязательно.';
    const result = applyCorrections(text, corrections);
    expect(result).toBe('Знание C++ и Node.js обязательно.');
  });

  it('handles multiple occurrences of the same term', () => {
    const corrections = [{ wrong: 'бд', right: 'БД' }];
    const text = 'Подключение к бд, запрос к бд, закрытие бд.';
    const result = applyCorrections(text, corrections);
    expect(result).toBe('Подключение к БД, запрос к БД, закрытие БД.');
  });

  it('returns original text if corrections array is empty or text is empty', () => {
    expect(applyCorrections('Hello world', [])).toBe('Hello world');
    expect(applyCorrections('', [{ wrong: 'a', right: 'b' }])).toBe('');
  });

  it('skips empty wrong entries safely', () => {
    const corrections = [{ wrong: '   ', right: 'Something' }];
    expect(applyCorrections('Original text', corrections)).toBe('Original text');
  });
});

describe('vocab client IPC functions', () => {
  it('listVocab calls interview_vocab_list command', async () => {
    const mockRecords: VocabRecord[] = [
      { id: '1', wrong: 'тайпскрипт', right: 'TypeScript', updated_at: 1000 },
    ];
    const mockInvoker = vi.fn().mockResolvedValue(mockRecords);

    const result = await listVocab(mockInvoker);
    expect(mockInvoker).toHaveBeenCalledWith('interview_vocab_list');
    expect(result).toEqual(mockRecords);
  });

  it('saveVocab passes wrong, right, and optional id', async () => {
    const mockInvoker = vi.fn().mockResolvedValue('vocab-id-123');

    const newId = await saveVocab(mockInvoker, 'тайпскрипт', 'TypeScript');
    expect(mockInvoker).toHaveBeenCalledWith('interview_vocab_save', {
      wrong: 'тайпскрипт',
      right: 'TypeScript',
      id: null,
    });
    expect(newId).toBe('vocab-id-123');

    await saveVocab(mockInvoker, 'тайпскрипт', 'TS', 'vocab-id-123');
    expect(mockInvoker).toHaveBeenCalledWith('interview_vocab_save', {
      wrong: 'тайпскрипт',
      right: 'TS',
      id: 'vocab-id-123',
    });
  });

  it('deleteVocab passes id to interview_vocab_delete', async () => {
    const mockInvoker = vi.fn().mockResolvedValue(undefined);

    await deleteVocab(mockInvoker, 'vocab-id-456');
    expect(mockInvoker).toHaveBeenCalledWith('interview_vocab_delete', {
      id: 'vocab-id-456',
    });
  });
});
