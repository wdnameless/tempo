import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ReferencePanel } from '../ReferencePanel';
import * as glossaryService from '../../../services/translateGlossary';

describe('ReferencePanel component', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    vi.spyOn(glossaryService, 'defineTerm').mockResolvedValue({
      wiktionary: '[Noun]\n1. A round fruit grown on an apple tree.',
      wikipedia: 'An apple is a round fruit produced by an apple tree.',
      images: [
        {
          thumb_url: 'https://example.com/apple.jpg',
          page_url: 'https://commons.wikimedia.org/wiki/File:Apple.jpg',
          license: 'CC BY-SA 4.0',
          title: 'Fresh Apple',
        },
      ],
    });

    vi.spyOn(glossaryService, 'lookupGlossary').mockResolvedValue('Яблоко (плод)');
    vi.spyOn(glossaryService, 'getGlossaryConfig').mockReturnValue({
      path: 'glossary.csv',
      term_col: 0,
      def_col: 1,
    });
    vi.spyOn(glossaryService, 'setGlossaryConfig').mockResolvedValue(undefined);
  });

  it('renders search input and tabs', () => {
    render(<ReferencePanel />);
    expect(screen.getByTestId('reference-panel')).toBeDefined();
    expect(screen.getByTestId('reference-term-input')).toBeDefined();
    expect(screen.getByTestId('reference-tab-dict')).toBeDefined();
    expect(screen.getByTestId('reference-tab-wiki')).toBeDefined();
    expect(screen.getByTestId('reference-tab-images')).toBeDefined();
    expect(screen.getByTestId('reference-tab-glossary')).toBeDefined();
  });

  it('triggers lookup automatically when initialTerm is provided', async () => {
    render(<ReferencePanel initialTerm="apple" />);

    await waitFor(() => {
      expect(glossaryService.defineTerm).toHaveBeenCalledWith('apple', 'en');
      expect(glossaryService.lookupGlossary).toHaveBeenCalledWith(
        'apple',
        expect.objectContaining({ path: 'glossary.csv' }),
      );
    });

    // Default tab is 'dict'
    expect(screen.getByTestId('reference-content-dict')).toBeDefined();
    expect(screen.getByText(/A round fruit grown on an apple tree/)).toBeDefined();
  });

  it('switches to wiki tab and renders summary', async () => {
    render(<ReferencePanel initialTerm="apple" />);

    await waitFor(() => {
      expect(glossaryService.defineTerm).toHaveBeenCalled();
    });

    fireEvent.click(screen.getByTestId('reference-tab-wiki'));
    expect(screen.getByTestId('reference-content-wiki')).toBeDefined();
    expect(screen.getByText(/An apple is a round fruit produced by an apple tree/)).toBeDefined();
  });

  it('switches to images tab and opens in-place preview on click', async () => {
    render(<ReferencePanel initialTerm="apple" />);

    await waitFor(() => {
      expect(glossaryService.defineTerm).toHaveBeenCalled();
    });

    fireEvent.click(screen.getByTestId('reference-tab-images'));
    expect(screen.getByTestId('reference-content-images')).toBeDefined();

    const imgCard = screen.getByTestId('reference-image-card-0');
    expect(imgCard).toBeDefined();

    // Click image card to open enlarged in-place preview
    fireEvent.click(imgCard);
    expect(screen.getByTestId('reference-image-preview')).toBeDefined();
    expect(screen.getByText('CC BY-SA 4.0')).toBeDefined();
  });

  it('switches to glossary tab, displays offline match and config form', async () => {
    render(<ReferencePanel initialTerm="apple" />);

    await waitFor(() => {
      expect(screen.getByTestId('reference-content-dict')).toBeDefined();
      expect(glossaryService.lookupGlossary).toHaveBeenCalled();
    });
    fireEvent.click(screen.getByTestId('reference-tab-glossary'));
    expect(screen.getByTestId('reference-content-glossary')).toBeDefined();
    expect(screen.getByText('Яблоко (плод)')).toBeDefined();

    // Toggle settings form
    fireEvent.click(screen.getByTestId('glossary-toggle-settings'));
    expect(screen.getByTestId('glossary-settings-form')).toBeDefined();

    // Change path and save
    const pathInput = screen.getByTestId('glossary-path-input');
    fireEvent.change(pathInput, { target: { value: 'custom.csv' } });
    fireEvent.click(screen.getByTestId('glossary-save-btn'));

    await waitFor(() => {
      expect(glossaryService.setGlossaryConfig).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'custom.csv' }),
      );
    });
  });
});
