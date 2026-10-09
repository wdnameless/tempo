import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BillingTimesheet } from '../BillingTimesheet';
import { BillingInvoiceView } from '../BillingInvoiceView';
import { BillingLemonStatus } from '../BillingLemonStatus';
import { BillingSection } from '../BillingSection';
import { I18nService } from '../../services/i18n';
import * as billingService from '../../services/billing';
import type { LineItem, InvoiceDraft } from '../../services/billing';

vi.mock('../../services/billing', () => ({
  weekTimesheet: vi.fn(),
  invoiceFromWeek: vi.fn(),
  markInvoiced: vi.fn(),
  addTimeEntry: vi.fn(),
  updateTimeEntry: vi.fn(),
  deleteTimeEntry: vi.fn(),
  setEntryBillable: vi.fn(),
  lemonConfigured: vi.fn(),
  lemonStatusText: vi.fn(),
  createPaymentLink: vi.fn(),
  setLemonApiKey: vi.fn(),
  getLemonApiKey: vi.fn(),
  LEMON_SQUEEZY_KEY_PREF: 'billing.lemonSqueezyApiKey',
  DEFAULT_PAYMENT_URL_PREF: 'billing.defaultPaymentUrl',
}));

describe('Billing UI Suite (Tasks U1–U4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    I18nService.setLang('ru');
    vi.mocked(billingService.lemonConfigured).mockResolvedValue(false);
    vi.mocked(billingService.lemonStatusText).mockReturnValue('not-configured');
    vi.mocked(billingService.getLemonApiKey).mockReturnValue('');
  });

  describe('U1: Weekly timesheet & Billable toggle', () => {
    const mockItems: LineItem[] = [
      {
        entryId: 'e1',
        projectId: 'p1',
        projectName: 'Website redesign',
        date: '2026-10-06T10:00:00Z',
        hours: 2.5,
        rateCents: 10000,
        amountCents: 25000,
        billable: true,
        note: 'Mockup design',
      },
      {
        entryId: 'e2',
        projectId: 'p1',
        projectName: 'Website redesign',
        date: '2026-10-07T12:00:00Z',
        hours: 1.5,
        rateCents: 10000,
        amountCents: 15000,
        billable: true,
        note: 'Review feedback',
      },
    ];

    it('renders weekly timesheet entries and initial totals', async () => {
      vi.mocked(billingService.weekTimesheet).mockResolvedValue(mockItems);

      render(<BillingTimesheet currency="EUR" />);

      await waitFor(() => {
        expect(screen.getAllByText('Website redesign').length).toBe(2);
      });

      expect(screen.getByTestId('timesheet-total-hours').textContent).toBe('4.00');
      expect(screen.getByTestId('timesheet-billable-hours').textContent).toBe('4.00');
      // 400.00 EUR formatted in RU locale
      expect(screen.getByTestId('timesheet-total-amount').textContent).toContain('400');
    });

    it('billable toggle recomputes totals immediately', async () => {
      vi.mocked(billingService.weekTimesheet).mockResolvedValue([...mockItems]);
      vi.mocked(billingService.setEntryBillable).mockResolvedValue();

      render(<BillingTimesheet currency="EUR" />);

      await waitFor(() => {
        expect(screen.getByText('Mockup design')).toBeDefined();
      });

      // Initially billable hours = 4.00, amount = 400.00 EUR (250 + 150)
      expect(screen.getByTestId('timesheet-billable-hours').textContent).toBe('4.00');
      expect(screen.getByTestId('timesheet-total-amount').textContent).toContain('400');

      // Find toggles: there are 2 rows
      const switches = screen.getAllByRole('switch');
      expect(switches.length).toBe(2);

      // Toggle first item (2.5h, 250.00 EUR) to non-billable
      fireEvent.click(switches[0]);

      // setEntryBillable called with e1, false
      expect(billingService.setEntryBillable).toHaveBeenCalledWith('e1', false);

      // Totals recompute immediately: total hours stays 4.00, billable hours becomes 1.50, amount becomes 150.00 EUR
      await waitFor(() => {
        expect(screen.getByTestId('timesheet-billable-hours').textContent).toBe('1.50');
      });
      expect(screen.getByTestId('timesheet-total-hours').textContent).toBe('4.00');
      expect(screen.getByTestId('timesheet-total-amount').textContent).toContain('150');

      // Toggle it back to billable
      fireEvent.click(switches[0]);
      expect(billingService.setEntryBillable).toHaveBeenCalledWith('e1', true);

      await waitFor(() => {
        expect(screen.getByTestId('timesheet-billable-hours').textContent).toBe('4.00');
      });
      expect(screen.getByTestId('timesheet-total-amount').textContent).toContain('400');
    });

    it('allows deleting an entry and recomputing totals', async () => {
      vi.mocked(billingService.weekTimesheet).mockResolvedValue([...mockItems]);
      vi.mocked(billingService.deleteTimeEntry).mockResolvedValue();
      vi.spyOn(window, 'confirm').mockReturnValue(true);

      render(<BillingTimesheet currency="EUR" />);

      await waitFor(() => {
        expect(screen.getByText('Mockup design')).toBeDefined();
      });

      const deleteButtons = screen.getAllByTestId('entry-delete-button');
      fireEvent.click(deleteButtons[0]);

      expect(billingService.deleteTimeEntry).toHaveBeenCalledWith('e1');

      await waitFor(() => {
        expect(screen.queryByText('Mockup design')).toBeNull();
      });

      expect(screen.getByTestId('timesheet-billable-hours').textContent).toBe('1.50');
      expect(screen.getByTestId('timesheet-total-amount').textContent).toContain('150');
    });
  });

  describe('U2: Invoice view & language leak prevention', () => {
    const mockDraft: InvoiceDraft = {
      lines: [
        {
          entryId: 'e1',
          projectId: 'p1',
          projectName: 'Acme Site',
          clientName: 'Acme Corp',
          date: '2026-10-06T10:00:00Z',
          hours: 5,
          rateCents: 10000,
          amountCents: 50000,
          billable: true,
          note: 'Full redesign',
        },
      ],
      totalCents: 50000,
      currency: 'EUR',
      paymentUrl: 'https://pay.custom.com/inv-1',
      lang: 'ru',
      invoiceRef: 'INV-20261006-01',
      range: {
        startISO: '2026-10-05T00:00:00Z',
        endISO: '2026-10-11T23:59:59Z',
      },
    };

    it('invoice renders RU template without language leak', async () => {
      render(<BillingInvoiceView draft={mockDraft} initialLang="ru" onClose={vi.fn()} />);

      // RU headings & labels present
      expect(screen.getByTestId('invoice-header-title').textContent).toBe('СЧЁТ НА ОПЛАТУ');
      expect(screen.getByTestId('invoice-ref-text').textContent).toContain('Счёт №');
      expect(screen.getByText('Плательщик')).toBeDefined();
      expect(screen.getByText('Исполнитель')).toBeDefined();
      expect(screen.getByText('Итого к оплате:')).toBeDefined();
      expect(screen.getByText('Печать / PDF')).toBeDefined();
      expect(screen.getByText('Пометить как выставленный')).toBeDefined();
      expect(screen.getByText('Оплатить по ссылке:')).toBeDefined();

      // Ensure NO English leaks in headers
      expect(screen.queryByText('INVOICE')).toBeNull();
      expect(screen.queryByText('Invoice #')).toBeNull();
      expect(screen.queryByText('Billed To')).toBeNull();
      expect(screen.queryByText('Total Due:')).toBeNull();
    });

    it('invoice renders EN template without language leak', async () => {
      render(<BillingInvoiceView draft={mockDraft} initialLang="en" onClose={vi.fn()} />);

      // EN headings & labels present
      expect(screen.getByTestId('invoice-header-title').textContent).toBe('INVOICE');
      expect(screen.getByTestId('invoice-ref-text').textContent).toContain('Invoice #');
      expect(screen.getByText('Billed To')).toBeDefined();
      expect(screen.getByText('From')).toBeDefined();
      expect(screen.getByText('Total Due:')).toBeDefined();
      expect(screen.getByText('Print / PDF')).toBeDefined();
      expect(screen.getByText('Mark as invoiced')).toBeDefined();
      expect(screen.getByText('Pay via link:')).toBeDefined();

      // Ensure NO Russian leaks in headers
      expect(screen.queryByText('СЧЁТ НА ОПЛАТУ')).toBeNull();
      expect(screen.queryByText('Счёт №')).toBeNull();
      expect(screen.queryByText('Плательщик')).toBeNull();
      expect(screen.queryByText('Итого к оплате:')).toBeNull();
    });

    it('switches between RU and EN cleanly at runtime', async () => {
      render(<BillingInvoiceView draft={mockDraft} initialLang="ru" onClose={vi.fn()} />);

      expect(screen.getByTestId('invoice-header-title').textContent).toBe('СЧЁТ НА ОПЛАТУ');

      // Click EN button
      fireEvent.click(screen.getByTestId('invoice-lang-en'));

      expect(screen.getByTestId('invoice-header-title').textContent).toBe('INVOICE');
      expect(screen.queryByText('СЧЁТ НА ОПЛАТУ')).toBeNull();

      // Click RU button
      fireEvent.click(screen.getByTestId('invoice-lang-ru'));

      expect(screen.getByTestId('invoice-header-title').textContent).toBe('СЧЁТ НА ОПЛАТУ');
      expect(screen.queryByText('INVOICE')).toBeNull();
    });

    it('triggers window.print when print button is clicked', () => {
      const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
      render(<BillingInvoiceView draft={mockDraft} onClose={vi.fn()} />);

      fireEvent.click(screen.getByTestId('invoice-print-button'));
      expect(printSpy).toHaveBeenCalled();
    });

    it('marks entries as invoiced when button is clicked', async () => {
      vi.mocked(billingService.markInvoiced).mockResolvedValue();
      const onInvoicedMock = vi.fn();

      render(
        <BillingInvoiceView
          draft={mockDraft}
          onClose={vi.fn()}
          onInvoiced={onInvoicedMock}
        />
      );

      fireEvent.click(screen.getByTestId('invoice-mark-invoiced-button'));

      await waitFor(() => {
        expect(billingService.markInvoiced).toHaveBeenCalledWith(
          ['e1'],
          mockDraft.invoiceRef
        );
      });
      expect(onInvoicedMock).toHaveBeenCalledWith(mockDraft.invoiceRef);
      expect(screen.getByTestId('invoice-marked-notice')).toBeDefined();
    });
  });

  describe('U3: Lemon Squeezy status & key configuration', () => {
    it('not-configured state renders and no Lemon call is attempted', async () => {
      vi.mocked(billingService.lemonConfigured).mockResolvedValue(false);
      vi.mocked(billingService.lemonStatusText).mockReturnValue('not-configured');

      render(<BillingLemonStatus />);

      await waitFor(() => {
        expect(screen.getByTestId('lemon-status-badge').textContent).toContain('не настроен');
      });

      expect(screen.getByTestId('lemon-status-text').textContent).toContain('not-configured');

      // Verify createPaymentLink was NOT called
      expect(billingService.createPaymentLink).not.toHaveBeenCalled();
    });

    it('hand-pasted link field always works and reflects input', async () => {
      const onUrlChange = vi.fn();
      render(<BillingLemonStatus onPaymentUrlChange={onUrlChange} />);

      const input = screen.getByTestId('billing-payment-url-input');
      fireEvent.change(input, { target: { value: 'https://custom-link.test/pay' } });

      expect(onUrlChange).toHaveBeenCalledWith('https://custom-link.test/pay');

      await waitFor(() => {
        const link = screen.getByTestId('billing-payment-link-anchor');
        expect(link.getAttribute('href')).toBe('https://custom-link.test/pay');
      });
    });

    it('saves Lemon Squeezy API key and payment URL', async () => {
      vi.mocked(billingService.setLemonApiKey).mockResolvedValue();
      vi.mocked(billingService.lemonConfigured).mockResolvedValue(true);
      vi.mocked(billingService.lemonStatusText).mockReturnValue('configured');

      render(<BillingLemonStatus />);

      const keyInput = screen.getByTestId('lemon-api-key-input');
      fireEvent.change(keyInput, { target: { value: 'lemon_test_key_123' } });

      fireEvent.click(screen.getByTestId('lemon-save-button'));

      await waitFor(() => {
        expect(billingService.setLemonApiKey).toHaveBeenCalledWith('lemon_test_key_123');
      });

      await waitFor(() => {
        expect(screen.getByTestId('lemon-saved-notice')).toBeDefined();
      });
    });
  });

  describe('Integration: «Generate from this week» flows draft → view', () => {
    const mockItems: LineItem[] = [
      {
        entryId: 'e1',
        projectId: 'p1',
        projectName: 'Mobile App',
        date: '2026-10-08T10:00:00Z',
        hours: 3.0,
        rateCents: 8000,
        amountCents: 24000,
        billable: true,
      },
    ];

    const mockGeneratedDraft: InvoiceDraft = {
      lines: mockItems,
      totalCents: 24000,
      currency: 'EUR',
      paymentUrl: null,
      lang: 'ru',
      invoiceRef: 'INV-20261008-01',
    };

    it('«Generate from this week» flows draft into InvoiceView', async () => {
      vi.mocked(billingService.weekTimesheet).mockResolvedValue(mockItems);
      vi.mocked(billingService.invoiceFromWeek).mockResolvedValue(mockGeneratedDraft);

      render(<BillingSection />);

      await waitFor(() => {
        expect(screen.getByText('Mobile App')).toBeDefined();
      });

      // Initially invoice view is not open
      expect(screen.queryByTestId('billing-invoice-view')).toBeNull();

      // Click generate invoice button
      const generateBtn = screen.getByTestId('billing-generate-invoice-button');
      fireEvent.click(generateBtn);

      // Verify invoiceFromWeek called
      await waitFor(() => {
        expect(billingService.invoiceFromWeek).toHaveBeenCalled();
      });

      // Verify invoice modal is opened
      await waitFor(() => {
        expect(screen.getByTestId('billing-invoice-view')).toBeDefined();
      });

      expect(screen.getByTestId('invoice-total-due').textContent).toContain('240');

      // Close invoice modal
      fireEvent.click(screen.getByTestId('invoice-close-button'));

      await waitFor(() => {
        expect(screen.queryByTestId('billing-invoice-view')).toBeNull();
      });
    });
  });
});
