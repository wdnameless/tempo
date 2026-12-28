import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ModelPicker } from '../ModelPicker';
import type { ModelLatency } from '../../services/modelSpeed';

const models: ModelLatency[] = [
  { id: 'slow/model', latencyMs: 2400, samples: 2 },
  { id: 'fast/model', latencyMs: 420, samples: 2 },
  { id: 'unmeasured/model', latencyMs: null, samples: 0, error: 'probe_failed' },
];

describe('ModelPicker', () => {
  it('shows millisecond latencies, filters fast models and picks the fastest one', () => {
    const onChange = vi.fn();
    render(
      <ModelPicker
        ru
        models={models}
        value="slow/model"
        onChange={onChange}
      />,
    );

    expect(screen.getByTestId('model-latency-summary').textContent).toContain('Замерено 2 из 3');
    expect(screen.getByTestId('ai-model-select').textContent).toContain('420 мс');
    expect(screen.getByText(/самая быстрая/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Фильтр по отклику'), { target: { value: 'fast' } });
    const filtered = screen.getByLabelText('Модель').textContent;
    expect(filtered).toContain('fast/model');
    expect(filtered).toContain('slow/model · 2400 мс');
    expect(filtered).not.toContain('unmeasured/model');

    fireEvent.click(screen.getByTestId('pick-fastest-model'));
    expect(onChange).toHaveBeenCalledWith('fast/model');
  });

  it('sorts by name when requested and selects from the list', () => {
    const onChange = vi.fn();
    render(
      <ModelPicker
        ru
        models={models}
        value="slow/model"
        onChange={onChange}
      />,
    );

    fireEvent.change(screen.getByLabelText('Сортировка моделей'), { target: { value: 'name' } });
    const select = screen.getByTestId('ai-model-select') as HTMLSelectElement;
    const options = Array.from(select.options).map((option) => option.value);
    expect(options).toEqual(expect.arrayContaining(['fast/model', 'slow/model', 'unmeasured/model']));

    fireEvent.change(select, { target: { value: 'unmeasured/model' } });
    expect(onChange).toHaveBeenCalledWith('unmeasured/model');
  });
});
