import React, { useEffect, useRef, useState, useMemo, useCallback, useImperativeHandle } from 'react';
import clsx from 'clsx';
import { EditorState, Compartment, Prec } from '@codemirror/state';
import {
  EditorView,
  keymap,
  placeholder as cmPlaceholder,
  drawSelection,
} from '@codemirror/view';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { searchKeymap } from '@codemirror/search';
import { I18nService } from '../services/i18n';
import type {
  NotesEditorHandle,
  NotesEditorProps,
  SlashBlockKind,
  LineBlock,
  TaskCheckboxLabels,
} from './notes/editor/types';
import { editorTheme } from './notes/editor/theme';
import {
  livePreviewPlugin,
  taskCheckboxLabelsFacet,
  knownTitlesFacet,
} from './notes/editor/livePreview';
import { createNotesEditorHandle } from './notes/editor/editorHandle';
import { getSlashMenuItems, filterSlashItems } from './notes/slash/slashItems';
import { SlashMenu } from './notes/slash/SlashMenu';
import type { SlashMenuItem, SlashMenuState } from './notes/slash/types';
import { BlockHandle } from './notes/blocks/BlockHandle';

export type {
  NotesEditorHandle,
  NotesEditorProps,
  SlashBlockKind,
  TaskCheckboxLabels,
};

