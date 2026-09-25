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
      const error = err instanceof Error ? err : new Error(String(err));
      // Report write failures once per file path, no retry loop
      if (!this.reportedErrors.has(filePath)) {
        this.reportedErrors.add(filePath);
        if (this.onError) {
          this.onError(error, filePath);
        }
      }
      return false;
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
}
