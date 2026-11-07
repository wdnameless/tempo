// src/services/interview/history.ts
// Typed thin client over Tauri IPC commands for interview sessions, turns, and prompts.

export type Invoker = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

export interface SessionSummary {
  id: string;
  title: string | null;
  updated_at: number;
}

export interface SessionRecord {
  id: string;
  title: string | null;
  scenario: string;
  created_at: number;
  updated_at: number;
}

export interface TurnRecord {
  id: string;
  session_id: string;
  role: string;
  text: string;
  created_at: number;
}

export type Turn = TurnRecord;

export interface SessionDetail {
  session: SessionRecord;
  turns: TurnRecord[];
}

export interface PromptRecord {
  id: string;
  name: string;
  body: string;
  is_default: boolean;
  updated_at: number;
}

export interface DocRecord {
  id: string;
  name: string;
  kind: string;
  body: string;
  enabled: boolean;
  updated_at: number;
}

export interface RuleRecord {
  id: string;
  text: string;
  source: string;
  enabled: boolean;
  updated_at: number;
}

export interface ScoreRecord {
  id: string;
  session_id: string;
  score: number;
  summary: string;
  created_at: number;
}

export interface VocabRecord {
  id: string;
  wrong: string;
  right: string;
  updated_at: number;
}

export interface MemoryHit {
  id: string;
  snippet: string;
  rank?: number;
}

export interface JobProfile {
  id: string;
  name: string;
  resume_doc_id?: string | null;
  vacancy_doc_id?: string | null;
  is_active: boolean;
  updated_at: number;
}

/**
 * Lists all interview sessions ordered by updated_at descending.
 */
export async function listSessions(invoker: Invoker): Promise<SessionSummary[]> {
  return invoker<SessionSummary[]>('interview_list_sessions');
}

/**
 * Retrieves a session and its turns ordered by created_at ascending.
 */
export async function getSession(invoker: Invoker, id: string): Promise<SessionDetail | null> {
  return invoker<SessionDetail | null>('interview_get_session', { id });
}

/**
 * Deletes a session and all its associated turns.
 */
export async function deleteSession(invoker: Invoker, id: string): Promise<void> {
  return invoker<void>('interview_delete_session', { id });
}

/**
 * Lists all prompt templates ordered by is_default descending, then updated_at descending.
 */
export async function listPrompts(invoker: Invoker): Promise<PromptRecord[]> {
  return invoker<PromptRecord[]>('interview_list_prompts');
}

/**
 * Saves or updates a prompt template.
 * If id is omitted or null, backend inserts or updates by name.
 */
export async function savePrompt(
  invoker: Invoker,
  name: string,
  body: string,
  id?: string | null,
): Promise<string> {
  return invoker<string>('interview_save_prompt', {
    name,
    body,
    id: id ?? null,
  });
}

/**
 * Deletes a prompt template by ID.
 */
export async function deletePrompt(invoker: Invoker, id: string): Promise<void> {
  return invoker<void>('interview_delete_prompt', { id });
}

/**
 * Sets a prompt as default, clearing default from others.
 * Pass null or undefined to unset all defaults.
 */
export async function setDefaultPrompt(
  invoker: Invoker,
  id?: string | null,
): Promise<void> {
  return invoker<void>('interview_set_default_prompt', { id: id ?? null });
}

/**
 * Finds the current default prompt template, or null if none is marked default.
 */
export async function getDefaultPrompt(invoker: Invoker): Promise<PromptRecord | null> {
  const prompts = await listPrompts(invoker);
  return prompts.find((p) => p.is_default) ?? null;
}

/**
 * Lists all context documents.
 */
export async function listDocs(invoker: Invoker): Promise<DocRecord[]> {
  return invoker<DocRecord[]>('interview_list_docs');
}

/**
 * Saves or updates a context document.
 * If id is omitted or null, backend inserts or updates by name.
 */
export async function saveDoc(
  invoker: Invoker,
  name: string,
  body: string,
  kind?: string | null,
  id?: string | null,
): Promise<string> {
  return invoker<string>('interview_save_doc', {
    name,
    body,
    kind: kind ?? null,
    id: id ?? null,
  });
}

/**
 * Deletes a context document by ID.
 */
export async function deleteDoc(invoker: Invoker, id: string): Promise<void> {
  return invoker<void>('interview_delete_doc', { id });
}

/**
 * Sets a context document enabled or disabled.
 */
export async function setDocEnabled(
  invoker: Invoker,
  id: string,
  enabled: boolean,
): Promise<void> {
  return invoker<void>('interview_set_doc_enabled', { id, enabled });
}

/**
 * Retrieves all enabled context documents preserving returned order.
 */
export async function getEnabledDocs(invoker: Invoker): Promise<DocRecord[]> {
  const docs = await listDocs(invoker);
  return docs.filter((d) => Boolean(d.enabled));
}

