import type { SetupAlarm } from './model';

export const JOURNAL_TABLE_HEADER =
  '| Время | Тип | Метка | Результат | Источник |\n| --- | --- | --- | --- | --- |';

export interface JournalRow {
  time: string; // YYYY-MM-DD HH:mm
  type: 'Будильник' | 'Помодоро';
  label: string;
  result: 'Сделал' | 'Завершено';
  source: 'Obsidian';
}

export interface VaultAdapter {
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<string>;
  create(path: string, content: string): Promise<void>;
  modify(path: string, content: string): Promise<void>;
  ensureFolder(path: string): Promise<void>;
}

export function formatJournalTime(date: Date): string {
  const iso = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

export function getMonthlyJournalPath(folder: string, date: Date): string {
  const cleanFolder = folder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const fileName = `${y}-${m}.md`;
  return cleanFolder ? `${cleanFolder}/${fileName}` : fileName;
}

export function formatJournalRow(row: JournalRow): string {
  return `| ${row.time} | ${row.type} | ${row.label} | ${row.result} | ${row.source} |`;
}

export function removeJournalRowContent(
  content: string,
  alarmLabel: string,
  targetTime: string,
): { updated: string; removed: boolean } {
  const lines = content.split('\n');
  const targetDay = targetTime.slice(0, 10);
  let exactIndex = -1;
  let dayIndex = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('|') || !line.endsWith('|')) continue;
    const parts = line.split('|').map((p) => p.trim());
    if (parts.length >= 6) {
      const [_, time, type, label, result] = parts;
      if (type === 'Будильник' && label === alarmLabel && result === 'Сделал') {
        if (time === targetTime) {
          exactIndex = i;
          break;
        }
        if (time.startsWith(targetDay)) {
          dayIndex = i;
        }
      }
    }
  }

  const removedIndex = exactIndex !== -1 ? exactIndex : dayIndex;
  if (removedIndex === -1) {
    return { updated: content, removed: false };
  }

  lines.splice(removedIndex, 1);
  return { updated: lines.join('\n'), removed: true };
}

export class JournalManager {
  private reportedErrors = new Set<string>();

  constructor(
    private adapter: VaultAdapter,
    private getFolder: () => string,
    private onError?: (err: Error, path: string) => void,
  ) {}

  async append(row: JournalRow, date: Date = new Date()): Promise<boolean> {
    const folder = this.getFolder();
    const filePath = getMonthlyJournalPath(folder, date);
    const rowLine = formatJournalRow(row);

    try {
      const fileExists = await this.adapter.exists(filePath);
      if (!fileExists) {
        await this.adapter.ensureFolder(folder);
        const initialContent = `${JOURNAL_TABLE_HEADER}\n${rowLine}\n`;
        await this.adapter.create(filePath, initialContent);
      } else {
        const existing = await this.adapter.read(filePath);
        const trimmed = existing.trimEnd();
        const updated = trimmed ? `${trimmed}\n${rowLine}\n` : `${JOURNAL_TABLE_HEADER}\n${rowLine}\n`;
        await this.adapter.modify(filePath, updated);
      }
      return true;
    } catch (err) {
      return this.handleFileError(filePath, err);
    }
  }

  async appendSession(durationMinutes: number, date: Date = new Date()): Promise<boolean> {
    const row: JournalRow = {
      time: formatJournalTime(date),
      type: 'Помодоро',
      label: `Фокус ${durationMinutes} мин`,
      result: 'Завершено',
      source: 'Obsidian',
    };
    return this.append(row, date);
  }

  async appendAlarmDone(alarm: SetupAlarm, date: Date = new Date()): Promise<boolean> {
    const row: JournalRow = {
      time: formatJournalTime(date),
      type: 'Будильник',
      label: alarm.label,
      result: 'Сделал',
      source: 'Obsidian',
    };
    return this.append(row, date);
  }

  async removeAlarmDone(
    alarm: SetupAlarm | string,
    dayKeyOrDate: string | Date = new Date(),
    atDate?: Date,
  ): Promise<boolean> {
    const label = typeof alarm === 'string' ? alarm : alarm.label;
    const date = dayKeyOrDate instanceof Date ? dayKeyOrDate : atDate ?? new Date();
    const dayKey = typeof dayKeyOrDate === 'string' ? dayKeyOrDate : formatJournalTime(date).slice(0, 10);
    const folder = this.getFolder();
    const filePath = getMonthlyJournalPath(folder, date);
    const targetTime = `${dayKey} ${formatJournalTime(date).slice(11, 16)}`;

    try {
      const exists = await this.adapter.exists(filePath);
      if (!exists) return false;
      const content = await this.adapter.read(filePath);
      const { updated, removed } = removeJournalRowContent(content, label, targetTime);
      if (!removed) return false;
      await this.adapter.modify(filePath, updated);
      return true;
    } catch (err) {
      return this.handleFileError(filePath, err);
    }
  }

  private handleFileError(filePath: string, err: unknown): false {
    const error = err instanceof Error ? err : new Error(String(err));
    if (!this.reportedErrors.has(filePath)) {
      this.reportedErrors.add(filePath);
      if (this.onError) {
        this.onError(error, filePath);
      }
    }
    return false;
  }
}
