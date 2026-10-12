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
      view.dispatch({
        changes: { from: this.pos, to: this.pos + 1, insert: newChar },
      });
    });

    return input;
  }

  eq(other: CheckboxWidget): boolean {
    return (
      this.checked === other.checked &&
      this.pos === other.pos &&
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

export function buildLivePreview(view: EditorView): DecorationSet {
  const { state } = view;
  const labels = state.facet(taskCheckboxLabelsFacet);
  const knownTitles = state.facet(knownTitlesFacet);
  const knownSet = knownTitles ? new Set(knownTitles) : null;
  const items: Range<Decoration>[] = [];

  // Identify lines that contain the cursor / active selection
  const activeLines = new Set<number>();
  for (const range of state.selection.ranges) {
    const startLine = state.doc.lineAt(range.from).number;
    const endLine = state.doc.lineAt(range.to).number;
    for (let l = startLine; l <= endLine; l++) {
      activeLines.add(l);
    }
  }

  const ranges =
    view.visibleRanges.length > 0
      ? view.visibleRanges
      : [{ from: 0, to: state.doc.length }];

  for (const { from, to } of ranges) {
    const fromLine = state.doc.lineAt(from).number;
    const toLine = state.doc.lineAt(to).number;

    // 1. Line-level decorations (headings, blockquotes, checkboxes, wikilinks)
    for (let lineNum = fromLine; lineNum <= toLine; lineNum++) {
      const line = state.doc.line(lineNum);
      const lineText = line.text;
      const isActive = activeLines.has(lineNum);

      // Canvas embed on this line: ![canvas:<id>](<relpath>)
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

      // Headings (# through ######)
      const headingMatch = lineText.match(/^(#{1,6})\s+/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        items.push(Decoration.line({ class: `cm-heading cm-heading-${level}` }).range(line.from));
        if (!isActive) {
          items.push(
            Decoration.mark({ class: 'cm-formatting-mark' }).range(
              line.from,
              line.from + headingMatch[0].length
            )
          );
        }
      }

      // Blockquote
      const quoteMatch = lineText.match(/^>\s*/);
      if (quoteMatch) {
        items.push(Decoration.line({ class: 'cm-blockquote-line' }).range(line.from));
        if (!isActive) {
          items.push(
            Decoration.mark({ class: 'cm-formatting-mark' }).range(
              line.from,
              line.from + quoteMatch[0].length
            )
          );
        }
      }

      // Task list checkboxes (- [ ] or - [x] or * [ ] or + [ ] or 1. [ ])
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

      // Wikilinks on this line: [[Link Title]]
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

    // 2. Syntax-tree decorations (inline code, bold, italic, fenced code lines)
    const tree = syntaxTree(state);
    tree.iterate({
      from,
      to,
      enter(node) {
        const { name, from: nFrom, to: nTo } = node;
        const nodeStartLine = state.doc.lineAt(nFrom).number;
        const isActive = activeLines.has(nodeStartLine);

        if (name === 'FencedCode') {
          const startLine = state.doc.lineAt(nFrom).number;
          const endLine = state.doc.lineAt(nTo).number;
          for (let l = startLine; l <= endLine; l++) {
            const lObj = state.doc.line(l);
            items.push(Decoration.line({ class: 'cm-fenced-code-line' }).range(lObj.from));
          }
        } else if (name === 'StrongEmphasis') {
          items.push(Decoration.mark({ class: 'cm-strong' }).range(nFrom, nTo));
        } else if (name === 'Emphasis') {
          items.push(Decoration.mark({ class: 'cm-emphasis' }).range(nFrom, nTo));
        } else if (name === 'InlineCode') {
          items.push(Decoration.mark({ class: 'cm-inline-code' }).range(nFrom, nTo));
        } else if (name === 'EmphasisMark' || name === 'CodeMark') {
          if (!isActive) {
            items.push(Decoration.mark({ class: 'cm-formatting-mark' }).range(nFrom, nTo));
          }
        }
      },
    });
  }

  return Decoration.set(items, true);
}

export const livePreviewPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildLivePreview(view);
    }

    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        update.transactions.some((tr) => tr.reconfigured)
      ) {
        this.decorations = buildLivePreview(update.view);
      }
    }
  },
  {
    decorations: (v) => v.decorations,
  }
);
