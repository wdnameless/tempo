import React from 'react';
import { Link as LinkIcon, FileText } from 'lucide-react';
import { I18nService } from '../../../services/i18n';
import type { BacklinksPanelProps } from './types';

export function BacklinksPanel({
  backlinks,
  onSelectBacklink,
  className = '',
}: BacklinksPanelProps): React.ReactElement {
  const t = I18nService.t();

  return (
    <div
      data-testid="notes-backlinks-panel"
      className={`mt-8 border-t border-[var(--border)] pt-4 select-none ${className}`}
    >
      <div className="flex items-center space-x-2 text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
        <LinkIcon className="h-3.5 w-3.5" />
        <span>{t.notesBacklinks}</span>
        {backlinks.length > 0 && (
          <span className="rounded-full bg-[var(--elevated)] border border-[var(--border)] px-1.5 py-0.2 text-[10px]">
            {backlinks.length}
          </span>
        )}
      </div>

      <div className="mt-2">
        {backlinks.length === 0 ? (
          <p data-testid="notes-backlinks-empty" className="text-xs text-[var(--text-muted)]">
            {t.notesNoBacklinks}
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {backlinks.map((bl) => (
              <button
                key={`${bl.kind}-${bl.id}`}
                type="button"
                data-testid="notes-backlink-item"
                data-backlink-id={bl.id}
                onClick={() => onSelectBacklink(bl)}
                className="flex items-center space-x-1.5 rounded-[8px] border border-[var(--border)] bg-[var(--elevated)] px-2.5 py-1 text-xs text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer"
              >
                <FileText className="h-3 w-3 text-[var(--text-muted)]" />
                <span>{bl.title || t.titleNotes}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
