import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { NotesEditor } from '../../../NotesEditor';
import type { NotesEditorHandle } from '../types';

describe('T1: NotesEditor Markdown Round-Trip (Byte-identical)', () => {
  const fixtures = [
    {
      name: 'Headings (# through ######)',
      content: [
        '# Heading 1',
        '## Heading 2',
        '### Heading 3',
        '#### Heading 4',
        '##### Heading 5',
        '###### Heading 6',
      ].join('\n'),
    },
    {
      name: 'Lists (ordered, bullet, nested)',
      content: [
        '- Item 1',
        '- Item 2',
        '  - Nested A',
        '  - Nested B',
        '1. First',
        '2. Second',
        '   1. Sub 1',
        '   2. Sub 2',
      ].join('\n'),
    },
    {
      name: 'Tasks (checked, unchecked, nested)',
      content: [
        '- [ ] Incomplete task',
        '- [x] Completed task',
        '  - [ ] Indented incomplete',
        '  - [x] Indented complete',
        '1. [ ] Numbered task',
      ].join('\n'),
    },
    {
      name: 'Quotes (standard and nested)',
      content: [
        '> Single line quote',
        '>',
        '> Multi line quote',
        '>> Nested quote level 2',
      ].join('\n'),
    },
    {
      name: 'Code blocks and inline code',
      content: [
        'Inline `const x = 42;` in a sentence.',
        '',
        '```typescript',
        'export function test(): boolean {',
        '  return true;',
        '}',
        '```',
      ].join('\n'),
    },
    {
      name: 'GFM Tables',
      content: [
        '| Header 1 | Header 2 | Header 3 |',
        '| --- | --- | --- |',
        '| Cell 1 | Cell 2 | Cell 3 |',
        '| Cell 4 | Cell 5 | Cell 6 |',
      ].join('\n'),
    },
    {
      name: 'Links and Wikilinks',
      content: [
        'Standard link: [Google](https://google.com)',
        'Wikilink: [[My Target Note]]',
        'Broken wikilink: [[Unknown Note]]',
        'Canvas embed: ![canvas:abc-123](./assets/abc-123.excalidraw.json)',
      ].join('\n'),
    },
    {
      name: 'Cyrillic unicode and special markdown characters',
      content: [
        '# Заметки на русском языке',
        '',
        'Привет, мир! Это параграф с **жирным** и *курсивным* текстом.',
        'Связи: [[Планы на завтра]] и [[Список покупок]].',
        '',
        '- [ ] Купить хлеб',
        '- [x] Запустить vitest',
      ].join('\n'),
    },
  ];

  fixtures.forEach(({ name, content }) => {
    it(`preserves content byte-for-byte on open -> save for: ${name}`, () => {
      let handle: NotesEditorHandle | null = null;
      let savedContent = '';
      const onSave = vi.fn((val: string) => {
        savedContent = val;
      });

      render(
        <NotesEditor
          value={content}
          onChange={vi.fn()}
          onSave={onSave}
          handleRef={(h) => {
            handle = h;
          }}
        />
      );

      expect(handle).not.toBeNull();
      const container = document.querySelector('.cm-content');
      expect(container).not.toBeNull();

      // Simulate blur to trigger onSave
      const cmContent = container as HTMLElement;
      cmContent.dispatchEvent(new FocusEvent('blur'));

      expect(onSave).toHaveBeenCalledWith(content);
      expect(savedContent).toBe(content);
    });
  });
});
