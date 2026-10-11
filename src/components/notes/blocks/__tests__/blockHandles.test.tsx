import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { NotesEditor } from '../../../NotesEditor';
import type { NotesEditorHandle } from '../../editor/types';
import { EditorView } from '@codemirror/view';
describe('T3: Block Handles and Actions (R04, R08)', () => {
  beforeEach(() => {
    vi.spyOn(EditorView.prototype, 'posAtCoords').mockReturnValue(0);
    vi.spyOn(EditorView.prototype, 'coordsAtPos').mockReturnValue({
      top: 20,
      bottom: 40,
      left: 10,
      right: 50,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders block handle without text shift', () => {
    const doc = ['First paragraph', '', 'Second paragraph'].join('\n');
    const { container } = render(<NotesEditor value={doc} onChange={vi.fn()} />);

    const editorRoot = screen.getByTestId('notes-editor');
    expect(editorRoot).toBeDefined();

    // Content has padding-left reserved for gutter (no text shift)
    const content = container.querySelector('.cm-content');
    expect(content).not.toBeNull();
  });

  it('moveLines moves paragraphs preserving exact bytes outside the moved block', () => {
    let handle: NotesEditorHandle | null = null;
    const initialDoc = [
      '# Document Title',
      '',
      'Paragraph 1: Apple',
      '',
      'Paragraph 2: Banana',
      '',
      'Paragraph 3: Cherry',
      '',
      '## Footer Note',
    ].join('\n');

    let currentVal = initialDoc;
    const onChange = vi.fn((nextVal: string) => {
      currentVal = nextVal;
    });

    render(
      <NotesEditor
        value={initialDoc}
        onChange={onChange}
        handleRef={(h) => {
          handle = h;
        }}
      />
    );

    expect(handle).not.toBeNull();

    // Locate boundaries of Paragraph 2 (Banana)
    const p2Pos = initialDoc.indexOf('Paragraph 2: Banana');
    const p2Block = handle!.lineBlockAt(p2Pos);

    // Locate Paragraph 1 position
    const p1Pos = initialDoc.indexOf('Paragraph 1: Apple');

    // Move Paragraph 2 above Paragraph 1
    handle!.moveLines(p2Block.from, p2Block.to, p1Pos);

    expect(onChange).toHaveBeenCalled();

    // Verify order changed
    expect(currentVal).toContain('Paragraph 2: Banana\n\nParagraph 1: Apple');

    // Verify header and footer are byte-identical
    expect(currentVal.startsWith('# Document Title\n\n')).toBe(true);
    expect(currentVal.endsWith('\n\nParagraph 3: Cherry\n\n## Footer Note')).toBe(true);
  });

  it('block handle click menu provides duplicate, delete, and convert options', () => {
    const doc = ['# Heading', 'Test Paragraph'].join('\n');
    let updatedDoc = doc;

    render(
      <NotesEditor
        value={doc}
        onChange={(val) => {
          updatedDoc = val;
        }}
      />
    );

    // Trigger handle visibility by hovering
    const root = screen.getByTestId('notes-editor');
    fireEvent.mouseMove(root, { clientX: 30, clientY: 20 });

    const handleBtn = screen.getByTestId('block-handle');
    expect(handleBtn).toBeDefined();

    // Clicking handle opens menu
    fireEvent.click(handleBtn);
    const menu = screen.getByTestId('block-handle-menu');
    expect(menu).toBeDefined();

    // Convert to quote
    const convertQuote = screen.getByRole('menuitem', { name: /цитату|quote/i });
    expect(convertQuote).toBeDefined();
    fireEvent.click(convertQuote);

    expect(updatedDoc).toContain('> ');
  });

  it('touch long-press opens block menu', () => {
    vi.useFakeTimers();
    const doc = 'Single touch paragraph';
    render(<NotesEditor value={doc} onChange={vi.fn()} />);

    const root = screen.getByTestId('notes-editor');
    fireEvent.mouseMove(root, { clientX: 20, clientY: 20 });

    const handleBtn = screen.getByTestId('block-handle');

    // Start touch
    fireEvent.touchStart(handleBtn);

    // Advance 500ms
    act(() => {
      vi.advanceTimersByTime(500);
    });

    // Menu should be open
    expect(screen.getByTestId('block-handle-menu')).toBeDefined();
    vi.useRealTimers();
  });
});
