import { EditorView } from '@codemirror/view';
import type {
  HeadingItem,
  LineBlock,
  LinkItem,
  NotesEditorHandle,
  SlashBlockKind,
} from './types';
import { createCanvasForNote } from '../../../services/canvasEmbed';

export interface EditorHandleOptions {
  notePath?: string | null;
  onNavigateNote?: (title: string) => void;
}

export function createNotesEditorHandle(
  viewSource: { current: EditorView | null } | (() => EditorView | null),
  optionsSource: { current: EditorHandleOptions } | (() => EditorHandleOptions)
): NotesEditorHandle {
  const getDoc = () => {
    const view = typeof viewSource === 'function' ? viewSource() : viewSource.current;
    if (!view) throw new Error('EditorView is not mounted');
    return { view, doc: view.state.doc };
  };
  let cachedHeadingsDoc: unknown = null;
  let cachedHeadings: HeadingItem[] = [];
  let cachedLinksDoc: unknown = null;
  let cachedLinks: LinkItem[] = [];

  return {
    insertBlock(kind: SlashBlockKind, pos?: number): void {
      const { view, doc } = getDoc();
      const insertPos = pos ?? view.state.selection.main.head;
      const line = doc.lineAt(insertPos);

      if (kind === 'canvas') {
        const path = (typeof optionsSource === 'function' ? optionsSource() : optionsSource.current).notePath;
        if (path) {
          void createCanvasForNote(path).then((canvasId) => {
            this.insertCanvasEmbed(canvasId, insertPos);
          });
        }
        return;
      }

      if (kind === 'table3x3') {
        const tableText =
          '| Header 1 | Header 2 | Header 3 |\n| --- | --- | --- |\n| Cell 1 | Cell 2 | Cell 3 |\n| Cell 4 | Cell 5 | Cell 6 |\n';
        const startOnNewline = line.text.trim().length > 0;
        const text = startOnNewline ? `\n${tableText}` : tableText;
        const cursorTarget = insertPos + (startOnNewline ? 3 : 2); // Inside "Header 1"

        view.dispatch({
          changes: { from: insertPos, to: insertPos, insert: text },
          selection: { anchor: cursorTarget },
        });
        return;
      }

      if (kind === 'code') {
        const codeText = '```\n\n```\n';
        const startOnNewline = line.text.trim().length > 0;
        const text = startOnNewline ? `\n${codeText}` : codeText;
        const cursorTarget = insertPos + (startOnNewline ? 5 : 4); // Inside code block

        view.dispatch({
          changes: { from: insertPos, to: insertPos, insert: text },
          selection: { anchor: cursorTarget },
        });
        return;
      }

      if (kind === 'hr') {
        const hrText = '---\n';
        const startOnNewline = line.text.trim().length > 0;
        const text = startOnNewline ? `\n${hrText}` : hrText;

        view.dispatch({
          changes: { from: insertPos, to: insertPos, insert: text },
          selection: { anchor: insertPos + text.length },
        });
        return;
      }

      const prefixMap: Record<string, string> = {
        h1: '# ',
        h2: '## ',
        h3: '### ',
        bullet: '- ',
        ordered: '1. ',
        task: '- [ ] ',
        quote: '> ',
      };

      const prefix = prefixMap[kind] ?? '';
      // If line is empty or pos is at line start, insert prefix directly
      const isStart = insertPos === line.from;
      const text = isStart ? prefix : `\n${prefix}`;

      view.dispatch({
        changes: { from: insertPos, to: insertPos, insert: text },
        selection: { anchor: insertPos + text.length },
      });
    },

    moveLines(from: number, to: number, target: number): void {
      const { view, doc } = getDoc();
      const fromLineNum = doc.lineAt(Math.min(from, to)).number;
      const toLineNum = doc.lineAt(Math.max(from, to)).number;
      const targetLineNum = doc.lineAt(target).number;

      if (targetLineNum >= fromLineNum && targetLineNum <= toLineNum) {
        return;
      }

      const isFromParagraph =
        (fromLineNum === 1 || doc.line(fromLineNum - 1).text.trim() === '') &&
        (toLineNum === doc.lines || doc.line(toLineNum + 1).text.trim() === '');
      const isTargetParagraph =
        targetLineNum === 1 || doc.line(targetLineNum - 1).text.trim() === '';

      const minLine = Math.min(fromLineNum, targetLineNum);
      const maxLine = Math.max(toLineNum, targetLineNum);

      const subLines: string[] = [];
      for (let i = minLine; i <= maxLine; i++) {
        subLines.push(doc.line(i).text);
      }

      const blockOffset = fromLineNum - minLine;
      const blockCount = toLineNum - fromLineNum + 1;

      if (isFromParagraph && isTargetParagraph && targetLineNum < fromLineNum) {
        let takeOffset = blockOffset;
        let takeCount = blockCount;
        if (takeOffset > 0 && subLines[takeOffset - 1].trim() === '') {
          takeOffset--;
          takeCount++;
        }
        const blockLines = subLines.splice(takeOffset, takeCount);
        const destOffset = targetLineNum - minLine;
        if (blockLines[0].trim() === '') {
          blockLines.shift();
          blockLines.push('');
        }
        subLines.splice(destOffset, 0, ...blockLines);
      } else {
        const blockLines = subLines.splice(blockOffset, blockCount);
        if (targetLineNum < fromLineNum) {
          const destOffset = targetLineNum - minLine;
          subLines.splice(destOffset, 0, ...blockLines);
        } else {
          const destOffset = targetLineNum - minLine - blockCount + 1;
          subLines.splice(destOffset, 0, ...blockLines);
        }
      }

      const rangeFrom = doc.line(minLine).from;
      const rangeTo = doc.line(maxLine).to;
      const newText = subLines.join('\n');

      view.dispatch({
        changes: { from: rangeFrom, to: rangeTo, insert: newText },
      });
    },

    lineBlockAt(pos: number): LineBlock {
      const { doc } = getDoc();
      const clampedPos = Math.max(0, Math.min(pos, doc.length));
      const line = doc.lineAt(clampedPos);

      // If line is empty or just whitespace
      if (line.text.trim() === '') {
        return { from: line.from, to: line.to };
      }

      // If heading, block is the single heading line
      if (/^#{1,6}\s+/.test(line.text)) {
        return { from: line.from, to: line.to };
      }

      // If fenced code block fence or content
      if (line.text.startsWith('```')) {
        return { from: line.from, to: line.to };
      }

      // Expand upwards to paragraph boundary
      let startLine = line.number;
      while (startLine > 1) {
        const prev = doc.line(startLine - 1);
        if (prev.text.trim() === '' || /^#{1,6}\s+/.test(prev.text) || prev.text.startsWith('```')) {
          break;
        }
        startLine--;
      }

      // Expand downwards to paragraph boundary
      let endLine = line.number;
      while (endLine < doc.lines) {
        const next = doc.line(endLine + 1);
        if (next.text.trim() === '' || /^#{1,6}\s+/.test(next.text) || next.text.startsWith('```')) {
          break;
        }
        endLine++;
      }

      return {
        from: doc.line(startLine).from,
        to: doc.line(endLine).to,
      };
    },

    headings(): HeadingItem[] {
      const { doc } = getDoc();
      if (cachedHeadingsDoc === doc) return cachedHeadings;
      const result: HeadingItem[] = [];
      const iter = doc.iterLines();
      let pos = 0;
      while (!iter.next().done) {
        const lineText = iter.value;
        if (lineText.charCodeAt(0) === 35 /* '#' */) {
          const match = lineText.match(/^(#{1,6})\s+(.*)$/);
          if (match) {
            result.push({
              level: match[1].length as 1 | 2 | 3 | 4 | 5 | 6,
              text: match[2].trim(),
              pos,
            });
          }
        }
        pos += lineText.length + 1;
      }
      cachedHeadingsDoc = doc;
      cachedHeadings = result;
      return result;
    },

    scrollTo(pos: number): void {
      const { view, doc } = getDoc();
      const targetPos = Math.max(0, Math.min(pos, doc.length));
      view.dispatch({
        selection: { anchor: targetPos },
        effects: EditorView.scrollIntoView(targetPos, { y: 'center' }),
      });
    },

    currentHeadingPos(): number | null {
      const { view } = getDoc();
      const head = view.state.selection.main.head;
      const hs = this.headings();
      let current: number | null = null;
      for (const h of hs) {
        if (h.pos <= head) {
          current = h.pos;
        } else {
          break;
        }
      }
      return current;
    },

    linksInDoc(): LinkItem[] {
      const { doc } = getDoc();
      if (cachedLinksDoc === doc) return cachedLinks;
      const links: LinkItem[] = [];
      const regex = /\[\[([^\]\n]+)\]\]/g;
      const iter = doc.iterLines();
      let lineStart = 0;
      while (!iter.next().done) {
        const lineText = iter.value;
        if (lineText.includes('[[')) {
          let match: RegExpExecArray | null;
          while ((match = regex.exec(lineText)) !== null) {
            const from = lineStart + match.index;
            links.push({
              text: match[1],
              from,
              to: from + match[0].length,
            });
          }
        }
        lineStart += lineText.length + 1;
      }
      cachedLinksDoc = doc;
      cachedLinks = links;
      return links;
    },

    goToNoteByTitle(title: string): Promise<void> {
      (typeof optionsSource === 'function' ? optionsSource() : optionsSource.current).onNavigateNote?.(title);
      return Promise.resolve();
    },

    insertCanvasEmbed(canvasId: string, pos?: number): void {
      const { view, doc } = getDoc();
      const atPos = pos ?? view.state.selection.main.head;
      const line = doc.lineAt(atPos);
      const embedLine = `![canvas:${canvasId}](./assets/${canvasId}.excalidraw.json)`;

      let insertText: string;
      let from = atPos;
      let to = atPos;

      if (line.text.trim() === '') {
        from = line.from;
        to = line.to;
        insertText = embedLine;
      } else {
        insertText = `\n${embedLine}\n`;
      }
      view.dispatch({
        changes: { from, to, insert: insertText },
        selection: { anchor: from + insertText.length },
      });
    },
  };
}
