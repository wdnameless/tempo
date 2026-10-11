import type { SlashMenuItem } from './types';
import { I18nService } from '../../../services/i18n';

export function getSlashMenuItems(notePath?: string | null): SlashMenuItem[] {
  const t = I18nService.t();
  return [
    {
      kind: 'h1',
      title: t.notes_editor_slash_h1,
      description: '# Heading 1',
    },
    {
      kind: 'h2',
      title: t.notes_editor_slash_h2,
      description: '## Heading 2',
    },
    {
      kind: 'h3',
      title: t.notes_editor_slash_h3,
      description: '### Heading 3',
    },
    {
      kind: 'bullet',
      title: t.notes_editor_slash_bullet,
      description: '- Bullet item',
    },
    {
      kind: 'ordered',
      title: t.notes_editor_slash_ordered,
      description: '1. Numbered item',
    },
    {
      kind: 'task',
      title: t.notes_editor_slash_task,
      description: '- [ ] To-do item',
    },
    {
      kind: 'quote',
      title: t.notes_editor_slash_quote,
      description: '> Quote block',
    },
    {
      kind: 'code',
      title: t.notes_editor_slash_code,
      description: '``` Code block',
    },
    {
      kind: 'hr',
      title: t.notes_editor_slash_hr,
      description: '--- Divider',
    },
    {
      kind: 'table3x3',
      title: t.notes_editor_slash_table3x3,
      description: '3×3 Table',
    },
    {
      kind: 'canvas',
      title: t.notes_editor_slash_canvas,
      description: 'Excalidraw canvas embed',
      disabled: !notePath,
      tooltip: !notePath ? t.notes_editor_slash_canvas_tooltip : undefined,
    },
  ];
}

export function filterSlashItems(items: SlashMenuItem[], query: string): SlashMenuItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  return items.filter(
    (item) =>
      item.kind.toLowerCase().includes(q) ||
      item.title.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q)
  );
}
