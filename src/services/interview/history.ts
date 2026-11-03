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
