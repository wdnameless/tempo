import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AnnotateOverlay, computeLabelPosition } from '../AnnotateOverlay';

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
}));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: vi.fn(() => ({
    hide: vi.fn(async () => {}),
  })),
}));

describe('AnnotateOverlay', () => {
  it('places centered labels above target and flips below near top edge', () => {
    const mid = computeLabelPosition(500, 500, 1000, 1000, 160, 34);
    expect(mid.below).toBe(false);
    expect(mid.left).toBe(420);
    expect(mid.top).toBe(500 - 22 - 34);

    const topEdge = computeLabelPosition(500, 10, 1000, 1000, 160, 34);
    expect(topEdge.below).toBe(true);
    expect(topEdge.top).toBeGreaterThanOrEqual(8);
  });

  it('clamps labels inside left and right viewport edges', () => {
    const leftEdge = computeLabelPosition(0, 500, 1000, 1000, 160, 34);
    expect(leftEdge.left).toBe(8);

    const rightEdge = computeLabelPosition(1000, 500, 1000, 1000, 160, 34);
    expect(rightEdge.left).toBe(1000 - 160 - 8);
  });

  it('renders click-through root container', () => {
    render(<AnnotateOverlay />);
    const root = screen.getByTestId('live-annotate-overlay');
    expect(root.style.pointerEvents).toBe('none');
  });
});
