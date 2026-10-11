import type React from 'react';

export type SlashBlockKind =
  | 'h1'
  | 'h2'
  | 'h3'
  | 'bullet'
  | 'ordered'
  | 'task'
  | 'quote'
  | 'code'
  | 'hr'
  | 'table3x3'
  | 'canvas';

export interface HeadingItem {
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  pos: number;
}

export interface LinkItem {
  text: string;
  from: number;
  to: number;
}

export interface LineBlock {
  from: number;
  to: number;
}

/**
 * NotesEditorHandle — the single contract to CodeMirror.
 * Owned by T1, consumed by T2-T6.
 */
export interface NotesEditorHandle {
  insertBlock(kind: SlashBlockKind, pos?: number): void;
  moveLines(from: number, to: number, target: number): void;
  lineBlockAt(pos: number): LineBlock;
  headings(): HeadingItem[];
  scrollTo(pos: number): void;
  currentHeadingPos(): number | null;
  linksInDoc(): LinkItem[];
  goToNoteByTitle(title: string): Promise<void>;
  insertCanvasEmbed(canvasId: string, pos?: number): void;
}

export interface TaskCheckboxLabels {
  completed?: string;
  incomplete?: string;
}

export interface NotesEditorProps {
  value: string;
  onChange: (markdown: string) => void;
  onSave?: (markdown: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  className?: string;
  taskCompletedLabel?: string;
  taskIncompleteLabel?: string;
  handleRef?: React.Ref<NotesEditorHandle>;
  notePath?: string | null;
  onLinkClick?: (title: string) => void;
  onNavigateNote?: (title: string) => void;
  knownTitles?: string[];
}
