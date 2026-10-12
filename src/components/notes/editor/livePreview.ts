import { Range, Facet } from '@codemirror/state';
import {
  EditorView,
  ViewPlugin,
  Decoration,
  WidgetType,
  ViewUpdate,
  DecorationSet,
} from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import type { TaskCheckboxLabels } from './types';

export const taskCheckboxLabelsFacet = Facet.define<TaskCheckboxLabels, TaskCheckboxLabels>({
  combine: (values) => {
    return values.reduce((acc, curr) => ({ ...acc, ...curr }), {});
  },
});

export const knownTitlesFacet = Facet.define<string[] | undefined, string[] | undefined>({
  combine: (values) => values[values.length - 1],
});

export class CheckboxWidget extends WidgetType {
  readonly checked: boolean;
  readonly pos: number;
  readonly labels?: TaskCheckboxLabels;

  constructor(
    checked: boolean,
    pos: number,
    labels?: TaskCheckboxLabels
  ) {
    super();
    this.checked = checked;
    this.pos = pos;
    this.labels = labels;
  }

  toDOM(view: EditorView): HTMLElement {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'cm-task-checkbox';
    input.checked = this.checked;
    const label = this.checked
      ? (this.labels?.completed ?? 'Completed task')
      : (this.labels?.incomplete ?? 'Incomplete task');
    input.setAttribute('aria-label', label);

    input.addEventListener('click', (e) => {
      e.stopPropagation();
      const newChar = this.checked ? ' ' : 'x';
      let targetPos = this.pos;
      try {
        const domPos = view.posAtDOM(input);
        const slice = view.state.doc.sliceString(domPos, domPos + 3);
        if (/^\[[ xX]\]$/.test(slice)) {
          targetPos = domPos + 1;
        }
      } catch {
        // fallback to initial pos
      }
      view.dispatch({
        changes: { from: targetPos, to: targetPos + 1, insert: newChar },
      });
    });

    return input;
  }

  eq(other: CheckboxWidget): boolean {
    return (
      this.checked === other.checked &&
      this.labels?.completed === other.labels?.completed &&
      this.labels?.incomplete === other.labels?.incomplete
    );
  }

  ignoreEvent(): boolean {
    return true;
  }
}

export class CanvasEmbedWidget extends WidgetType {
  readonly canvasId: string;
  readonly relpath: string;

  constructor(canvasId: string, relpath: string) {
    super();
    this.canvasId = canvasId;
    this.relpath = relpath;
  }

  eq(other: CanvasEmbedWidget): boolean {
    return this.canvasId === other.canvasId && this.relpath === other.relpath;
  }

  toDOM(): HTMLElement {
    const container = document.createElement('div');
    container.className =
      'cm-canvas-embed my-3 group block rounded-xl border border-white/10 hover:border-white/25 bg-[#121214] hover:bg-[#161619] transition-all cursor-pointer overflow-hidden select-none';
    container.setAttribute('role', 'button');
    container.setAttribute('tabindex', '0');
    container.setAttribute('data-testid', 'canvas-embed');
    container.setAttribute('data-canvas-id', this.canvasId);
    container.setAttribute('title', 'Click to open canvas');

    const header = document.createElement('div');
    header.className =
      'flex items-center justify-between px-3 py-2 border-b border-white/5 bg-white/[0.02]';
    header.innerHTML = `
      <div class="flex items-center gap-2 text-xs text-white/80 font-medium">
        <svg class="w-3.5 h-3.5 text-indigo-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 19 7-7 3 3-7 7-3-3z"/><path d="m18 13-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/><path d="m2 2 7.586 7.586"/><circle cx="11" cy="11" r="2"/></svg>
        <span>Canvas</span>
        <span class="text-[10px] text-white/40 font-mono">(${this.canvasId.slice(0, 8)})</span>
      </div>
      <span class="text-[10px] text-white/40 group-hover:text-white/70 transition-colors flex items-center gap-1">
        Click to open
        <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>
      </span>
    `;

    const body = document.createElement('div');
    body.className =
      'h-28 flex items-center justify-center bg-black/40 relative group-hover:bg-black/30 transition-colors';
    body.innerHTML = `
      <div class="absolute inset-0 opacity-10 bg-[radial-gradient(#ffffff_1px,transparent_1px)] [background-size:16px_16px]"></div>
      <div class="flex flex-col items-center gap-1.5 text-white/40 group-hover:text-white/60 transition-colors z-10">
        <svg class="w-6 h-6 stroke-[1.5]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.563-2.512 5.563-5.563C22 6.5 17.5 2 12 2z"/></svg>
        <span class="text-[11px] font-mono">${this.relpath}</span>
      </div>
    `;

    container.appendChild(header);
    container.appendChild(body);

    const openHandler = (e: Event) => {
      e.stopPropagation();
      window.dispatchEvent(
        new CustomEvent('tempo:open-canvas', {
          detail: { canvasId: this.canvasId },
        })
      );
    };

    container.addEventListener('click', openHandler);
    container.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openHandler(e);
      }
    });

    return container;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

