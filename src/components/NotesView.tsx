import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Plus, Trash2, Pin, FileText, ChevronLeft, ChevronRight, Loader2, AlertTriangle } from 'lucide-react';
import { listNotes, createNote, updateNote, deleteNote, migrateNotesToFiles } from '../services/notes';
import { readNoteFile } from '../services/vault';
import { I18nService } from '../services/i18n';
import { onDataChanged, emitDataChanged } from '../services/appEvents';
import { Card, ScreenHeader, EmptyState, IconButton, Divider } from './ui';
import type { NoteItem } from '../types';

type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error';
interface Draft {
  id: string | null;
  title: string;
  body: string;
}

interface ExternalConflict {
  item: NoteItem | null;
  deleted: boolean;
}

const SAVE_DEBOUNCE_MS = 500;

const CODE_KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'import', 'export', 'from', 'default',
  'async', 'await', 'if', 'else', 'for', 'while', 'switch', 'case', 'break', 'try', 'catch',
  'class', 'interface', 'type', 'enum', 'struct', 'pub', 'fn', 'impl', 'match', 'use', 'mod',
  'def', 'elif', 'lambda', 'with', 'as', 'pass', 'yield', 'true', 'false', 'null', 'None', 'True', 'False',
]);

function renderHighlightedLine(line: string, inCodeFence: boolean): React.ReactNode {
  if (!line) return '\u00A0';
  if (!inCodeFence) {
    if (/^#{1,6}\s/.test(line)) {
      return <span className="font-semibold text-[var(--accent)]">{line}</span>;
    }
    if (/^\s*>\s/.test(line)) {
      return <span className="italic text-[var(--text-muted)]">{line}</span>;
    }
    if (/^\s*[-*+]\s+\[[ xX]\]\s/.test(line)) {
      return <span className="text-emerald-500">{line}</span>;
    }
  }
  if (/^\s*(\/\/|#\s|\/\*|\*\/|--\s)/.test(line)) {
    return <span className="text-[var(--text-muted)] italic">{line}</span>;
  }

  // Lightweight tokenizer for strings, inline code, numbers, and keywords (XSS-safe React nodes)
  const tokenRe = /(`[^`]+`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let k = 0;
  while ((match = tokenRe.exec(line)) !== null) {
    if (match.index > lastIndex) {
      parts.push(line.slice(lastIndex, match.index));
    }
    const tok = match[0];
    if (tok.startsWith('`')) {
      parts.push(
        <span key={k++} className="rounded px-0.5 bg-[var(--elevated)] text-amber-400">
          {tok}
        </span>,
      );
    } else if (tok.startsWith('"') || tok.startsWith("'")) {
      parts.push(
        <span key={k++} className="text-emerald-400">
          {tok}
        </span>,
      );
    } else if (/^\d/.test(tok)) {
      parts.push(
        <span key={k++} className="text-sky-400">
          {tok}
        </span>,
      );
    } else if (CODE_KEYWORDS.has(tok)) {
      parts.push(
        <span key={k++} className="text-violet-400 font-medium">
          {tok}
        </span>,
      );
    } else {
      parts.push(tok);
    }
    lastIndex = match.index + tok.length;
  }
  if (lastIndex < line.length) {
    parts.push(line.slice(lastIndex));
  }
  return parts;
}

function highlightDocumentLines(lines: string[]): React.ReactNode[] {
  const result: React.ReactNode[] = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith('```')) {
      inFence = !inFence;
      result.push(<span className="text-amber-400 font-semibold">{line}</span>);
    } else {
      result.push(renderHighlightedLine(line, inFence));
    }
  }
  return result;
}

