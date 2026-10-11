import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { NotesEditor } from '../../../NotesEditor';
import type { NotesEditorHandle } from '../../editor/types';
import { SlashMenu } from '../SlashMenu';
import { getSlashMenuItems, filterSlashItems } from '../slashItems';
import { readNoteFile } from '../../../../services/vault';

const testVaultFiles = new Map<string, string>();
vi.mock('../../../../services/vault', () => ({
  writeNoteFile: vi.fn(async (path: string, content: string) => {
    testVaultFiles.set(path, content);
  }),
  readNoteFile: vi.fn(async (path: string) => {
    return testVaultFiles.get(path);
  }),
}));
describe('T2: Slash Menu (R03, R08)', () => {
  it('includes all 11 SlashBlockKind items', () => {
    const items = getSlashMenuItems('test.md');
    const kinds = items.map((i) => i.kind);
    expect(kinds).toEqual([
      'h1',
      'h2',
      'h3',
      'bullet',
      'ordered',
      'task',
      'quote',
      'code',
      'hr',
      'table3x3',
      'canvas',
    ]);
  });

  it('disables canvas item with tooltip when notePath is null', () => {
    const items = getSlashMenuItems(null);
    const canvasItem = items.find((i) => i.kind === 'canvas');
    expect(canvasItem).toBeDefined();
    expect(canvasItem?.disabled).toBe(true);
    expect(canvasItem?.tooltip).toBeDefined();
  });

  it('filters items correctly based on query', () => {
    const items = getSlashMenuItems('test.md');
    const filteredH = filterSlashItems(items, 'h2');
    expect(filteredH.some((i) => i.kind === 'h2')).toBe(true);

    const filteredTable = filterSlashItems(items, 'table');
    expect(filteredTable.some((i) => i.kind === 'table3x3')).toBe(true);
  });

  it('SlashMenu component renders items and handles selection', () => {
    const items = getSlashMenuItems('test.md');
    const onSelect = vi.fn();
    const onClose = vi.fn();

    render(
      <SlashMenu
        items={items}
        selectedIndex={1}
        coords={{ top: 100, left: 50 }}
        onSelect={onSelect}
        onClose={onClose}
      />
    );

    const menu = screen.getByTestId('slash-menu');
    expect(menu).toBeDefined();

    const h2Item = screen.getByRole('menuitem', { name: /заголовок 2|heading 2/i });
    expect(h2Item).toBeDefined();

    fireEvent.click(h2Item);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ kind: 'h2' }));
  });

  it('SlashMenu closes on outside click', () => {
    const items = getSlashMenuItems('test.md');
    const onClose = vi.fn();

    render(
      <div>
        <div data-testid="outside">Outside</div>
        <SlashMenu
          items={items}
          selectedIndex={0}
          coords={{ top: 50, left: 50 }}
          onSelect={vi.fn()}
          onClose={onClose}
        />
      </div>
    );

    fireEvent.mouseDown(screen.getByTestId('outside'));
    expect(onClose).toHaveBeenCalled();
  });

  it('canvas item creates real vault file + MD line when notePath is set', async () => {
    let handle: NotesEditorHandle | null = null;
    const onChange = vi.fn();
    const notePath = 'Daily/2026-10-12.md';

    render(
      <NotesEditor
        value=""
        onChange={onChange}
        notePath={notePath}
        handleRef={(h) => {
          handle = h;
        }}
      />
    );

    expect(handle).not.toBeNull();
    handle!.insertBlock('canvas', 0);

    await waitFor(async () => {
      expect(onChange).toHaveBeenCalled();
      const calls = onChange.mock.calls;
      const lastCallArg = (calls[calls.length - 1]?.[0] as string | undefined) ?? '';
      expect(lastCallArg).toContain('![canvas:');

      // Extract canvasId from MD
      const match = lastCallArg.match(/!\[canvas:([a-z0-9-]+)\]/);
      expect(match).not.toBeNull();
      const canvasId = match![1];

      // File was written to vault
      const assetPath = `Daily/assets/${canvasId}.excalidraw.json`;
      const file = await readNoteFile(assetPath);
      expect(file).toBeDefined();
      expect(JSON.parse(file).type).toBe('excalidraw');
    });
  });
});
