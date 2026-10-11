import type { LineBlock } from '../editor/types';

export type BlockConvertKind = 'h1' | 'h2' | 'h3' | 'quote' | 'code';
export type BlockActionKind = 'duplicate' | 'delete' | BlockConvertKind;

export interface BlockHandleState {
  block: LineBlock | null;
  top: number;
  visible: boolean;
  menuOpen: boolean;
}
