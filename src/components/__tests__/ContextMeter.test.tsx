import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { ContextMeter } from '../ContextMeter';
import { buildContextSnapshot } from '../../services/contextMeter';

describe('ContextMeter', () => {
  it('renders normal estimated usage with percentage, token ratio, and aria meter attrs', () => {
    const usage = buildContextSnapshot(18_400, 128_000, 'estimated');
    render(<ContextMeter usage={usage} testId="test-meter" />);

    const meter = screen.getByTestId('test-meter');
    expect(meter.getAttribute('role')).toBe('meter');
    expect(meter.getAttribute('data-level')).toBe('normal');
    expect(meter.getAttribute('data-source')).toBe('estimated');
    expect(meter.getAttribute('aria-valuenow')).toBe('14');
    expect(screen.getByTestId('test-meter-percent').textContent).toBe('14%');
    expect(screen.getByTestId('test-meter-tokens').textContent).toBe('~18.4k/128k');
  });

  it('switches to warning and critical states for exact high usage', () => {
    const warn = buildContextSnapshot(96_000, 128_000, 'exact');
    const { rerender } = render(<ContextMeter usage={warn} testId="live-meter" />);
    expect(screen.getByTestId('live-meter').getAttribute('data-level')).toBe('warning');
    expect(screen.getByTestId('live-meter-tokens').textContent).toBe('96.0k/128k');

    const crit = buildContextSnapshot(122_000, 128_000, 'exact');
    rerender(<ContextMeter usage={crit} testId="live-meter" />);
    expect(screen.getByTestId('live-meter').getAttribute('data-level')).toBe('critical');
    expect(screen.getByTestId('live-meter-percent').textContent).toBe('95%');
  });
});