const HEADING_DECOS = [
  Decoration.line({ class: 'cm-heading cm-heading-1' }),
  Decoration.line({ class: 'cm-heading cm-heading-1' }),
  Decoration.line({ class: 'cm-heading cm-heading-2' }),
  Decoration.line({ class: 'cm-heading cm-heading-3' }),
  Decoration.line({ class: 'cm-heading cm-heading-4' }),
  Decoration.line({ class: 'cm-heading cm-heading-5' }),
  Decoration.line({ class: 'cm-heading cm-heading-6' }),
];
const BLOCKQUOTE_LINE_DECO = Decoration.line({ class: 'cm-blockquote-line' });
const FENCED_CODE_LINE_DECO = Decoration.line({ class: 'cm-fenced-code-line' });
const FORMATTING_MARK_DECO = Decoration.mark({ class: 'cm-formatting-mark' });
const STRONG_MARK_DECO = Decoration.mark({ class: 'cm-strong' });
const EMPHASIS_MARK_DECO = Decoration.mark({ class: 'cm-emphasis' });
const INLINE_CODE_MARK_DECO = Decoration.mark({ class: 'cm-inline-code' });

const knownSetCache = new WeakMap<readonly string[], Set<string>>();

function getKnownSet(knownTitles: string[] | undefined): Set<string> | null {
  if (!knownTitles) return null;
  let cached = knownSetCache.get(knownTitles);
  if (!cached) {
    cached = new Set(knownTitles);
    knownSetCache.set(knownTitles, cached);
  }
  return cached;
}

function collectActiveLines(state: EditorView['state']): Set<number> {
  const activeLines = new Set<number>();
  for (const range of state.selection.ranges) {
    const startLine = state.doc.lineAt(range.from).number;
    const endLine = state.doc.lineAt(range.to).number;
    for (let l = startLine; l <= endLine; l++) {
      activeLines.add(l);
    }
  }
  return activeLines;
}

