import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { NotesEditor } from '../../../NotesEditor';
import type { NotesEditorHandle } from '../types';

describe('T1: NotesEditorHandle and Wikilinks', () => {
  it('implements headings() correctly parsing levels and text', () => {
    let handle: NotesEditorHandle | null = null;
    const doc = [
      '# Main Title',
      'Some text here',
      '## Section 1',
      '### Subsection A',
      '#### Deep Section',
      '##### Five',
      '###### Six',
    ].join('\n');

    render(
      <NotesEditor
        value={doc}
        onChange={vi.fn()}
        handleRef={(h) => {
          handle = h;
        }}
      />
    );

    expect(handle).not.toBeNull();
    const hs = handle!.headings();
    expect(hs).toHaveLength(6);
    expect(hs[0]).toMatchObject({ level: 1, text: 'Main Title' });
    expect(hs[1]).toMatchObject({ level: 2, text: 'Section 1' });
    expect(hs[2]).toMatchObject({ level: 3, text: 'Subsection A' });
    expect(hs[3]).toMatchObject({ level: 4, text: 'Deep Section' });
    expect(hs[4]).toMatchObject({ level: 5, text: 'Five' });
    expect(hs[5]).toMatchObject({ level: 6, text: 'Six' });
  });

  it('implements currentHeadingPos() highlighting active section', () => {
    let handle: NotesEditorHandle | null = null;
    const doc = ['# Heading One', 'Paragraph 1', '## Heading Two', 'Paragraph 2'].join('\n');

    render(
      <NotesEditor
        value={doc}
        onChange={vi.fn()}
        handleRef={(h) => {
          handle = h;
        }}
      />
    );

    const hs = handle!.headings();
    expect(handle!.currentHeadingPos()).toBe(hs[0].pos);
  });

  it('scans linksInDoc() for [[ ]] wikilinks', () => {
    let handle: NotesEditorHandle | null = null;
    const doc = 'Check out [[Page One]] and also [[Another Page]] in this note.';

    render(
      <NotesEditor
        value={doc}
        onChange={vi.fn()}
        handleRef={(h) => {
          handle = h;
        }}
      />
    );

    const links = handle!.linksInDoc();
    expect(links).toHaveLength(2);
    expect(links[0].text).toBe('Page One');
    expect(links[1].text).toBe('Another Page');
  });

  it('goToNoteByTitle delegates to onNavigateNote', async () => {
    let handle: NotesEditorHandle | null = null;
    const onNavigateNote = vi.fn();

    render(
      <NotesEditor
        value="Hello"
        onChange={vi.fn()}
        onNavigateNote={onNavigateNote}
        handleRef={(h) => {
          handle = h;
        }}
      />
    );

    await handle!.goToNoteByTitle('Target Note');
    expect(onNavigateNote).toHaveBeenCalledWith('Target Note');
  });

  it('renders cm-wikilink for known titles and cm-wikilink-broken for unknown titles', () => {
    const onLinkClick = vi.fn();
    const doc = 'See [[Known Page]] and [[Missing Page]].';

    const { container } = render(
      <NotesEditor
        value={doc}
        onChange={vi.fn()}
        knownTitles={['Known Page']}
        onLinkClick={onLinkClick}
      />
    );

    const knownEl = container.querySelector('.cm-wikilink');
    const brokenEl = container.querySelector('.cm-wikilink-broken');

    expect(knownEl).not.toBeNull();
    expect(knownEl?.textContent).toContain('Known Page');

    expect(brokenEl).not.toBeNull();
    expect(brokenEl?.textContent).toContain('Missing Page');

    // Clicking wikilink fires onLinkClick
    fireEvent.click(knownEl!);
    expect(onLinkClick).toHaveBeenCalledWith('Known Page');

    fireEvent.click(brokenEl!);
    expect(onLinkClick).toHaveBeenCalledWith('Missing Page');
  });

  it('lineBlockAt returns paragraph boundaries', () => {
    let handle: NotesEditorHandle | null = null;
    const doc = ['Para 1 line 1', 'Para 1 line 2', '', '# Heading Line', '', 'Para 2'].join(
      '\n'
    );

    render(
      <NotesEditor
        value={doc}
        onChange={vi.fn()}
        handleRef={(h) => {
          handle = h;
        }}
      />
    );

    const block1 = handle!.lineBlockAt(5);
    expect(block1.from).toBe(0);
    expect(block1.to).toBe('Para 1 line 1\nPara 1 line 2'.length);

    // Empty line block
    const blockEmpty = handle!.lineBlockAt('Para 1 line 1\nPara 1 line 2\n'.length);
    expect(blockEmpty.from).toBe(blockEmpty.to);
  });

  it('insertCanvasEmbed adds a canvas markdown embed line', () => {
    let handle: NotesEditorHandle | null = null;
    const onChange = vi.fn();

    render(
      <NotesEditor
        value=""
        onChange={onChange}
        handleRef={(h) => {
          handle = h;
        }}
      />
    );

    handle!.insertCanvasEmbed('my-canvas-id', 0);
    expect(onChange).toHaveBeenCalledWith('![canvas:my-canvas-id](./assets/my-canvas-id.excalidraw.json)');
  });
});
