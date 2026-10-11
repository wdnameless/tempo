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
