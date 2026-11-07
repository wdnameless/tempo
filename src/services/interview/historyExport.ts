// src/services/interview/historyExport.ts
// Export builders for interview sessions (JSON and Markdown) and search filter helpers.

import type { SessionDetail, SessionSummary, PromptRecord } from './history';

/**
 * Serializes multiple session details into formatted JSON.
 */
export function exportSessionsToJson(sessions: SessionDetail[]): string {
  return JSON.stringify(sessions, null, 2);
}

/**
 * Serializes a single session detail into formatted JSON.
 */
export function exportSingleSessionToJson(session: SessionDetail): string {
  return JSON.stringify(session, null, 2);
}

/**
 * Formats a single session detail into clean Markdown with headers and turn roles.
 */
export function exportSingleSessionToMarkdown(detail: SessionDetail): string {
  const session = detail.session;
  const turns = detail.turns || [];
  const title = session.title || 'Interview Session';
  const dateStr = session.updated_at
    ? new Date(session.updated_at).toLocaleString()
    : session.created_at
    ? new Date(session.created_at).toLocaleString()
    : '';

  const lines: string[] = [
    `# ${title}`,
    `**Session ID**: ${session.id}`,
    `**Scenario**: ${session.scenario || 'interview'}`,
    dateStr ? `**Date**: ${dateStr}` : '',
    '',
    '---',
    '',
  ].filter(Boolean);

  if (turns.length === 0) {
    lines.push('_No turns recorded in this session._');
  } else {
    for (const turn of turns) {
      const roleLabel =
        turn.role === 'question'
          ? 'Interviewer (Q)'
          : turn.role === 'answer'
          ? 'Candidate (A)'
          : 'Note';
      lines.push(`### ${roleLabel}`);
      lines.push(turn.text);
      lines.push('');
    }
  }

  return lines.join('\n').trim();
}

/**
 * Formats an array of session details into a combined Markdown document.
 */
export function exportSessionsToMarkdown(sessions: SessionDetail[]): string {
  return sessions.map(exportSingleSessionToMarkdown).join('\n\n---\n\n');
}

/**
 * Filters a list of session summaries by title or turns text (case-insensitive).
 */
export function filterSessions(
  sessions: SessionSummary[],
  query: string,
  detailsMap?: Record<string, SessionDetail | null>,
): SessionSummary[] {
  if (!query || !query.trim()) return sessions;
  const q = query.trim().toLowerCase();
  return sessions.filter((s) => {
    if (s.title && s.title.toLowerCase().includes(q)) return true;
    const detail = detailsMap?.[s.id];
    if (detail?.turns) {
      return detail.turns.some((t) => t.text && t.text.toLowerCase().includes(q));
    }
    return false;
  });
}

/**
 * Filters a list of prompt records by name or body (case-insensitive).
 */
export function filterPrompts(prompts: PromptRecord[], query: string): PromptRecord[] {
  if (!query || !query.trim()) return prompts;
  const q = query.trim().toLowerCase();
  return prompts.filter(
    (p) =>
      (p.name && p.name.toLowerCase().includes(q)) ||
      (p.body && p.body.toLowerCase().includes(q)),
  );
}

/**
 * Triggers a browser/webview download via Blob and temporary anchor element.
 */
export function downloadFile(filename: string, content: string, mimeType: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const uri = URL.createObjectURL(new Blob([content], { type: mimeType }));
  const link = Object.assign(document.createElement('a'), { href: uri, download: filename });
  link.click();
  setTimeout(() => URL.revokeObjectURL(uri), 500);
}
