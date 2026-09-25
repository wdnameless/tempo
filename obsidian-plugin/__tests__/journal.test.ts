import { describe, expect, it } from 'vitest';
import type { SetupAlarm } from '../src/model';
import {
  formatJournalRow,
  formatJournalTime,
  getMonthlyJournalPath,
  JOURNAL_TABLE_HEADER,
  JournalManager,
  removeJournalRowContent,
  type VaultAdapter,
} from '../src/journal';

class InMemoryVaultAdapter implements VaultAdapter {
  files: Map<string, string> = new Map();
  folders: Set<string> = new Set();
  failOnPath?: string;

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  async read(path: string): Promise<string> {
    if (this.failOnPath && path.includes(this.failOnPath)) {
      throw new Error(`Disk error reading ${path}`);
    }
    return this.files.get(path) ?? '';
  }

  async create(path: string, content: string): Promise<void> {
    if (this.failOnPath && path.includes(this.failOnPath)) {
      throw new Error(`Disk error writing ${path}`);
    }
    this.files.set(path, content);
  }

  async modify(path: string, content: string): Promise<void> {
    if (this.failOnPath && path.includes(this.failOnPath)) {
      throw new Error(`Disk error modifying ${path}`);
    }
    this.files.set(path, content);
  }

  async ensureFolder(folder: string): Promise<void> {
    this.folders.add(folder);
  }
}

