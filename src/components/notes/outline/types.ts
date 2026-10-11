import type { NotesEditorHandle } from '../editor/types';

export interface HeadingItem {
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  pos: number;
}

export interface OutlinePanelProps {
  handle: NotesEditorHandle | null;
  docText?: string;
  className?: string;
  onSelectHeading?: (pos: number) => void;
}
