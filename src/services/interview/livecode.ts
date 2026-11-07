// src/services/interview/livecode.ts
// Answer mode parsers for thought traces and livecode blocks.

export interface ThoughtSplit {
  thought: string;
  spoken: string;
}

/**
 * Splits answer text into reasoning (<think>...</think>) and spoken response.
 * Tolerates streaming (unclosed <think> tag).
 */
export function splitThought(text: string): ThoughtSplit {
  if (!text) {
    return { thought: '', spoken: '' };
  }

  // Look for opening <think> tag (case-insensitive)
  const openMatch = text.match(/<\s*think\s*>/i);
  if (!openMatch || openMatch.index === undefined) {
    return { thought: '', spoken: text.trim() };
  }

  const openEndIndex = openMatch.index + openMatch[0].length;
  const closeMatch = text.slice(openEndIndex).match(/<\s*\/think\s*>/i);

  const before = text.slice(0, openMatch.index).trim();

  if (closeMatch && closeMatch.index !== undefined) {
    const thought = text.slice(openEndIndex, openEndIndex + closeMatch.index).trim();
    const after = text.slice(openEndIndex + closeMatch.index + closeMatch[0].length).trim();
    const spoken = before ? (after ? `${before}\n\n${after}` : before) : after;
    return { thought, spoken };
  }

  // Unclosed tag (streaming thought in progress)
  const thought = text.slice(openEndIndex).trim();
  return { thought, spoken: before };
}

export interface ParsedLivecode {
  plan: string;
  code: string;
  language?: string;
  narration: string;
}

/**
 * Parses livecode answer into plan sentence, fenced code block, and narration.
 * Handles both closed (```...```) and streaming unclosed (```...) fences.
 */
export function parseLivecode(text: string): ParsedLivecode {
  if (!text) {
    return { plan: '', code: '', narration: '' };
  }

  // Match ```lang\ncode``` or ```lang\ncode (streaming)
  const fenceRegex = /```([a-zA-Z0-9_+-]*)\r?\n?([\s\S]*?)(?:```|$)/;
  const match = text.match(fenceRegex);

  if (!match || match.index === undefined) {
    return { plan: '', code: '', narration: text.trim() };
  }

  const plan = text.slice(0, match.index).trim();
  const language = match[1]?.trim() || undefined;
  // Preserve indentation in code; remove trailing newline before closing fence if present
  const rawCode = match[2] ?? '';
  const code = rawCode.replace(/\r?\n$/, '');
  const narration = text.slice(match.index + match[0].length).trim();

  return { plan, code, language, narration };
}

export type DetectedAnswerMode = 'thought' | 'livecode' | 'interview';

/**
 * Detects the answer mode of stored text by inspecting thought tags and code fences.
 * If thought part is non-empty -> 'thought'; elif code fence present -> 'livecode'; else 'interview'.
 */
export function detectAnswerMode(text: string): DetectedAnswerMode {
  if (!text) return 'interview';
  const { thought } = splitThought(text);
  if (thought.trim().length > 0) {
    return 'thought';
  }
  const { code } = parseLivecode(text);
  if (code.trim().length > 0) {
    return 'livecode';
  }
  return 'interview';
}