describe('journal formatting and manager', () => {
  const dummyAlarm: SetupAlarm = {
    id: 'a1',
    label: 'Сет на стуле (Пресс и кор)',
    time: '11:15',
    repeat: 'daily',
    days: [],
    date: null,
    intervalMinutes: null,
    windowStart: null,
    windowEnd: null,
    enabled: true,
    sound: 'beep',
    voicePrompt: null,
    note: null,
  };

  it('generates the correct monthly file path and formatted row', () => {
    const testDate = new Date(2026, 8, 25, 11, 15);
    const path = getMonthlyJournalPath('Journal/Tempo', testDate);
    expect(path).toBe('Journal/Tempo/2026-09.md');

    const row = formatJournalRow({
      time: formatJournalTime(testDate),
      type: 'Будильник',
      label: 'Сет на стуле (Пресс и кор)',
      result: 'Сделал',
      source: 'Obsidian',
    });

    expect(row).toBe(
      '| 2026-09-25 11:15 | Будильник | Сет на стуле (Пресс и кор) | Сделал | Obsidian |',
    );
  });

  it('creates monthly table header on demand for new files', async () => {
    const adapter = new InMemoryVaultAdapter();
    const manager = new JournalManager(adapter, () => 'Journal/Tempo');

    const testDate = new Date(2026, 8, 25, 11, 40);
    const ok = await manager.appendSession(50, testDate);
    expect(ok).toBe(true);

    const content = adapter.files.get('Journal/Tempo/2026-09.md');
    expect(content).toBeDefined();
    expect(content).toContain(JOURNAL_TABLE_HEADER);
    expect(content).toContain(
      '| 2026-09-25 11:40 | Помодоро | Фокус 50 мин | Завершено | Obsidian |',
    );
  });

  it('appends subsequent rows to existing monthly table', async () => {
    const adapter = new InMemoryVaultAdapter();
    const manager = new JournalManager(adapter, () => 'Journal/Tempo');

    const date1 = new Date(2026, 8, 25, 11, 15);
    const date2 = new Date(2026, 8, 25, 11, 40);

    await manager.appendAlarmDone(dummyAlarm, date1);
    await manager.appendSession(50, date2);

    const content = adapter.files.get('Journal/Tempo/2026-09.md')!;
    const lines = content.trim().split('\n');

    // Header has 2 lines (| ... | and | --- |) + 2 data rows = 4 lines total
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe('| Время | Тип | Метка | Результат | Источник |');
    expect(lines[1]).toBe('| --- | --- | --- | --- | --- |');
    expect(lines[2]).toBe(
      '| 2026-09-25 11:15 | Будильник | Сет на стуле (Пресс и кор) | Сделал | Obsidian |',
    );
    expect(lines[3]).toBe(
      '| 2026-09-25 11:40 | Помодоро | Фокус 50 мин | Завершено | Obsidian |',
    );
  });

  it('reports write failure once without retrying in a loop', async () => {
    const adapter = new InMemoryVaultAdapter();
    adapter.failOnPath = '2026-09.md';

    const errors: { err: Error; path: string }[] = [];
    const manager = new JournalManager(
      adapter,
      () => 'Journal/Tempo',
      (err, path) => errors.push({ err, path }),
    );

    const date = new Date(2026, 8, 25, 12, 0);

    // Call append twice on failing file
    const res1 = await manager.appendSession(25, date);
    const res2 = await manager.appendSession(30, date);

    expect(res1).toBe(false);
    expect(res2).toBe(false);

    // Error reported exactly once!
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe('Journal/Tempo/2026-09.md');
    expect(errors[0].err.message).toContain('Disk error');
  });

  it('removes an alarm row and preserves other rows', async () => {
    const adapter = new InMemoryVaultAdapter();
    const manager = new JournalManager(adapter, () => 'Journal/Tempo');

    const date1 = new Date(2026, 8, 25, 11, 15);
    const date2 = new Date(2026, 8, 25, 11, 40);

    await manager.appendAlarmDone(dummyAlarm, date1);
    await manager.appendSession(50, date2);

    // Remove dummyAlarm at date1
    const removed = await manager.removeAlarmDone(dummyAlarm, date1);
    expect(removed).toBe(true);

    const content = adapter.files.get('Journal/Tempo/2026-09.md')!;
    const lines = content.trim().split('\n');
    expect(lines).toHaveLength(3); // Header (2 lines) + 1 session row
    expect(content).not.toContain('Сет на стуле (Пресс и кор)');
    expect(content).toContain('Помодоро');

    // Second remove for the same alarm returns false (no such row)
    const removedAgain = await manager.removeAlarmDone(dummyAlarm, date1);
    expect(removedAgain).toBe(false);
  });

  it('removes exactly the marked row and leaves the rest of the file intact', () => {
    // The row-removal logic is pure and adapter-free; the vault is reached through
    // JournalManager, so this is the layer that must be provable without a disk.
    const content = `${JOURNAL_TABLE_HEADER}\n| 2026-09-25 11:15 | Будильник | Сет на стуле | Сделал | Obsidian |\n| 2026-09-25 12:00 | Помодоро | Фокус 25 мин | Завершено | Obsidian |\n`;

    const first = removeJournalRowContent(content, 'Сет на стуле', '2026-09-25 11:15');
    expect(first.removed).toBe(true);
    expect(first.updated).not.toContain('Сет на стуле');
    expect(first.updated).toContain('Помодоро');

    // Removing it again finds nothing: absence is not an error.
    const second = removeJournalRowContent(first.updated, 'Сет на стуле', '2026-09-25 11:15');
    expect(second.removed).toBe(false);
    expect(second.updated).toBe(first.updated);
  });

  it('never removes a row of another alarm or another day', () => {
    const content = `${JOURNAL_TABLE_HEADER}\n| 2026-09-25 11:15 | Будильник | Сет на стуле | Сделал | Obsidian |\n| 2026-09-24 11:15 | Будильник | Сет на стуле | Сделал | Obsidian |\n| 2026-09-25 11:15 | Будильник | Прогулка | Сделал | Obsidian |\n`;

    // Same day, different alarm.
    const otherAlarm = removeJournalRowContent(content, 'Не существует', '2026-09-25 11:15');
    expect(otherAlarm.removed).toBe(false);
    expect(otherAlarm.updated).toBe(content);

    // The row for the previous day survives a removal targeting today.
    const today = removeJournalRowContent(content, 'Сет на стуле', '2026-09-25 11:15');
    expect(today.removed).toBe(true);
    expect(today.updated).toContain('2026-09-24 11:15');
    expect(today.updated).toContain('Прогулка');
  });
});