export function NotesView(): React.ReactElement {
  const t = I18nService.t();

  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [mobileShowList, setMobileShowList] = useState(false);
  const [desktopListCollapsed, setDesktopListCollapsed] = useState(false);

  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [loadedNoteId, setLoadedNoteId] = useState<string | null>(null);
  const [status, setStatus] = useState<SaveStatus>('saved');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [externalConflict, setExternalConflict] = useState<ExternalConflict | null>(null);
  const [syntaxEnabled, setSyntaxEnabled] = useState(true);
  const [cursorPos, setCursorPos] = useState<{ line: number; col: number }>({ line: 1, col: 1 });
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLPreElement>(null);

  const lines = useMemo(() => body.split('\n'), [body]);

  const highlightedLines = useMemo(() => highlightDocumentLines(lines), [lines]);

  const syncEditorScroll = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    if (gutterRef.current) gutterRef.current.scrollTop = ta.scrollTop;
    if (overlayRef.current) {
      overlayRef.current.scrollTop = ta.scrollTop;
      overlayRef.current.scrollLeft = ta.scrollLeft;
    }
  }, []);

  const updateCursorMeta = useCallback((el: HTMLTextAreaElement) => {
    const pos = el.selectionStart ?? 0;
    const before = el.value.slice(0, pos);
    const split = before.split('\n');
    setCursorPos({ line: split.length, col: split[split.length - 1].length + 1 });
  }, []);

  const draftRef = useRef<Draft>({ id: null, title: '', body: '' });
  const savedRef = useRef({ title: '', body: '' });
  const saveTimerRef = useRef<number | null>(null);
  const loadSeqRef = useRef(0);
  // Single chain serializing saves and note switches: overlapping flushes
  // (debounce / blur / switch / unmount) run one at a time, each snapping the
  // draft at execution time, so a stale in-flight save cannot overwrite newer
  // typing and a queued flush of already-saved content is a no-op.
  const opChainRef = useRef<Promise<boolean>>(Promise.resolve(true));
  // Last snapshot we emitted ourselves; consumed by our dataChanged echo.
  const ownSaveRef = useRef<Draft | null>(null);

  const currentNote = useMemo(
    () => notes.find((n) => n.id === selectedNoteId) ?? null,
    [notes, selectedNoteId]
  );

  const clearSaveTimer = useCallback(() => {
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  const enqueue = useCallback((task: () => Promise<boolean>): Promise<boolean> => {
    const run = opChainRef.current.then(task, task);
    opChainRef.current = run.then(
      () => true,
      () => false
    );
    return run;
  }, []);

  // Persist the current draft. Must only be called from inside the op chain
  // (via flush/openNote) — that is what serializes overlapping saves.
  // Snapshots at execution time; a no-change snapshot is a deduped no-op.
  // Returns false on failure so callers can abort instead of losing the draft.
  const saveDraftNow = useCallback(async (): Promise<boolean> => {
    clearSaveTimer();
    const snap: Draft = { ...draftRef.current };
    if (!snap.id) return true;
    if (snap.title === savedRef.current.title && snap.body === savedRef.current.body) {
      setStatus((s) => (s === 'error' ? s : 'saved'));
      return true;
    }
    setStatus('saving');
    try {
      await updateNote(snap.id, { title: snap.title, body: snap.body, plainText: true });
    } catch (err) {
      console.error(`Failed to save note ${snap.id}:`, err);
      setSaveError(err instanceof Error ? err.message : String(err));
      setStatus('error');
      return false;
    }
    savedRef.current = { title: snap.title, body: snap.body };
    ownSaveRef.current = { ...snap };
    setSaveError(null);
    setNotes((prev) =>
      prev.map((n) =>
        n.id === snap.id
          ? { ...n, title: snap.title, body: snap.body, updatedAt: new Date().toISOString() }
          : n
      )
    );
    // Ambient freshness (search/other views). Our own handler consumes this
    // echo via ownSaveRef instead of reloading the note under the user.
    emitDataChanged('notes', [snap.id]);
    if (draftRef.current.id === snap.id) {
      const stillCurrent =
        draftRef.current.title === snap.title && draftRef.current.body === snap.body;
      setStatus(stillCurrent ? 'saved' : 'dirty');
    }
    return true;
  }, [clearSaveTimer, setNotes, setSaveError, setStatus]);

  // Serialized, deduped flush for debounce/blur/Ctrl+S/unmount callers.
  const flush = useCallback((): Promise<boolean> => enqueue(saveDraftNow), [
    enqueue,
    saveDraftNow,
  ]);

  const scheduleSave = useCallback(() => {
    setStatus('dirty');
    clearSaveTimer();
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void flush();
    }, SAVE_DEBOUNCE_MS);
  }, [clearSaveTimer, flush, setStatus]);

  const applyLoaded = useCallback(
    (item: NoteItem, content: string) => {
      const noteTitle = item.title || '';
      draftRef.current = { id: item.id, title: noteTitle, body: content };
      savedRef.current = { title: noteTitle, body: content };
      setSelectedNoteId(item.id);
      setTitle(noteTitle);
      setBody(content);
      setLoadedNoteId(item.id);
      setSaveError(null);
      setStatus('saved');
      setConfirmDelete(false);
      setExternalConflict(null);
    },
    [
      setBody,
      setConfirmDelete,
      setExternalConflict,
      setLoadedNoteId,
      setSaveError,
      setSelectedNoteId,
      setStatus,
      setTitle,
    ]
  );

  const readItemContent = useCallback(async (item: NoteItem): Promise<string> => {
    const path = item.path || (item.id.startsWith('file:') ? item.id.slice(5) : null);
    if (!path) return item.body || '';
    try {
      return await readNoteFile(path);
    } catch {
      return item.body || '';
    }
  }, []);

  // Direct load for initial mount / already-clean external reloads.
  const loadNote = useCallback(
    async (item: NoteItem) => {
      const seq = ++loadSeqRef.current;
      clearSaveTimer();
      let content: string;
      try {
        content = await readItemContent(item);
      } catch {
        content = item.body || '';
      }
      if (seq !== loadSeqRef.current) return;
      applyLoaded(item, content);
    },
    [applyLoaded, clearSaveTimer, readItemContent]
  );

  // Serialized switch: save (at execution time), read the target, then save
  // again so typing done *during* the read still lands on the old note
  // instead of being overwritten when the new note is applied.
  const openNote = useCallback(
    (item: NoteItem, forceReload = false): Promise<boolean> =>
      enqueue(async () => {
        if (!forceReload && item.id === draftRef.current.id) {
          setMobileShowList(false);
          return true;
        }
        if (!(await saveDraftNow())) return false;
        const seq = ++loadSeqRef.current;
        const content = await readItemContent(item);
        if (seq !== loadSeqRef.current) return false;
        if (!(await saveDraftNow())) return false;
        if (seq !== loadSeqRef.current) return false;
        applyLoaded(item, content);
        setMobileShowList(false);
        return true;
      }),
    [applyLoaded, enqueue, readItemContent, saveDraftNow, setMobileShowList]
  );

  const selectNote = useCallback(
    async (item: NoteItem) => {
      if (item.id === draftRef.current.id) {
        setMobileShowList(false);
        return;
      }
      await openNote(item);
    },
    [openNote, setMobileShowList]
  );

  const loadById = useCallback(
    async (id: string) => {
      const items = await listNotes();
      setNotes(items);
      const found = items.find((n) => n.id === id);
      if (!found) return;
      await selectNote(found);
    },
    [selectNote, setNotes]
  );

  // Initial load + live sync. External changes refresh the list; the open
  // draft is only replaced when it is clean (never clobber unsaved typing).
  useEffect(() => {
    let active = true;
    const loadInitial = async () => {
      try {
        // Bound migration with a 5s safety ceiling so a large/slow vault never wedges Notes loading.
        let timerId: number | undefined;
        await Promise.race([
          migrateNotesToFiles().catch((err) => {
            console.error('Migration failed:', err);
          }),
          new Promise<void>((resolve) => {
            timerId = window.setTimeout(resolve, 5000);
          }),
        ]);
        if (timerId !== undefined) window.clearTimeout(timerId);
      } catch (err) {
        console.error('Migration failed:', err);
      }
      if (!active) return;
      try {
        const items = await listNotes();
        if (!active) return;
        setNotes(items);
        if (items[0]) {
          await loadNote(items[0]);
        } else {
          draftRef.current = { id: null, title: '', body: '' };
          savedRef.current = { title: '', body: '' };
          setSelectedNoteId(null);
          setLoadedNoteId(null);
        }
      } catch (err) {
        console.error('Failed to load notes:', err);
        if (active) {
          setSaveError(err instanceof Error ? err.message : String(err));
          setStatus('error');
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void loadInitial();

    const handleVaultChanged = () => {
      if (!active) return;
      setLoading(true);
      void loadInitial();
    };
    window.addEventListener('tempo:vault-changed', handleVaultChanged);

    const unsub = onDataChanged((table, ids) => {
      if (table !== 'notes') return;
      void (async () => {
        const items = await listNotes();
        if (!active) return;
        setNotes(items);
        // Our own save echo: list is refreshed above, editor stays untouched.
        const own = ownSaveRef.current;
        if (own?.id && ids?.includes(own.id)) {
          ownSaveRef.current = null;
          return;
        }
        const curId = draftRef.current.id;
        const cur = curId ? items.find((n) => n.id === curId) : undefined;
        if (!curId) {
          if (items[0]) await loadNote(items[0]);
          return;
        }
        const draftIsClean =
          draftRef.current.title === savedRef.current.title &&
          draftRef.current.body === savedRef.current.body;
        if (!cur) {
          // Externally deleted: never silently drop an unsaved draft.
          // Keep a ghost row built from the draft so currentNote (and thus
          // the editor + banner) stays mounted while the user decides.
          if (!draftIsClean) {
            setExternalConflict({ item: null, deleted: true });
            setNotes((prev) =>
              prev.some((n) => n.id === curId)
                ? prev
                : [
                    {
                      id: curId,
                      title: draftRef.current.title,
                      body: draftRef.current.body,
                      pinned: false,
                      createdAt: new Date().toISOString(),
                      updatedAt: new Date().toISOString(),
                    },
                    ...prev,
                  ]
            );
            return;
          }
          setExternalConflict(null);
          if (items[0]) await loadNote(items[0]);
          else {
            draftRef.current = { id: null, title: '', body: '' };
            savedRef.current = { title: '', body: '' };
            setSelectedNoteId(null);
            setLoadedNoteId(null);
            setTitle('');
            setBody('');
          }
          return;
        }
        const differsFromSaved =
          cur.title !== savedRef.current.title || cur.body !== savedRef.current.body;
        if (!draftIsClean) {
          // External change vs unsaved draft: surface conflict, keep typing.
          if (differsFromSaved) setExternalConflict({ item: cur, deleted: false });
          return;
        }
        if (ids && ids.length > 0 && !ids.includes(cur.id)) return;
        // Clean draft: force reload — same-id openNote() without it is a no-op
        // that leaves stale content to be overwritten by the next save.
        if (differsFromSaved) await openNote(cur, true);
      })();
    });
    return () => {
      active = false;
      window.removeEventListener('tempo:vault-changed', handleVaultChanged);
      unsub();
    };
  }, [loadNote, openNote]);

  // Flush pending draft on unmount (view switch away from Notes), queued
  // behind any in-flight save so the latest typing wins and dedupes.
  useEffect(() => {
    return () => {
      clearSaveTimer();
      void enqueue(saveDraftNow);
    };
  }, [clearSaveTimer, enqueue, saveDraftNow]);

  // Search palette / dashboard reveal a specific note.
  useEffect(() => {
    const fromDetail = (detail: unknown): string | null => {
      if (typeof detail === 'string') return null;
      if (detail && typeof detail === 'object') {
        const d = detail as { id?: string; row_id?: string; noteId?: string; kind?: string };
        if (d.kind && d.kind !== 'note') return null;
        return d.id || d.row_id || d.noteId || null;
      }
      return null;
    };
    const handleOpen = (e: Event) => {
      const id = fromDetail((e as CustomEvent).detail);
      if (id) {
        setMobileShowList(false);
        void loadById(id);
      }
    };
    window.addEventListener('tempo:reveal', handleOpen);
    window.addEventListener('tempo:navigate', handleOpen);
    return () => {
      window.removeEventListener('tempo:reveal', handleOpen);
      window.removeEventListener('tempo:navigate', handleOpen);
    };
  }, [loadById]);

  const handleBodyChange = (value: string) => {
    setBody(value);
    draftRef.current = { ...draftRef.current, body: value };
    scheduleSave();
  };

  const handleTitleChange = (value: string) => {
    setTitle(value);
    draftRef.current = { ...draftRef.current, title: value };
    scheduleSave();
  };

  const handleCreateNote = async () => {
    if (creating) return;
    setCreating(true);
    try {
      const hasDirtyDraft =
        draftRef.current.id !== null &&
        (draftRef.current.title !== savedRef.current.title ||
          draftRef.current.body !== savedRef.current.body);
      if (hasDirtyDraft && !(await flush())) return;
      setSaveError(null);
      // Raw empty document: no synthesized heading/body content.
      const created = await createNote({ title: '', body: '' });
      const items = await listNotes();
      setNotes(items);
      emitDataChanged('notes');
      // openNote re-saves any typing done during create/list on the old note.
      await openNote(items.find((n) => n.id === created.id) ?? created);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
      setStatus('error');
    } finally {
      setCreating(false);
    }
  };

  const handleDeleteConfirmed = async () => {
    await enqueue(async () => {
      const id = draftRef.current.id;
      if (!id) return true;
      clearSaveTimer();
      try {
        await deleteNote(id);
      } catch (err) {
        setSaveError(err instanceof Error ? err.message : String(err));
        setStatus('error');
        return false;
      }
      draftRef.current = { id: null, title: '', body: '' };
      savedRef.current = { title: '', body: '' };
      setSelectedNoteId(null);
      setLoadedNoteId(null);
      setTitle('');
      setBody('');
      setConfirmDelete(false);
      setExternalConflict(null);
      setSaveError(null);
      setStatus('saved');
      const items = await listNotes();
      setNotes(items);
      emitDataChanged('notes');
      if (items[0]) await loadNote(items[0]);
      return true;
    });
  };

  // Banner retry: flush the draft when a note is open; on a fresh install
  // (create failed, no editor mounted) retry the create itself.
  const handleSaveErrorRetry = () => {
    if (draftRef.current.id) {
      void flush();
    } else {
      void handleCreateNote();
    }
  };

  // External conflict resolution. Keep-mine flushes the draft; reload marks
  // the draft as saved (discarded by explicit user choice) and reopens disk.
  const handleKeepMine = async () => {
    if (await flush()) setExternalConflict(null);
  };

  const handleReloadFromDisk = async () => {
    const item = externalConflict?.item;
    if (!item) return;
    savedRef.current = { title: draftRef.current.title, body: draftRef.current.body };
    setExternalConflict(null);
    await openNote(item, true);
  };

  // Externally-deleted note: offer to keep the draft as a brand-new document.
  const handleSaveAsNew = async () => {
    const draft: Draft = { ...draftRef.current };
    if (!draft.id) return;
    try {
      const created = await createNote({ title: draft.title, body: draft.body });
      const items = await listNotes();
      setNotes(items);
      emitDataChanged('notes');
      applyLoaded(created, created.body || '');
      setMobileShowList(false);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
      setStatus('error');
    }
  };

  const handleDiscardDeleted = async () => {
    savedRef.current = { title: draftRef.current.title, body: draftRef.current.body };
    setExternalConflict(null);
    const items = await listNotes();
    setNotes(items);
    if (items[0]) {
      await openNote(items[0]);
    } else {
      draftRef.current = { id: null, title: '', body: '' };
      savedRef.current = { title: '', body: '' };
      setSelectedNoteId(null);
      setLoadedNoteId(null);
      setTitle('');
      setBody('');
    }
  };

  const getNoteLabel = (n: NoteItem) => {
    if (n.title && n.title.trim()) return n.title;
    const firstLine = (n.body || '').split('\n')[0].trim();
    return firstLine || t.notesEmpty;
  };

  const statusText =
    status === 'saving'
      ? t.notesSaving
      : status === 'error'
        ? t.notesUnsaved
        : status === 'dirty'
          ? t.notesUnsaved
          : t.notesSaved;

  const newNoteButton = (
    <button
      type="button"
      data-testid="notes-new-btn"
      disabled={creating}
      onClick={() => void handleCreateNote()}
      className="relative z-10 flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] font-medium text-xs shadow-xs transition-opacity hover:opacity-90 disabled:opacity-60 bg-[var(--accent)] text-[var(--bg)] cursor-pointer"
    >
      {creating ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
      <span>{t.notesNew}</span>
    </button>
  );

  return (
    <div className="flex flex-col h-full w-full select-none space-y-4 text-[var(--text)]">
      <ScreenHeader
        title={
          <div className="flex items-center gap-2">
            <FileText size={18} style={{ color: 'var(--accent)' }} />
            <span className="text-base font-semibold tracking-tight" style={{ color: 'var(--text)' }}>
              {t.titleNotes}
            </span>
            <span
              className="text-xs px-2 py-0.5 rounded-full font-mono font-medium"
              style={{
                backgroundColor: 'var(--elevated)',
                color: 'var(--text-muted)',
                border: '1px solid var(--border)',
              }}
            >
              {notes.length}
            </span>
          </div>
        }
        action={newNoteButton}
        className="pb-0"
      />

      <Card variant="surface" padding="none" className="flex flex-1 overflow-hidden min-h-0 relative border border-[var(--border)]">
        {/* Document list */}
        <div
          data-testid="notes-sidebar"
          className={`flex-col border-r border-[var(--border)] bg-[var(--surface)] ${
            notes.length === 0 && !loading
              ? 'hidden'
              : mobileShowList
                ? 'absolute inset-0 z-20 flex w-full md:relative md:w-64 lg:w-72'
                : desktopListCollapsed
                  ? 'hidden'
                  : 'hidden md:flex md:w-64 lg:w-72'
          }`}
        >
          <div className="flex-1 overflow-y-auto divide-y divide-[var(--border)]/40">
            {loading ? (
              <div className="p-4 text-center text-xs text-[var(--text-muted)]">...</div>
            ) : notes.length === 0 ? null : (
              notes.map((item) => {
                const isSelected = item.id === selectedNoteId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={isSelected ? 'true' : undefined}
                    onClick={() => void selectNote(item)}
                    className={`group relative flex w-full flex-col p-3 text-left transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[var(--accent-soft)] text-[var(--text)]'
                        : 'hover:bg-[var(--elevated)] text-[var(--text-muted)]'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between">
                      <span
                        className={`truncate text-sm font-medium ${
                          isSelected ? 'text-[var(--accent)]' : 'text-[var(--text)]'
                        }`}
                      >
                        {getNoteLabel(item)}
                      </span>
                      {item.pinned && (
                        <Pin className="h-3.5 w-3.5 flex-shrink-0 text-[var(--accent)] ml-1" />
                      )}
                    </div>
                    <div className="mt-1 flex items-center justify-between text-xs text-[var(--text-muted)]">
                      <span className="truncate pr-2">{(item.body || '').split('\n')[0] || ''}</span>
                      <span className="flex-shrink-0 text-[10px] text-[var(--text-faint)]">
                        {new Date(item.updatedAt).toLocaleDateString(undefined, {
                          month: 'numeric',
                          day: 'numeric',
                        })}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Plain-text document */}
        <div className="relative flex flex-1 flex-col overflow-hidden bg-[var(--surface)]">
          {saveError && (
            <div
              data-testid="notes-save-error-banner"
              className="mx-4 mt-3 flex items-center justify-between p-3 rounded-[8px] bg-[var(--accent-red,#EF4444)]/15 border border-[var(--accent-red,#EF4444)]/40 text-xs text-[var(--text)]"
            >
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="h-4 w-4 text-[var(--accent-red,#EF4444)] flex-shrink-0" />
                <div className="truncate" title={saveError}>
                  {saveError}
                </div>
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                <button
                  type="button"
                  data-testid="notes-save-retry-btn"
                  onClick={handleSaveErrorRetry}
                  className="px-2.5 py-1 rounded-[6px] bg-[var(--accent)] text-[var(--bg)] font-medium text-xs cursor-pointer hover:opacity-90"
                >
                  {t.tempo_translate_retry}
                </button>
                <button
                  type="button"
                  data-testid="notes-save-error-dismiss-btn"
                  onClick={() => setSaveError(null)}
                  className="px-2.5 py-1 rounded-[6px] bg-[var(--surface)] hover:bg-[var(--elevated)] border border-[var(--border)] font-medium text-xs cursor-pointer"
                >
                  ✕
                </button>
              </div>
            </div>
          )}
          {currentNote ? (
            <>
              <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-2 bg-[var(--surface)] select-none">
                <div className="flex items-center space-x-2 min-w-0">
                  <button
                    type="button"
                    data-testid="notes-open-list-btn"
                    aria-label={t.titleNotes}
                    onClick={() => setMobileShowList(true)}
                    className="flex items-center text-xs text-[var(--text-muted)] hover:text-[var(--text)] md:hidden cursor-pointer"
                  >
                    <ChevronLeft className="mr-1 h-4 w-4" />
                    {t.titleNotes}
                  </button>
                  <button
                    type="button"
                    data-testid="notes-toggle-list-btn"
                    aria-label={desktopListCollapsed ? t.notesExpandList : t.notesCollapseList}
                    title={desktopListCollapsed ? t.notesExpandList : t.notesCollapseList}
                    aria-expanded={!desktopListCollapsed}
                    onClick={() => setDesktopListCollapsed((prev) => !prev)}
                    className="hidden md:flex items-center text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
                  >
                    {desktopListCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
                  </button>
                  <span
                    data-testid="notes-save-status"
                    role="status"
                    className="text-xs text-[var(--text-muted)] truncate"
                  >
                    {statusText}
                  </span>
                </div>
                <div className="flex items-center space-x-1">
                  <IconButton
                    icon={<Trash2 size={16} />}
                    label={t.notesDelete}
                    onClick={() => setConfirmDelete(true)}
                  />
                </div>
              </div>

              {confirmDelete && (
                <div
                  data-testid="notes-delete-confirm"
                  className="mx-4 mt-3 flex items-center justify-between gap-2 p-3 rounded-[8px] bg-[var(--accent-red,#EF4444)]/15 border border-[var(--accent-red,#EF4444)]/40 text-xs text-[var(--text)]"
                >
                  <span>{t.notesDeleteConfirm}</span>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <button
                      type="button"
                      data-testid="notes-delete-confirm-btn"
                      onClick={() => void handleDeleteConfirmed()}
                      className="px-2.5 py-1 rounded-[6px] bg-[var(--accent-red,#EF4444)] text-white font-medium text-xs cursor-pointer hover:opacity-90"
                    >
                      {t.notesDelete}
                    </button>
                    <button
                      type="button"
                      data-testid="notes-delete-cancel-btn"
                      onClick={() => setConfirmDelete(false)}
                      className="px-2.5 py-1 rounded-[6px] bg-[var(--surface)] hover:bg-[var(--elevated)] border border-[var(--border)] font-medium text-xs cursor-pointer"
                    >
                      {t.notesCancel}
                    </button>
                  </div>
                </div>
              )}

              {externalConflict && !externalConflict.deleted && (
                <div
                  data-testid="vault-conflict-banner"
                  className="mx-4 mt-3 flex items-center justify-between p-3 rounded-[8px] bg-[var(--accent-amber,#F59E0B)]/15 border border-[var(--accent-amber,#F59E0B)]/40 text-xs text-[var(--text)]"
                >
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 text-[var(--accent-amber,#F59E0B)] flex-shrink-0" />
                    <div>
                      <div className="font-semibold">{t.vaultExternalChanged}</div>
                      <div className="text-[var(--text-muted)] text-[11px]">{t.notesUnsaved}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      data-testid="vault-reload-btn"
                      onClick={() => void handleReloadFromDisk()}
                      className="px-2.5 py-1 rounded-[6px] bg-[var(--surface)] hover:bg-[var(--elevated)] border border-[var(--border)] font-medium text-xs cursor-pointer"
                    >
                      {t.vaultReload}
                    </button>
                    <button
                      type="button"
                      data-testid="vault-keep-mine-btn"
                      onClick={() => void handleKeepMine()}
                      className="px-2.5 py-1 rounded-[6px] bg-[var(--accent)] text-[var(--bg)] font-medium text-xs cursor-pointer hover:opacity-90"
                    >
                      {t.vaultKeepMine}
                    </button>
                  </div>
                </div>
              )}

              {externalConflict?.deleted && (
                <div
                  data-testid="notes-external-deleted-banner"
                  className="mx-4 mt-3 flex items-center justify-between p-3 rounded-[8px] bg-[var(--accent-red,#EF4444)]/15 border border-[var(--accent-red,#EF4444)]/40 text-xs text-[var(--text)]"
                >
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 text-[var(--accent-red,#EF4444)] flex-shrink-0" />
                    <span>{t.notesExternalDeleted}</span>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <button
                      type="button"
                      data-testid="notes-save-as-new-btn"
                      onClick={() => void handleSaveAsNew()}
                      className="px-2.5 py-1 rounded-[6px] bg-[var(--accent)] text-[var(--bg)] font-medium text-xs cursor-pointer hover:opacity-90"
                    >
                      {t.notesSaveAsNew}
                    </button>
                    <button
                      type="button"
                      data-testid="notes-external-discard-btn"
                      onClick={() => void handleDiscardDeleted()}
                      className="px-2.5 py-1 rounded-[6px] bg-[var(--surface)] hover:bg-[var(--elevated)] border border-[var(--border)] font-medium text-xs cursor-pointer"
                    >
                      {t.notesDiscard}
                    </button>
                  </div>
                </div>
              )}

              <div className="flex flex-1 flex-col overflow-hidden p-4 md:p-6 select-text min-w-0">
                <input
                  type="text"
                  data-testid="notes-title-input"
                  aria-label={t.notesTitle}
                  value={title}
                  onChange={(e) => handleTitleChange(e.target.value)}
                  onBlur={() => void flush()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void flush();
                    }
                  }}
                  placeholder={t.notesTitle}
                  className="w-full bg-transparent text-lg font-semibold tracking-tight text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none"
                />
                <div className="my-3">
                  <Divider />
                </div>
                {loadedNoteId === currentNote.id ? (
                  <div className="flex-1 min-h-[260px] flex flex-col rounded-xl border border-[var(--border)]/70 bg-[var(--bg)] overflow-hidden">
                    <div className="flex-1 min-h-0 flex relative overflow-hidden">
                      {/* Sublime-style line number gutter */}
                      <div
                        ref={gutterRef}
                        data-testid="notes-line-numbers"
                        aria-hidden="true"
                        className="w-12 shrink-0 select-none overflow-hidden border-r border-[var(--border)]/60 bg-[var(--surface)]/50 py-3 pr-2.5 text-right font-mono text-[13px] leading-6 text-[var(--text-muted)]/60"
                      >
                        {lines.map((_, idx) => {
                          const num = idx + 1;
                          const isCurrent = num === cursorPos.line;
                          return (
                            <div
                              key={num}
                              className={isCurrent ? 'text-[var(--accent)] font-semibold' : undefined}
                            >
                              {num}
                            </div>
                          );
                        })}
                      </div>

                      {/* Synchronized Syntax Highlighting Overlay + Native Editable Textarea */}
                      <div className="relative flex-1 min-w-0 overflow-hidden">
                        {syntaxEnabled && (
                          <pre
                            ref={overlayRef}
                            data-testid="notes-syntax-overlay"
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 m-0 overflow-hidden whitespace-pre-wrap break-words py-3 px-4 font-mono text-[13.5px] leading-6 text-[var(--text)]"
                          >
                            {highlightedLines.map((node, idx) => (
                              <div key={idx}>{node}</div>
                            ))}
                          </pre>
                        )}
                        <textarea
                          ref={textareaRef}
                          data-testid="notes-textarea"
                          aria-label={t.notesBody}
                          value={body}
                          onChange={(e) => {
                            handleBodyChange(e.target.value);
                            updateCursorMeta(e.currentTarget);
                          }}
                          onScroll={syncEditorScroll}
                          onSelect={(e) => updateCursorMeta(e.currentTarget)}
                          onKeyUp={(e) => updateCursorMeta(e.currentTarget)}
                          onClick={(e) => updateCursorMeta(e.currentTarget)}
                          onBlur={() => void flush()}
                          onKeyDown={(e) => {
                            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                              e.preventDefault();
                              void flush();
                            } else if (e.key === 'Tab') {
                              e.preventDefault();
                              const el = e.currentTarget;
                              const start = el.selectionStart;
                              const end = el.selectionEnd;
                              const nextVal = `${body.slice(0, start)}  ${body.slice(end)}`;
                              handleBodyChange(nextVal);
                              requestAnimationFrame(() => {
                                el.selectionStart = el.selectionEnd = start + 2;
                                updateCursorMeta(el);
                              });
                            }
                          }}
                          placeholder={t.editorPlaceholder}
                          autoFocus
                          spellCheck={false}
                          className={`relative z-10 h-full w-full resize-none bg-transparent py-3 px-4 font-mono text-[13.5px] leading-6 placeholder:text-[var(--text-muted)]/60 focus:outline-none whitespace-pre-wrap break-words ${
                            syntaxEnabled ? 'text-transparent caret-[var(--text)]' : 'text-[var(--text)]'
                          }`}
                        />
                      </div>
                    </div>

                    {/* Sublime-style Footer Status Bar */}
                    <div className="px-3 py-1 border-t border-[var(--border)]/60 bg-[var(--surface)]/60 flex items-center justify-between text-[11px] font-mono text-[var(--text-muted)] shrink-0">
                      <span>
                        Ln {cursorPos.line}, Col {cursorPos.col} · {lines.length} {lines.length === 1 ? 'line' : 'lines'}
                      </span>
                      <button
                        type="button"
                        data-testid="notes-syntax-toggle"
                        onClick={() => setSyntaxEnabled((v) => !v)}
                        className="hover:text-[var(--text)] cursor-pointer transition-colors"
                      >
                        Markdown / Code: {syntaxEnabled ? 'ON' : 'OFF'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex-1 p-4 text-xs text-[var(--text-muted)] flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                    <span>{t.commonLoading}</span>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="flex h-full flex-1 flex-col items-center justify-center p-8">
              <EmptyState
                icon={<FileText className="w-10 h-10 text-[var(--text-faint)]" />}
                title={loading ? t.commonLoading : t.notesEmpty}
              />
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
