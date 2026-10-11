import type { SlashBlockKind } from '../editor/types';

export interface SlashMenuItem {
  kind: SlashBlockKind;
  title: string;
  description: string;
  disabled?: boolean;
  tooltip?: string;
}

export interface SlashMenuState {
  isOpen: boolean;
  query: string;
  slashPos: number;
  cursorPos: number;
  coords: { top: number; left: number } | null;
  selectedIndex: number;
}
