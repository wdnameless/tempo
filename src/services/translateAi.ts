import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './platform';
import { TRANSLATE_ERRORS, extractTranslateErrorCode } from './translate';

export type SummarizeLength = 'short' | 'medium' | 'detailed';
export type RewriteStyle = 'formal' | 'casual' | 'concise' | 'detailed' | 'simplified';

export interface TranslateAiResponse {
  text: string;
}

export const SUMMARIZE_LENGTHS: SummarizeLength[] = ['short', 'medium', 'detailed'];
export const REWRITE_STYLES: RewriteStyle[] = [
  'formal',
  'casual',
  'concise',
  'detailed',
  'simplified',
];

async function invokeAiCommand(
  cmd: 'translate_summarize' | 'translate_rewrite',
  text: string,
  argPayload: Record<string, string>,
): Promise<TranslateAiResponse> {
  const trimmed = text ? text.trim() : '';
  if (!trimmed) {
    throw new Error('empty: text is empty');
  }
  if (!isTauri()) {
    throw new Error('offline: tauri environment not available');
  }
  return await invoke<TranslateAiResponse>(cmd, {
    text: trimmed,
    ...argPayload,
  });
}

export async function summarizeText(
  text: string,
  length: SummarizeLength = 'medium',
): Promise<TranslateAiResponse> {
  return await invokeAiCommand('translate_summarize', text, { length });
}

export async function rewriteText(
  text: string,
  style: RewriteStyle = 'formal',
): Promise<TranslateAiResponse> {
  return await invokeAiCommand('translate_rewrite', text, { style });
}

export { TRANSLATE_ERRORS, extractTranslateErrorCode };
