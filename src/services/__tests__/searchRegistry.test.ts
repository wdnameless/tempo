import { describe, it, expect, afterEach } from 'vitest';
import { installSearchRegistry } from '../searchRegistry';
import { listSearchSources } from '../search';

describe('searchRegistry', () => {
  let uninstall: (() => void) | null = null;
  afterEach(() => {
    uninstall?.();
    uninstall = null;
  });

  it('registers retained sources only: no task/list/calendar routes', () => {
    uninstall = installSearchRegistry();
    const kinds = listSearchSources().map((s) => s.kind);
    expect(kinds).toEqual(expect.arrayContaining(['alarm', 'session', 'note', 'recording']));
    expect(kinds).not.toContain('task');
    expect(kinds).not.toContain('list');
    expect(kinds).not.toContain('calendar');
  });

  it('removed-source hits cannot be opened because they are never registered', () => {
    uninstall = installSearchRegistry();
    const labels = listSearchSources().map((s) => s.labelKey);
    expect(labels).not.toContain('tabTasks');
    expect(labels).not.toContain('navLists');
  });
});