function buildDecorationsForRange(
  state: EditorView['state'],
  from: number,
  to: number,
  activeLines: Set<number>,
  labels: TaskCheckboxLabels,
  knownSet: Set<string> | null,
  items: Range<Decoration>[]
): void {
  const fromLine = state.doc.lineAt(from).number;
  const toLine = state.doc.lineAt(to).number;

  for (let lineNum = fromLine; lineNum <= toLine; lineNum++) {
    const line = state.doc.line(lineNum);
    const lineText = line.text;
    const isActive = activeLines.has(lineNum);

    if (lineText.includes('![canvas:')) {
      const canvasMatch = lineText.match(/!\[canvas:([a-z0-9-]{8,32})\]\(([^)]+)\)/);
      if (canvasMatch && canvasMatch.index !== undefined) {
        const canvasId = canvasMatch[1];
        const relpath = canvasMatch[2];
        const isStandalone = lineText.trim() === canvasMatch[0];
        const rFrom = isStandalone ? line.from : line.from + canvasMatch.index;
        const rTo = isStandalone ? line.to : rFrom + canvasMatch[0].length;
        items.push(
          Decoration.replace({
            widget: new CanvasEmbedWidget(canvasId, relpath),
          }).range(rFrom, rTo)
        );
        if (isStandalone) continue;
      }
    }

    const firstChar = lineText.charCodeAt(0);
    if (firstChar === 35 /* '#' */) {
      const headingMatch = lineText.match(/^(#{1,6})\s+/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        items.push(HEADING_DECOS[level].range(line.from));
        if (!isActive) {
          items.push(FORMATTING_MARK_DECO.range(line.from, line.from + headingMatch[0].length));
        }
      }
    } else if (firstChar === 62 /* '>' */) {
      const quoteMatch = lineText.match(/^>\s*/);
      if (quoteMatch) {
        items.push(BLOCKQUOTE_LINE_DECO.range(line.from));
        if (!isActive) {
          items.push(FORMATTING_MARK_DECO.range(line.from, line.from + quoteMatch[0].length));
        }
      }
    }

    if (lineText.includes('[')) {
      const taskMatch = lineText.match(/^(\s*(?:[-*+]|\d+\.)\s*)\[([ xX])\]/);
      if (taskMatch) {
        const boxFrom = line.from + taskMatch[1].length;
        const boxTo = boxFrom + 3;
        const charPos = boxFrom + 1;
        const checked = taskMatch[2].toLowerCase() === 'x';
        items.push(
          Decoration.replace({
            widget: new CheckboxWidget(checked, charPos, labels),
          }).range(boxFrom, boxTo)
        );
      }

      if (lineText.includes('[[')) {
        const wikilinkRegex = /\[\[([^\]\n]+)\]\]/g;
        let match: RegExpExecArray | null;
        while ((match = wikilinkRegex.exec(lineText)) !== null) {
          const linkTitle = match[1];
          const matchFrom = line.from + match.index;
          const matchTo = matchFrom + match[0].length;
          const isKnown = !knownSet || knownSet.has(linkTitle);
          const linkClass = isKnown ? 'cm-wikilink' : 'cm-wikilink-broken';

          items.push(
            Decoration.mark({
              class: linkClass,
              attributes: { 'data-wikilink': linkTitle },
            }).range(matchFrom, matchTo)
          );
        }
      }
    }
  }

  const needTree =
    fromLine !== toLine ||
    /[*_`]/.test(state.doc.sliceString(from, to));
  if (!needTree) {
    return;
  }

  const tree = syntaxTree(state);
  tree.iterate({
    from,
    to,
    enter(node) {
      const { name, from: nFrom, to: nTo } = node;
      if (name === 'FencedCode') {
        const startLine = Math.max(fromLine, state.doc.lineAt(nFrom).number);
        const endLine = Math.min(toLine, state.doc.lineAt(nTo).number);
        for (let l = startLine; l <= endLine; l++) {
          const lObj = state.doc.line(l);
          items.push(FENCED_CODE_LINE_DECO.range(lObj.from));
        }
      } else if (name === 'StrongEmphasis') {
        items.push(STRONG_MARK_DECO.range(nFrom, nTo));
      } else if (name === 'Emphasis') {
        items.push(EMPHASIS_MARK_DECO.range(nFrom, nTo));
      } else if (name === 'InlineCode') {
        items.push(INLINE_CODE_MARK_DECO.range(nFrom, nTo));
      } else if (name === 'EmphasisMark' || name === 'CodeMark') {
        const nodeStartLine = state.doc.lineAt(nFrom).number;
        if (!activeLines.has(nodeStartLine)) {
          items.push(FORMATTING_MARK_DECO.range(nFrom, nTo));
        }
      }
    },
  });
}

export function buildLivePreview(view: EditorView): DecorationSet {
  const { state } = view;
  const labels = state.facet(taskCheckboxLabelsFacet);
  const knownSet = getKnownSet(state.facet(knownTitlesFacet));
  const items: Range<Decoration>[] = [];
  const activeLines = collectActiveLines(state);

  const ranges =
    view.visibleRanges.length > 0
      ? view.visibleRanges
      : [{ from: 0, to: Math.min(state.doc.length, 4000) }];

  let lastTo = -1;
  for (const { from, to } of ranges) {
    const paddedFrom = Math.max(lastTo + 1, from);
    const paddedTo = Math.min(state.doc.length, to + 500);
    if (paddedFrom <= paddedTo) {
      buildDecorationsForRange(state, paddedFrom, paddedTo, activeLines, labels, knownSet, items);
      lastTo = paddedTo;
    }
  }

  return Decoration.set(items, true);
}

export const livePreviewPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    decoratedFrom: number;
    decoratedTo: number;

    constructor(view: EditorView) {
      this.decorations = buildLivePreview(view);
      this.decoratedFrom = view.viewport.from;
      this.decoratedTo = Math.min(view.state.doc.length, view.viewport.to + 500);
    }

    update(update: ViewUpdate) {
      if (update.docChanged) {
        this.decoratedFrom = update.changes.mapPos(this.decoratedFrom, -1);
        this.decoratedTo = update.changes.mapPos(this.decoratedTo, 1);
      }

      if (
        update.transactions.some((tr) => tr.reconfigured) ||
        (update.viewportChanged &&
          (update.view.viewport.from < this.decoratedFrom ||
            update.view.viewport.to > this.decoratedTo))
      ) {
        this.decorations = buildLivePreview(update.view);
        this.decoratedFrom = update.view.viewport.from;
        this.decoratedTo = Math.min(update.state.doc.length, update.view.viewport.to + 500);
        return;
      }

      if (!update.docChanged && !update.selectionSet) {
        return;
      }

      const { state, startState } = update;

      // Fast path for single-cursor typing within the same line
      if (
        update.docChanged &&
        startState.selection.ranges.length === 1 &&
        state.selection.ranges.length === 1 &&
        startState.selection.main.empty &&
        state.selection.main.empty
      ) {
        const headLine = state.doc.lineAt(state.selection.main.head);
        const prevHeadMapped = update.changes.mapPos(startState.selection.main.head);
        if (prevHeadMapped >= headLine.from && prevHeadMapped <= headLine.to) {
          let singleLineEdit = true;
          update.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
            if (
              fromB < headLine.from ||
              toB > headLine.to ||
              toA - fromA > 20 ||
              toB - fromB > 20
            ) {
              singleLineEdit = false;
            }
          });
          if (singleLineEdit && !headLine.text.includes('```')) {
            let decos = this.decorations.map(update.changes);
            let hadDecos = false;
            let hadFencedCode = false;
            decos.between(headLine.from, headLine.to, (_f, _t, val) => {
              hadDecos = true;
              if (val === FENCED_CODE_LINE_DECO) {
                hadFencedCode = true;
              }
            });
            if (!hadDecos && !/^[#>]|[[*_`]/.test(headLine.text)) {
              this.decorations = decos;
              return;
            }
            const newItems: Range<Decoration>[] = [];
            if (hadFencedCode && !/[*_`]/.test(headLine.text)) {
              newItems.push(FENCED_CODE_LINE_DECO.range(headLine.from));
            }
            buildDecorationsForRange(
              state,
              headLine.from,
              headLine.to,
              new Set([headLine.number]),
              state.facet(taskCheckboxLabelsFacet),
              getKnownSet(state.facet(knownTitlesFacet)),
              newItems
            );
            if (hadDecos || newItems.length > 0) {
              decos = decos.update({
                filterFrom: headLine.from,
                filterTo: headLine.to,
                filter: (_from, _to) => _from >= headLine.from && _to <= headLine.to,
                add: newItems,
                sort: true,
              });
            }
            this.decorations = decos;
            return;
          }
        }
      }
      const prevActiveInNewDoc = new Set<number>();
      for (const range of startState.selection.ranges) {
        const mappedFrom = update.changes.mapPos(range.from);
        const mappedTo = update.changes.mapPos(range.to);
        const startLine = state.doc.lineAt(mappedFrom).number;
        const endLine = state.doc.lineAt(mappedTo).number;
        for (let l = startLine; l <= endLine; l++) {
          prevActiveInNewDoc.add(l);
        }
      }

      const newActiveLines = collectActiveLines(state);
      const dirtyLines = new Set<number>();

      for (const l of prevActiveInNewDoc) {
        if (!newActiveLines.has(l)) {
          dirtyLines.add(l);
        }
      }
      for (const l of newActiveLines) {
        if (!prevActiveInNewDoc.has(l)) {
          dirtyLines.add(l);
        }
      }

      if (update.docChanged) {
        let needsFullRebuild = false;
        let changedLineCount = 0;
        update.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
          if (needsFullRebuild) return;
          if (
            startState.doc.sliceString(fromA, toA).includes('```') ||
            state.doc.sliceString(fromB, toB).includes('```')
          ) {
            needsFullRebuild = true;
            return;
          }
          const startLine = state.doc.lineAt(fromB).number;
          const endLine = state.doc.lineAt(toB).number;
          changedLineCount += endLine - startLine + 1;
          for (let l = startLine; l <= endLine; l++) {
            dirtyLines.add(l);
          }
        });
        if (needsFullRebuild || changedLineCount > 20) {
          this.decorations = buildLivePreview(update.view);
          return;
        }
      }

      if (dirtyLines.size === 0) {
        return;
      }

      let decos = update.docChanged ? this.decorations.map(update.changes) : this.decorations;
      const labels = state.facet(taskCheckboxLabelsFacet);
      const knownSet = getKnownSet(state.facet(knownTitlesFacet));

      const sortedLines = Array.from(dirtyLines).sort((a, b) => a - b);
      for (const lineNum of sortedLines) {
        const line = state.doc.line(lineNum);
        let hadDecos = false;
        let hadFencedCode = false;
        decos.between(line.from, line.to, (_from, _to, val) => {
          hadDecos = true;
          if (val === FENCED_CODE_LINE_DECO) {
            hadFencedCode = true;
          }
        });
        const newItems: Range<Decoration>[] = [];
        if (hadFencedCode && !/[*_`]/.test(line.text)) {
          newItems.push(FENCED_CODE_LINE_DECO.range(line.from));
        }
        buildDecorationsForRange(
          state,
          line.from,
          line.to,
          newActiveLines,
          labels,
          knownSet,
          newItems
        );
        if (!hadDecos && newItems.length === 0) {
          continue;
        }
        decos = decos.update({
          filterFrom: line.from,
          filterTo: line.to,
          filter: (_from, _to) => _from >= line.from && _to <= line.to,
          add: newItems,
          sort: true,
        });
      }
      this.decorations = decos;
    }
  },
  {
    decorations: (v) => v.decorations,
  }
);
