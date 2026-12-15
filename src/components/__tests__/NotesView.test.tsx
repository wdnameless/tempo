import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { NotesView } from '../NotesView';
import * as notesService from '../../services/notes';
import * as vaultService from '../../services/vault';
import { I18nService } from '../../services/i18n';
import { emitDataChanged, onDataChanged } from '../../services/appEvents';
import type { NoteItem } from '../../types';

vi.mock('../../services/notes', () => ({
  listNotes: vi.fn(),
  createNote: vi.fn(),
  updateNote: vi.fn(),
  deleteNote: vi.fn(),
  migrateNotesToFiles: vi.fn(),
}));

vi.mock('../../services/vault', () => ({
  readNoteFile: vi.fn(),
}));

const RAW_BODY = '# First heading\n\n**raw** text [[Second Note]]';

describe('NotesView plain-text editor', () => {
  const t = I18nService.t();

  const first: NoteItem = {
    id: 'file:First Note.md',
    title: 'First Note',
    body: RAW_BODY,
    path: 'First Note.md',
    pinned: true,
    createdAt: '2026-09-01T00:00:00Z',
    updatedAt: '2026-09-02T00:00:00Z',
  };
  const second: NoteItem = {
    id: 'file:Second Note.md',
    title: 'Second Note',
    body: 'Body of second note',
    path: 'Second Note.md',
    pinned: false,
    createdAt: '2026-09-01T00:00:00Z',
    updatedAt: '2026-09-01T12:00:00Z',
  };
  const created: NoteItem = {
    id: 'file:Untitled.md',
    title: '',
    body: '',
    path: 'Untitled.md',
    pinned: false,
    createdAt: '2026-09-03T00:00:00Z',
    updatedAt: '2026-09-03T00:00:00Z',
  };

  let current: NoteItem[];

  const textarea = () =>
    screen.getByTestId('notes-textarea') as HTMLTextAreaElement;

  beforeEach(() => {
    vi.clearAllMocks();
    current = [first, second];
    vi.mocked(notesService.listNotes).mockImplementation(async () => [...current]);
    vi.mocked(notesService.migrateNotesToFiles).mockResolvedValue({ exported: 0 });
    vi.mocked(notesService.updateNote).mockResolvedValue(first);
    vi.mocked(notesService.createNote).mockResolvedValue(created);
    vi.mocked(notesService.deleteNote).mockResolvedValue(undefined);
    vi.mocked(vaultService.readNoteFile).mockImplementation(async (path: string) => {
      const found = current.find((n) => n.path === path);
      return found ? found.body : '';
    });
  });

  it('shows the document as raw plain text in a textarea, with no markdown/tree UI', async () => {
    render(<NotesView />);
    await waitFor(() => expect(textarea().value).toBe(RAW_BODY));
    expect(screen.getByTestId('notes-title-input')).toBeDefined();
    expect(screen.queryByTestId('notes-tab-tree')).toBeNull();
    expect(screen.queryByTestId('notes-outline-toggle-btn')).toBeNull();
    expect(screen.queryByText(t.vaultTitle)).toBeNull();
    expect(screen.getByTestId('notes-save-status').textContent).toBe(t.notesSaved);
  });

  it('switching notes flushes the unsaved draft first', async () => {
    render(<NotesView />);
    await waitFor(() => expect(textarea().value).toBe(RAW_BODY));

    fireEvent.change(textarea(), { target: { value: 'Draft in progress' } });
    // Switch before the 500ms debounce fires.
    fireEvent.click(screen.getByText('Second Note'));

    await waitFor(() => expect(textarea().value).toBe('Body of second note'));
    expect(notesService.updateNote).toHaveBeenCalledWith('file:First Note.md', {
      title: 'First Note',
      body: 'Draft in progress',
      plainText: true,
    });
  });

  it('aborts the switch and keeps the draft when the flush fails', async () => {
    vi.mocked(notesService.updateNote).mockRejectedValueOnce(new Error('disk full'));
    render(<NotesView />);
    await waitFor(() => expect(textarea().value).toBe(RAW_BODY));

    fireEvent.change(textarea(), { target: { value: 'Unsaved work' } });
    fireEvent.click(screen.getByText('Second Note'));

    await waitFor(() =>
      expect(screen.getByTestId('notes-save-error-banner')).toBeDefined()
    );
    expect(textarea().value).toBe('Unsaved work');

    // Retry succeeds and clears the error.
    fireEvent.click(screen.getByTestId('notes-save-retry-btn'));
    await waitFor(() =>
      expect(screen.getByTestId('notes-save-status').textContent).toBe(t.notesSaved)
    );
    expect(screen.queryByTestId('notes-save-error-banner')).toBeNull();
  });

  it('flushes the pending draft on unmount', async () => {
    const { unmount } = render(<NotesView />);
    await waitFor(() => expect(textarea().value).toBe(RAW_BODY));

    fireEvent.change(textarea(), { target: { value: 'Last-second edit' } });
    unmount();

    await waitFor(() =>
      expect(notesService.updateNote).toHaveBeenCalledWith('file:First Note.md', {
        title: 'First Note',
        body: 'Last-second edit',
        plainText: true,
      })
    );
  });

  it('renames via the title field on blur', async () => {
    render(<NotesView />);
    await waitFor(() => expect(textarea().value).toBe(RAW_BODY));

    const titleInput = screen.getByTestId('notes-title-input') as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: 'Renamed Note' } });
    fireEvent.blur(titleInput);

    await waitFor(() =>
      expect(notesService.updateNote).toHaveBeenCalledWith('file:First Note.md', {
        title: 'Renamed Note',
        body: RAW_BODY,
        plainText: true,
      })
    );
  });

  it('deletes only after confirmation, cancel keeps the note', async () => {
    render(<NotesView />);
    await waitFor(() => expect(textarea().value).toBe(RAW_BODY));

    fireEvent.click(screen.getByLabelText(t.notesDelete));
    expect(notesService.deleteNote).not.toHaveBeenCalled();
    expect(screen.getByTestId('notes-delete-confirm')).toBeDefined();

    fireEvent.click(screen.getByTestId('notes-delete-cancel-btn'));
    expect(screen.queryByTestId('notes-delete-confirm')).toBeNull();
    expect(notesService.deleteNote).not.toHaveBeenCalled();

    current = [second];
    fireEvent.click(screen.getByLabelText(t.notesDelete));
    fireEvent.click(screen.getByTestId('notes-delete-confirm-btn'));

    await waitFor(() =>
      expect(notesService.deleteNote).toHaveBeenCalledWith('file:First Note.md')
    );
    await waitFor(() => expect(textarea().value).toBe('Body of second note'));
  });

  it('creates a new empty document and opens it', async () => {
    current = [first, second, created];
    render(<NotesView />);
    await waitFor(() => expect(textarea().value).toBe(RAW_BODY));

    fireEvent.click(screen.getAllByRole('button', { name: t.notesNew })[0]);

    await waitFor(() =>
      expect(notesService.createNote).toHaveBeenCalledWith({ title: '', body: '' })
    );
    await waitFor(() => expect(textarea().value).toBe(''));
    expect((screen.getByTestId('notes-title-input') as HTMLInputElement).value).toBe('');
  });

  it('tempo:reveal flushes the draft and opens the target note', async () => {
    render(<NotesView />);
    await waitFor(() => expect(textarea().value).toBe(RAW_BODY));

    fireEvent.change(textarea(), { target: { value: 'Reveal me later' } });
    window.dispatchEvent(
      new CustomEvent('tempo:reveal', {
        detail: { kind: 'note', row_id: second.id },
      })
    );

    await waitFor(() => expect(textarea().value).toBe('Body of second note'));
    expect(notesService.updateNote).toHaveBeenCalledWith('file:First Note.md', {
      title: 'First Note',
      body: 'Reveal me later',
      plainText: true,
    });
  });

  it('serializes a delayed save with newer typing: latest draft wins, screen never reverts', async () => {
    const savedBodies: string[] = [];
    const firstGate = Promise.withResolvers<void>();
    let calls = 0;
    vi.mocked(notesService.updateNote).mockImplementation(async (_id, patch) => {
      calls += 1;
      if (calls === 1) await firstGate.promise;
      savedBodies.push(patch.body ?? '');
      return first;
    });

    render(<NotesView />);
    await waitFor(() => expect(textarea().value).toBe(RAW_BODY));

    fireEvent.change(textarea(), { target: { value: 'version A' } });
    fireEvent.blur(textarea());
    await waitFor(() => expect(notesService.updateNote).toHaveBeenCalledTimes(1));

    // Type more while save A is still in flight, then blur again.
    fireEvent.change(textarea(), { target: { value: 'version AB' } });
    fireEvent.blur(textarea());
    // Second save must be queued behind the first, not concurrent.
    expect(notesService.updateNote).toHaveBeenCalledTimes(1);

    firstGate.resolve();
    await waitFor(() => expect(savedBodies).toEqual(['version A', 'version AB']));
    expect(textarea().value).toBe('version AB');
    await waitFor(() =>
      expect(screen.getByTestId('notes-save-status').textContent).toBe(t.notesSaved)
    );
  });

  it('dedupes back-to-back flushes without edits into a single save', async () => {
    render(<NotesView />);
    await waitFor(() => expect(textarea().value).toBe(RAW_BODY));

    fireEvent.change(textarea(), { target: { value: 'once only' } });
    fireEvent.blur(textarea());
    fireEvent.blur(textarea());
    fireEvent.blur(textarea());

    await waitFor(() =>
      expect(screen.getByTestId('notes-save-status').textContent).toBe(t.notesSaved)
    );
    expect(notesService.updateNote).toHaveBeenCalledTimes(1);
  });

  it('keeps typing done during an async note load, then opens the target', async () => {
    const readGate = Promise.withResolvers<string>();
    vi.mocked(vaultService.readNoteFile).mockImplementation(async (path: string) => {
      if (path === 'Second Note.md') return readGate.promise;
      return RAW_BODY;
    });

    render(<NotesView />);
    await waitFor(() => expect(textarea().value).toBe(RAW_BODY));

    fireEvent.change(textarea(), { target: { value: 'draft before switch' } });
    fireEvent.click(screen.getByText('Second Note'));
    // Pre-switch flush landed; target read is still pending.
    await waitFor(() =>
      expect(notesService.updateNote).toHaveBeenCalledWith('file:First Note.md', {
        title: 'First Note',
        body: 'draft before switch',
        plainText: true,
      })
    );

    // Typing into the still-visible old document during the read.
    fireEvent.change(textarea(), { target: { value: 'typed during load' } });
    readGate.resolve('Body of second note');

    await waitFor(() => expect(textarea().value).toBe('Body of second note'));
    expect(notesService.updateNote).toHaveBeenCalledWith('file:First Note.md', {
      title: 'First Note',
      body: 'typed during load',
      plainText: true,
    });
  });

  it('emits dataChanged(notes) after a successful save', async () => {
    const heard: string[] = [];
    const unsub = onDataChanged((table, ids) => {
      if (table === 'notes') heard.push(...(ids ?? []));
    });
    try {
      render(<NotesView />);
      await waitFor(() => expect(textarea().value).toBe(RAW_BODY));

      fireEvent.change(textarea(), { target: { value: 'emit me' } });
      fireEvent.blur(textarea());

      await waitFor(() => expect(heard).toContain('file:First Note.md'));
      // Own echo must not revert the editor to the (mock-)listed old body.
      expect(textarea().value).toBe('emit me');
    } finally {
      unsub();
    }
  });

  it('external change vs unsaved draft shows conflict; keep-mine saves, reload adopts disk', async () => {
    render(<NotesView />);
    await waitFor(() => expect(textarea().value).toBe(RAW_BODY));

    fireEvent.change(textarea(), { target: { value: 'my draft' } });
    current = [{ ...first, body: 'external version' }, second];
    emitDataChanged('notes', [first.id]);

    await waitFor(() =>
      expect(screen.getByTestId('vault-conflict-banner')).toBeDefined()
    );
    expect(textarea().value).toBe('my draft');

    fireEvent.click(screen.getByTestId('vault-keep-mine-btn'));
    await waitFor(() =>
      expect(screen.queryByTestId('vault-conflict-banner')).toBeNull()
    );
    expect(notesService.updateNote).toHaveBeenCalledWith('file:First Note.md', {
      title: 'First Note',
      body: 'my draft',
      plainText: true,
    });

    // Again: this time reload from disk discards the draft explicitly.
    fireEvent.change(textarea(), { target: { value: 'second draft' } });
    current = [{ ...first, body: 'external v2' }, second];
    emitDataChanged('notes', [first.id]);
    await waitFor(() =>
      expect(screen.getByTestId('vault-conflict-banner')).toBeDefined()
    );

    fireEvent.click(screen.getByTestId('vault-reload-btn'));
    await waitFor(() => expect(textarea().value).toBe('external v2'));
    expect(screen.queryByTestId('vault-conflict-banner')).toBeNull();
  });

  it('clean external edit reloads the document instead of being overwritten on next save', async () => {
    render(<NotesView />);
    await waitFor(() => expect(textarea().value).toBe(RAW_BODY));

    // No local edits: the external version must be adopted from disk.
    current = [{ ...first, body: 'external clean version' }, second];
    emitDataChanged('notes', [first.id]);

    await waitFor(() => expect(textarea().value).toBe('external clean version'));
    expect(screen.queryByTestId('vault-conflict-banner')).toBeNull();
    // The reload itself must not write back the stale content.
    expect(notesService.updateNote).not.toHaveBeenCalled();
  });

  it('external delete never silently drops an unsaved draft; save-as-new keeps it', async () => {
    vi.mocked(notesService.createNote).mockImplementation(async (input) => {
      const rescued: NoteItem = {
        ...created,
        id: 'file:rescued.md',
        path: 'rescued.md',
        title: input?.title ?? '',
        body: input?.body ?? '',
      };
      current = [...current, rescued];
      return rescued;
    });
    render(<NotesView />);
    await waitFor(() => expect(textarea().value).toBe(RAW_BODY));

    fireEvent.change(textarea(), { target: { value: 'rescue me' } });
    current = [second];
    emitDataChanged('notes', [first.id]);

    await waitFor(() =>
      expect(screen.getByTestId('notes-external-deleted-banner')).toBeDefined()
    );
    expect(textarea().value).toBe('rescue me');

    fireEvent.click(screen.getByTestId('notes-save-as-new-btn'));
    await waitFor(() =>
      expect(notesService.createNote).toHaveBeenCalledWith({
        title: 'First Note',
        body: 'rescue me',
      })
    );
    expect(textarea().value).toBe('rescue me');
    expect(screen.queryByTestId('notes-external-deleted-banner')).toBeNull();
  });

  it('external delete with a clean draft just moves to the next note', async () => {
    render(<NotesView />);
    await waitFor(() => expect(textarea().value).toBe(RAW_BODY));

    current = [second];
    emitDataChanged('notes', [first.id]);

    await waitFor(() => expect(textarea().value).toBe('Body of second note'));
    expect(screen.queryByTestId('notes-external-deleted-banner')).toBeNull();
  });

  it('shows the empty state with a create button when there are no notes', async () => {
    current = [];
    render(<NotesView />);

    await waitFor(() => expect(screen.getAllByText(t.notesEmpty).length).toBeGreaterThan(0));
    expect(screen.queryByTestId('notes-textarea')).toBeNull();
  });

  it('fresh install: exactly one prompt, one New action, sidebar hidden', async () => {
    current = [];
    render(<NotesView />);

    await waitFor(() =>
      expect(screen.getAllByText(t.notesEmpty)).toHaveLength(1)
    );
    expect(screen.getAllByRole('button', { name: t.notesNew })).toHaveLength(1);
    const sidebar = screen.getByTestId('notes-sidebar');
    expect(sidebar.className).toContain('hidden');
    expect(sidebar.className).not.toContain('md:flex');
    expect(screen.queryByTestId('notes-textarea')).toBeNull();
  });

  it('fresh install: create error is visible with no editor mounted, retry creates', async () => {
    current = [];
    vi.mocked(notesService.createNote).mockRejectedValueOnce(new Error('cannot create file'));
    vi.mocked(notesService.createNote).mockImplementationOnce(async () => {
      current = [...current, created];
      return created;
    });
    render(<NotesView />);

    await waitFor(() => expect(screen.getAllByText(t.notesEmpty)).toHaveLength(1));
    fireEvent.click(screen.getAllByRole('button', { name: t.notesNew })[0]);

    const banner = await screen.findByTestId('notes-save-error-banner');
    expect(banner.textContent).toContain('cannot create file');
    expect(screen.queryByTestId('notes-textarea')).toBeNull();

    // Retry with no draft open re-attempts the create.
    fireEvent.click(screen.getByTestId('notes-save-retry-btn'));
    await waitFor(() =>
      expect(screen.queryByTestId('notes-save-error-banner')).toBeNull()
    );
    await waitFor(() => expect(textarea().value).toBe(''));
    expect(notesService.createNote).toHaveBeenCalledTimes(2);
  });

  it('mobile: open-list button overlays the list, picking a note closes it and switches', async () => {
    render(<NotesView />);
    await waitFor(() => expect(textarea().value).toBe(RAW_BODY));

    const sidebar = () => screen.getByTestId('notes-sidebar');
    expect(sidebar().className).not.toContain('absolute');

    fireEvent.click(screen.getByTestId('notes-open-list-btn'));
    expect(sidebar().className).toContain('absolute');
    expect(sidebar().className).toContain('inset-0');

    fireEvent.click(screen.getByText('Second Note'));
    await waitFor(() => expect(textarea().value).toBe('Body of second note'));
    expect(sidebar().className).not.toContain('absolute inset-0');
  });

  it('desktop: collapse toggle hides the list and expands back, editor stays mounted', async () => {
    render(<NotesView />);
    await waitFor(() => expect(textarea().value).toBe(RAW_BODY));

    const sidebar = () => screen.getByTestId('notes-sidebar');
    expect(sidebar().className).toContain('md:flex');

    const toggle = screen.getByTestId('notes-toggle-list-btn');
    expect(toggle.getAttribute('aria-label')).toBe(t.notesCollapseList);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(toggle);
    expect(sidebar().className).toContain('hidden');
    expect(sidebar().className).not.toContain('md:flex');
    expect(textarea().value).toBe(RAW_BODY);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(toggle);
    expect(sidebar().className).toContain('md:flex');
    // Expanded again: the button's next action is collapse.
    expect(toggle.getAttribute('aria-label')).toBe(t.notesCollapseList);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('renders Sublime-style line numbers and toggleable syntax highlighting overlay', async () => {
    render(<NotesView />);
    await waitFor(() => expect(textarea().value).toBe(RAW_BODY));

    const gutter = screen.getByTestId('notes-line-numbers');
    expect(gutter.textContent).toContain('1');
    expect(screen.getByTestId('notes-syntax-overlay')).toBeDefined();

    const syntaxToggle = screen.getByTestId('notes-syntax-toggle');
    fireEvent.click(syntaxToggle);
    expect(screen.queryByTestId('notes-syntax-overlay')).toBeNull();

    fireEvent.click(syntaxToggle);
    expect(screen.getByTestId('notes-syntax-overlay')).toBeDefined();
  });
});
