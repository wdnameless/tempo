import React, { useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';

export interface WordListEditorProps {
  label: string;
  description?: string;
  hint?: string;
  values: string[];
  placeholder?: string;
  disabled?: boolean;
  testId: string;
  addLabel: string;
  clearLabel: string;
  /** Case-insensitive dedupe + lowercase, for words that are matched lowercased. */
  normalizeToLowerCase?: boolean;
  onChange: (next: string[]) => void;
}

/**
 * Chip editor for a list of short strings (filler words, language tags).
 *
 * Extracted rather than copied: the custom-words section already had this shape,
 * and three more settings need it. Accepts comma/newline separated pastes because
 * people paste "ну, вот, типа" as one string.
 */
export const WordListEditor: React.FC<WordListEditorProps> = ({
  label,
  description,
  hint,
  values,
  placeholder,
  disabled = false,
  testId,
  addLabel,
  clearLabel,
  normalizeToLowerCase = false,
  onChange,
}) => {
  const [input, setInput] = useState('');

  const commit = () => {
    const entries = input
      .split(/[,\n]+/)
      .map((w) => w.trim())
      .filter(Boolean)
      .map((w) => (normalizeToLowerCase ? w.toLowerCase() : w));
    if (entries.length === 0) {
      setInput('');
      return;
    }
    const existing = new Set(values.map((v) => (normalizeToLowerCase ? v.toLowerCase() : v)));
    const fresh = entries.filter((w) => !existing.has(normalizeToLowerCase ? w.toLowerCase() : w));
    if (fresh.length > 0) onChange([...values, ...fresh]);
    setInput('');
  };

  return (
    <div data-testid={testId} className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex flex-col gap-0.5">
          <div className="text-sm font-medium" style={{ color: 'var(--text)' }}>
            {label}
          </div>
          {description && (
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {description}
            </div>
          )}
        </div>
        {values.length > 0 && !disabled && (
          <button
            type="button"
            onClick={() => onChange([])}
            data-testid={`${testId}-clear`}
            className="flex items-center gap-1 text-xs px-2 py-1 rounded hover:bg-[var(--elevated)] transition-colors cursor-pointer text-red-400 hover:text-red-300"
          >
            <Trash2 className="w-3 h-3" />
            <span>{clearLabel}</span>
          </button>
        )}
      </div>

      <div className="flex gap-2">
        <input
          type="text"
          data-testid={`${testId}-input`}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            }
          }}
          placeholder={placeholder}
          disabled={disabled}
          className="flex-1 px-3 py-2 rounded-[8px] border text-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-40 disabled:cursor-not-allowed"
          style={{
            backgroundColor: 'var(--elevated)',
            borderColor: 'var(--border)',
            color: 'var(--text)',
          }}
        />
        <button
          type="button"
          data-testid={`${testId}-add`}
          onClick={commit}
          disabled={disabled || !input.trim()}
          className="flex items-center gap-1.5 px-3 py-2 rounded-[8px] text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{addLabel}</span>
        </button>
      </div>

      {hint && (
        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {hint}
        </div>
      )}

      {values.length > 0 && (
        <div className="flex flex-wrap gap-1.5" data-testid={`${testId}-chips`}>
          {values.map((word) => (
            <span
              key={word}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs border"
              style={{
                backgroundColor: 'var(--elevated)',
                borderColor: 'var(--border)',
                color: 'var(--text)',
              }}
            >
              {word}
              <button
                type="button"
                aria-label={`${clearLabel}: ${word}`}
                data-testid={`${testId}-remove-${word}`}
                disabled={disabled}
                onClick={() => onChange(values.filter((v) => v !== word))}
                className="hover:text-red-400 transition-colors cursor-pointer disabled:opacity-40"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
};

export default WordListEditor;