/**
 * Lists all self-learning and manual interview rules.
 */
export async function listRules(invoker: Invoker): Promise<RuleRecord[]> {
  return invoker<RuleRecord[]>('interview_list_rules');
}

/**
 * Saves or updates an interview rule.
 */
export async function saveRule(
  invoker: Invoker,
  text: string,
  source?: string | null,
  id?: string | null,
): Promise<string> {
  return invoker<string>('interview_save_rule', {
    text,
    source: source ?? null,
    id: id ?? null,
  });
}

/**
 * Deletes an interview rule by ID.
 */
export async function deleteRule(invoker: Invoker, id: string): Promise<void> {
  return invoker<void>('interview_delete_rule', { id });
}

/**
 * Sets an interview rule enabled or disabled.
 */
export async function setRuleEnabled(
  invoker: Invoker,
  id: string,
  enabled: boolean,
): Promise<void> {
  return invoker<void>('interview_set_rule_enabled', { id, enabled });
}

/**
 * Retrieves all enabled interview rules preserving returned order.
 */
export async function getEnabledRules(invoker: Invoker): Promise<RuleRecord[]> {
  const rules = await listRules(invoker);
  return rules.filter((r) => Boolean(r.enabled));
}

/**
 * Saves an evaluation score for an interview session.
 */
export async function saveScore(
  invoker: Invoker,
  sessionId: string,
  score: number,
  summary: string,
): Promise<string> {
  return invoker<string>('interview_save_score', {
    sessionId,
    score,
    summary,
  });
}

/**
 * Lists all evaluation scores recorded for a session.
 */
export async function listScores(
  invoker: Invoker,
  sessionId: string,
): Promise<ScoreRecord[]> {
  return invoker<ScoreRecord[]>('interview_list_scores', {
    sessionId,
  });
}

/**
 * Lists all vocabulary corrections ordered by updated_at descending.
 */
export async function listVocab(invoker: Invoker): Promise<VocabRecord[]> {
  return invoker<VocabRecord[]>('interview_vocab_list');
}

/**
 * Saves or updates a vocabulary correction (wrong -> right).
 */
export async function saveVocab(
  invoker: Invoker,
  wrong: string,
  right: string,
  id?: string | null,
): Promise<string> {
  return invoker<string>('interview_vocab_save', {
    wrong,
    right,
    id: id ?? null,
  });
}

/**
 * Deletes a vocabulary correction by ID.
 */
export async function deleteVocab(invoker: Invoker, id: string): Promise<void> {
  return invoker<void>('interview_vocab_delete', { id });
}

/**
 * Appends a turn to an interview session.
 */
export async function appendTurn(
  invoker: Invoker,
  sessionId: string,
  role: string,
  text: string,
): Promise<string> {
  return invoker<string>('interview_append_turn', {
    sessionId,
    role,
    text,
  });
}

/**
 * Indexes text into the interview memory table, optionally linked to a session.
 */
export async function memoryIndex(
  invoker: Invoker,
  sessionId: string | null | undefined,
  text: string,
): Promise<string> {
  return invoker<string>('interview_memory_index', {
    session_id: sessionId ?? null,
    text,
  });
}

/**
 * Searches interview memory by query, returning ranked snippet hits.
 */
export async function memorySearch(
  invoker: Invoker,
  query: string,
  limit: number = 3,
): Promise<MemoryHit[]> {
  return invoker<MemoryHit[]>('interview_memory_search', {
    query,
    limit,
  });
}

/**
 * Lists all job profiles ordered by updated_at descending.
 */
export async function jobList(invoker: Invoker): Promise<JobProfile[]> {
  return invoker<JobProfile[]>('interview_jobprofile_list');
}

/**
 * Saves or updates a job profile.
 */
export async function jobSave(
  invoker: Invoker,
  name: string,
  resume?: string | null,
  vacancy?: string | null,
  id?: string | null,
): Promise<string> {
  return invoker<string>('interview_jobprofile_save', {
    name,
    resume_doc_id: resume ?? null,
    vacancy_doc_id: vacancy ?? null,
    id: id ?? null,
  });
}

/**
 * Deletes a job profile by ID.
 */
export async function jobDelete(invoker: Invoker, id: string): Promise<void> {
  return invoker<void>('interview_jobprofile_delete', { id });
}

/**
 * Activates a job profile by ID, deactivating any previously active profile.
 * Pass null or undefined to clear active profile.
 */
export async function jobActivate(
  invoker: Invoker,
  id?: string | null,
): Promise<void> {
  return invoker<void>('interview_jobprofile_activate', { id: id ?? null });
}

// Aliases
export const listJobs = jobList;
export const saveJob = jobSave;
export const deleteJob = jobDelete;
export const activateJob = jobActivate;
