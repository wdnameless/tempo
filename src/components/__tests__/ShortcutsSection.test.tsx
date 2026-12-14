import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { ShortcutsSection } from '../ShortcutsSection';
import { clearShortcuts, registerDefaultShortcuts, registerShortcut, isMacPlatform } from '../../services/shortcuts';

describe('ShortcutsSection component', () => {
  beforeEach(() => {
    clearShortcuts();
  });

  it('renders section title and empty container when no shortcuts are registered', () => {
    render(<ShortcutsSection />);
    expect(screen.getByText('Горячие клавиши')).toBeTruthy();
  });

  it('renders registered shortcuts dynamically from registry', () => {
    registerShortcut({
      id: 'custom-one',
      keys: ['⌘', 'K'],
      scope: 'app',
      group: 'general',
      description: 'Test Custom Spotlight',
      run: () => {},
    });

    render(<ShortcutsSection />);
    expect(screen.getByText('Test Custom Spotlight')).toBeTruthy();
    expect(screen.getByText(isMacPlatform() ? '⌘' : 'Ctrl')).toBeTruthy();
    expect(screen.getAllByText('K').length).toBeGreaterThanOrEqual(1);
  });

  it('renders default shortcuts with translations and groups', () => {
    registerDefaultShortcuts();

    render(<ShortcutsSection />);
    const cmdKeys = screen.getAllByText(isMacPlatform() ? '⌘' : 'Ctrl');
    expect(cmdKeys.length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('K').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Быстрый поиск (Spotlight)')).toBeTruthy();
    expect(screen.getByText('Открыть заметки')).toBeTruthy();
  });
});