export function NotesEditor({
  value,
  onChange,
  onSave,
  placeholder,
  autoFocus,
  className,
  taskCompletedLabel,
  taskIncompleteLabel,
  handleRef,
  notePath,
  onLinkClick,
  onNavigateNote,
  knownTitles,
}: NotesEditorProps): React.JSX.Element {
  const t = I18nService.t();
  const completedLabel = taskCompletedLabel ?? t.notesTaskCompleted;
  const incompleteLabel = taskIncompleteLabel ?? t.notesTaskIncomplete;

  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const [editorView, setEditorView] = useState<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onLinkClickRef = useRef(onLinkClick);
  const onNavigateNoteRef = useRef(onNavigateNote);
  const notePathRef = useRef(notePath);
  const lastValueRef = useRef(value);

  const placeholderCompartment = useMemo(() => new Compartment(), []);
  const labelsCompartment = useMemo(() => new Compartment(), []);
  const knownTitlesCompartment = useMemo(() => new Compartment(), []);

  // Block handle state
  const [handleBlock, setHandleBlock] = useState<LineBlock | null>(null);
  const [handleTop, setHandleTop] = useState(0);
  const [handleVisible, setHandleVisible] = useState(false);
  const [handleMenuOpen, setHandleMenuOpen] = useState(false);
  const draggedBlockRef = useRef<LineBlock | null>(null);

  // Slash menu state
  const [slashState, setSlashState] = useState<SlashMenuState>({
    isOpen: false,
    query: '',
    slashPos: 0,
    cursorPos: 0,
    coords: null,
    selectedIndex: 0,
  });

  const slashStateRef = useRef(slashState);
  useEffect(() => {
    slashStateRef.current = slashState;
  }, [slashState]);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);

  useEffect(() => {
    onLinkClickRef.current = onLinkClick;
  }, [onLinkClick]);

  useEffect(() => {
    onNavigateNoteRef.current = onNavigateNote;
  }, [onNavigateNote]);

  useEffect(() => {
    notePathRef.current = notePath;
  }, [notePath]);

  const handleInstanceRef = useRef<NotesEditorHandle | null>(null);
  const getEditorHandle = useCallback((): NotesEditorHandle => {
    if (!handleInstanceRef.current) {
      handleInstanceRef.current = createNotesEditorHandle(
        () => viewRef.current,
        () => ({
          notePath: notePathRef.current,
          onNavigateNote: onNavigateNoteRef.current,
        })
      );
    }
    return handleInstanceRef.current;
  }, []);

  useImperativeHandle(handleRef, () => getEditorHandle(), [getEditorHandle]);

  // Slash items computation
  const allSlashItems = useMemo(() => getSlashMenuItems(notePath), [notePath]);
  const filteredSlashItems = useMemo(
    () => filterSlashItems(allSlashItems, slashState.query),
    [allSlashItems, slashState.query]
  );
  const filteredSlashItemsRef = useRef(filteredSlashItems);
  useEffect(() => {
    filteredSlashItemsRef.current = filteredSlashItems;
  }, [filteredSlashItems]);

  const closeSlashMenu = useCallback(() => {
    setSlashState((prev) => {
      const next = { ...prev, isOpen: false, coords: null };
      slashStateRef.current = next;
      return next;
    });
  }, []);
  const executeSlashItem = useCallback(
    (item: SlashMenuItem) => {
      const view = viewRef.current;
      if (!view) return;
      const { slashPos, cursorPos } = slashStateRef.current;

      closeSlashMenu();

      if (item.disabled) return;
      if (cursorPos > slashPos) {
        view.dispatch({
          changes: { from: slashPos, to: cursorPos, insert: '' },
        });
      }

      getEditorHandle().insertBlock(item.kind, slashPos);
    },
    [closeSlashMenu, getEditorHandle]
  );

  const checkSlashTrigger = useCallback((view: EditorView) => {
    const head = view.state.selection.main.head;
    const doc = view.state.doc;
    const line = doc.lineAt(head);
    const lineText = line.text;
    const offsetInLine = head - line.from;

    const lastSlash = lineText.lastIndexOf('/', offsetInLine - 1);
    const isAtStart = lastSlash === 0 || (lastSlash > 0 && lineText.slice(0, lastSlash).trim() === '');
    const precededBySpace =
      lastSlash > 0 && (lineText[lastSlash - 1] === ' ' || lineText[lastSlash - 1] === '\t');

    if (lastSlash === -1 || (!isAtStart && !precededBySpace)) {
      if (slashStateRef.current.isOpen) {
        setSlashState((prev) => {
          const next = { ...prev, isOpen: false };
          slashStateRef.current = next;
          return next;
        });
      }
      return;
    }

    const query = lineText.slice(lastSlash + 1, offsetInLine);
    const slashPos = line.from + lastSlash;

    // Calculate popup coordinates
    let coords: { left: number; right: number; top: number; bottom: number } | null;
    try {
      coords = view.coordsAtPos(slashPos);
    } catch {
      return;
    }
    const container = containerRef.current;
    if (coords && container) {
      const containerRect = container.getBoundingClientRect();
      const top = coords.bottom - containerRect.top + container.scrollTop + 4;
      const left = Math.max(10, coords.left - containerRect.left + container.scrollLeft);

      const next: SlashMenuState = {
        isOpen: true,
        query,
        slashPos,
        cursorPos: head,
        coords: { top, left },
        selectedIndex: 0,
      };
      slashStateRef.current = next;
      setSlashState(next);
    }
  }, []);

  // Mount CodeMirror
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const saveKeymap = Prec.highest(
      keymap.of([
        {
          key: 'Mod-s',
          run: (view: EditorView) => {
            onSaveRef.current?.(view.state.doc.toString());
            return true;
          },
        },
      ])
    );

    const moveSlashSelection = (delta: number) => {
      if (!slashStateRef.current.isOpen) return false;
      const items = filteredSlashItemsRef.current;
      if (items.length === 0) return true;
      setSlashState((prev) => {
        const next = {
          ...prev,
          selectedIndex: (prev.selectedIndex + delta + items.length) % items.length,
        };
        slashStateRef.current = next;
        return next;
      });
      return true;
    };

    const slashKeymap = Prec.highest(
      keymap.of([
        {
          key: 'ArrowDown',
          run: () => moveSlashSelection(1),
        },
        {
          key: 'ArrowUp',
          run: () => moveSlashSelection(-1),
        },
        {
          key: 'Enter',
          run: () => {
            if (!slashStateRef.current.isOpen) return false;
            const items = filteredSlashItemsRef.current;
            const item = items[slashStateRef.current.selectedIndex];
            if (item && !item.disabled) {
              executeSlashItem(item);
              return true;
            }
            return false;
          },
        },
        {
          key: 'Escape',
          run: () => {
            if (!slashStateRef.current.isOpen) return false;
            closeSlashMenu();
            return true;
          },
        },
      ])
    );

    const updateListener = EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        const docString = update.state.doc.toString();
        lastValueRef.current = docString;
        onChangeRef.current?.(docString);
      }
      if (update.docChanged || update.selectionSet) {
        checkSlashTrigger(update.view);
      }
    });

    const domHandlers = EditorView.domEventHandlers({
      blur: (_event, view) => {
        onSaveRef.current?.(view.state.doc.toString());
      },
      click: (event) => {
        const target = event.target as HTMLElement | null;
        const linkEl = target?.closest('.cm-wikilink, .cm-wikilink-broken');
        if (linkEl) {
          const title = linkEl.getAttribute('data-wikilink');
          if (title) {
            onLinkClickRef.current?.(title);
          }
        }
      },
    });

    const startState = EditorState.create({
      doc: value,
      extensions: [
        editorTheme,
        EditorView.lineWrapping,
        history(),
        drawSelection(),
        saveKeymap,
        slashKeymap,
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
        markdown({ base: markdownLanguage }),
        livePreviewPlugin,
        updateListener,
        domHandlers,
        placeholderCompartment.of(placeholder ? cmPlaceholder(placeholder) : []),
        labelsCompartment.of(
          taskCheckboxLabelsFacet.of({
            completed: completedLabel,
            incomplete: incompleteLabel,
          })
        ),
        knownTitlesCompartment.of(knownTitlesFacet.of(knownTitles)),
      ],
    });

    const view = new EditorView({
      state: startState,
      parent: container,
    });

    viewRef.current = view;
    setEditorView(view);
    lastValueRef.current = value;

    if (autoFocus) {
      view.focus();
    }

    return () => {
      view.destroy();
      viewRef.current = null;
      setEditorView(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Update value externally
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (value === lastValueRef.current) return;
    const currentDoc = view.state.doc.toString();
    if (value !== currentDoc) {
      lastValueRef.current = value;
      view.dispatch({
        changes: { from: 0, to: currentDoc.length, insert: value },
      });
    }
  }, [value]);

  // Reconfigure placeholder
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: placeholderCompartment.reconfigure(
        placeholder ? cmPlaceholder(placeholder) : []
      ),
    });
  }, [placeholder, placeholderCompartment]);

  // Reconfigure labels
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: labelsCompartment.reconfigure(
        taskCheckboxLabelsFacet.of({
          completed: completedLabel,
          incomplete: incompleteLabel,
        })
      ),
    });
  }, [completedLabel, incompleteLabel, labelsCompartment]);

  // Reconfigure knownTitles
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: knownTitlesCompartment.reconfigure(knownTitlesFacet.of(knownTitles)),
    });
  }, [knownTitles, knownTitlesCompartment]);

  // Handle block hover & drag
  const onMouseMove = (e: React.MouseEvent) => {
    if (handleMenuOpen) return;
    const view = viewRef.current;
    const container = containerRef.current;
    if (!view || !container) return;
    let pos: number | null;
    try {
      pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
    } catch {
      return;
    }
    if (pos === null) return;

    const block = getEditorHandle().lineBlockAt(pos);
    let coords: { left: number; right: number; top: number; bottom: number } | null;
    try {
      coords = view.coordsAtPos(block.from);
    } catch {
      return;
    }
    if (!coords) return;

    const containerRect = container.getBoundingClientRect();
    const top = coords.top - containerRect.top + container.scrollTop + 2;

    setHandleBlock(block);
    setHandleTop(top);
    setHandleVisible(true);
  };

  const onMouseLeave = () => {
    if (!handleMenuOpen) {
      setHandleVisible(false);
    }
  };

  const onDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const view = viewRef.current;
    const dragged = draggedBlockRef.current;
    if (!view || !dragged) return;

    let targetPos: number | null;
    try {
      targetPos = view.posAtCoords({ x: e.clientX, y: e.clientY });
    } catch {
      return;
    }
    if (targetPos !== null) {
      getEditorHandle().moveLines(dragged.from, dragged.to, targetPos);
    }
    draggedBlockRef.current = null;
  };

  return (
    <div
      ref={containerRef}
      onMouseMove={onMouseMove}
      onMouseLeave={onMouseLeave}
      onDragOver={onDragOver}
      onDrop={onDrop}
      className={clsx(
        'relative w-full h-full min-h-[120px] select-text overflow-hidden',
        className
      )}
      style={{
        userSelect: 'text',
        WebkitUserSelect: 'text',
      }}
      data-testid="notes-editor"
    >
      <BlockHandle
        view={editorView}
        block={handleBlock}
        top={handleTop}
        visible={handleVisible}
        menuOpen={handleMenuOpen}
        onMenuToggle={setHandleMenuOpen}
        onDragStart={(block) => {
          draggedBlockRef.current = block;
        }}
      />

      {slashState.isOpen && (
        <SlashMenu
          items={filteredSlashItems}
          selectedIndex={slashState.selectedIndex}
          coords={slashState.coords}
          onSelect={executeSlashItem}
          onClose={closeSlashMenu}
        />
      )}
    </div>
  );
}
