import { EditorView } from '@codemirror/view';
import type { LineBlock } from '../editor/types';
import type { BlockConvertKind } from './types';

export function duplicateBlock(view: EditorView, block: LineBlock): void {
  const text = view.state.doc.sliceString(block.from, block.to);
  view.dispatch({
    changes: { from: block.to, to: block.to, insert: '\n' + text },
  });
}

export function deleteBlock(view: EditorView, block: LineBlock): void {
  const doc = view.state.doc;
  let from = block.from;
  let to = block.to;

  // If there is a newline right after the block, consume it
  if (to < doc.length && doc.sliceString(to, to + 1) === '\n') {
    to += 1;
  } else if (from > 0 && doc.sliceString(from - 1, from) === '\n') {
    // Or if at the end of the document, consume the preceding newline
    from -= 1;
  }

  view.dispatch({
    changes: { from, to, insert: '' },
  });
}

export function convertBlock(
  view: EditorView,
  block: LineBlock,
  target: BlockConvertKind
): void {
  const doc = view.state.doc;
  const rawText = doc.sliceString(block.from, block.to);
  const lines = rawText.split('\n');

  let newText: string;

  if (target === 'code') {
    newText = '```\n' + rawText + '\n```';
  } else if (target === 'quote') {
    newText = lines
      .map((l) => (l.startsWith('> ') ? l : `> ${l}`))
      .join('\n');
  } else {
    // h1, h2, h3
    const prefix = target === 'h1' ? '# ' : target === 'h2' ? '## ' : '### ';
    // Clean existing heading / list / quote prefix from lines
    newText = lines
      .map((l) => {
        const cleaned = l.replace(/^(#{1,6}\s+|>\s*|[-*+]\s*|\d+\.\s*)/, '');
        return `${prefix}${cleaned}`;
      })
      .join('\n');
  }

  view.dispatch({
    changes: { from: block.from, to: block.to, insert: newText },
  });
}
