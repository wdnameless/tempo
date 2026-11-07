// src/services/interview/__tests__/memoryClient.test.ts
import { describe, it, expect, vi } from 'vitest';
import {
  memoryIndex,
  memorySearch,
  jobList,
  jobSave,
  jobDelete,
  jobActivate,
  type MemoryHit,
  type JobProfile,
  type Invoker,
} from '../history';

describe('memory and job profile client IPC functions', () => {
  describe('memoryIndex', () => {
    it('invokes interview_memory_index with session_id and text', async () => {
      const invoker: Invoker = vi.fn().mockResolvedValue('mem_123');

      const id = await memoryIndex(invoker, 'session_abc', 'Q: Tell me about yourself\nA: I am an engineer');

      expect(invoker).toHaveBeenCalledWith('interview_memory_index', {
        session_id: 'session_abc',
        text: 'Q: Tell me about yourself\nA: I am an engineer',
      });
      expect(id).toBe('mem_123');
    });

    it('passes session_id as null when omitted or undefined', async () => {
      const invoker: Invoker = vi.fn().mockResolvedValue('mem_456');

      await memoryIndex(invoker, undefined, 'Some general interview knowledge');

      expect(invoker).toHaveBeenCalledWith('interview_memory_index', {
        session_id: null,
        text: 'Some general interview knowledge',
      });
    });
  });

  describe('memorySearch', () => {
    it('invokes interview_memory_search with default limit of 3', async () => {
      const hits: MemoryHit[] = [
        { id: '1', snippet: 'Experience in Rust systems', rank: 0.95 },
        { id: '2', snippet: 'Architectural patterns', rank: 0.8 },
      ];
      const invoker: Invoker = vi.fn().mockResolvedValue(hits);

      const result = await memorySearch(invoker, 'Rust architecture');

      expect(invoker).toHaveBeenCalledWith('interview_memory_search', {
        query: 'Rust architecture',
        limit: 3,
      });
      expect(result).toEqual(hits);
    });

    it('passes custom limit when provided', async () => {
      const invoker: Invoker = vi.fn().mockResolvedValue([]);

      await memorySearch(invoker, 'Performance optimization', 5);

      expect(invoker).toHaveBeenCalledWith('interview_memory_search', {
        query: 'Performance optimization',
        limit: 5,
      });
    });
  });

  describe('jobList', () => {
    it('invokes interview_jobprofile_list without args and returns job profiles', async () => {
      const mockProfiles: JobProfile[] = [
        {
          id: 'job_1',
          name: 'Senior Frontend Engineer',
          resume_doc_id: 'doc_resume_1',
          vacancy_doc_id: 'doc_vac_1',
          is_active: true,
          updated_at: 1000,
        },
        {
          id: 'job_2',
          name: 'Staff Systems Architect',
          resume_doc_id: null,
          vacancy_doc_id: null,
          is_active: false,
          updated_at: 900,
        },
      ];
      const invoker: Invoker = vi.fn().mockResolvedValue(mockProfiles);

      const result = await jobList(invoker);

      expect(invoker).toHaveBeenCalledWith('interview_jobprofile_list');
      expect(result).toEqual(mockProfiles);
    });
  });

  describe('jobSave', () => {
    it('invokes interview_jobprofile_save with exact Rust arg names', async () => {
      const invoker: Invoker = vi.fn().mockResolvedValue('job_saved_id');

      const id = await jobSave(
        invoker,
        'Backend Engineer',
        'doc_resume_42',
        'doc_vacancy_99',
        'job_existing_1',
      );

      expect(invoker).toHaveBeenCalledWith('interview_jobprofile_save', {
        name: 'Backend Engineer',
        resume_doc_id: 'doc_resume_42',
        vacancy_doc_id: 'doc_vacancy_99',
        id: 'job_existing_1',
      });
      expect(id).toBe('job_saved_id');
    });

    it('converts undefined optional arguments to null', async () => {
      const invoker: Invoker = vi.fn().mockResolvedValue('job_new_id');

      await jobSave(invoker, 'Junior Engineer');

      expect(invoker).toHaveBeenCalledWith('interview_jobprofile_save', {
        name: 'Junior Engineer',
        resume_doc_id: null,
        vacancy_doc_id: null,
        id: null,
      });
    });
  });

  describe('jobDelete', () => {
    it('invokes interview_jobprofile_delete with id', async () => {
      const invoker: Invoker = vi.fn().mockResolvedValue(undefined);

      await jobDelete(invoker, 'job_to_remove');

      expect(invoker).toHaveBeenCalledWith('interview_jobprofile_delete', {
        id: 'job_to_remove',
      });
    });
  });

  describe('jobActivate', () => {
    it('invokes interview_jobprofile_activate with target id', async () => {
      const invoker: Invoker = vi.fn().mockResolvedValue(undefined);

      await jobActivate(invoker, 'job_to_activate');

      expect(invoker).toHaveBeenCalledWith('interview_jobprofile_activate', {
        id: 'job_to_activate',
      });
    });

    it('passes null to clear active job profile when id is omitted or null', async () => {
      const invoker: Invoker = vi.fn().mockResolvedValue(undefined);

      await jobActivate(invoker);

      expect(invoker).toHaveBeenCalledWith('interview_jobprofile_activate', {
        id: null,
      });
    });
  });
});
