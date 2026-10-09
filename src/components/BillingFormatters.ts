export function formatMoneyCents(amountCents: number, currency: string, lang: 'ru' | 'en'): string {
  const amount = amountCents / 100;
  const locale = lang === 'ru' ? 'ru-RU' : 'en-US';
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: currency.toUpperCase(),
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

export function formatLocaleDate(
  iso: string | undefined,
  lang: 'ru' | 'en',
  options?: Intl.DateTimeFormatOptions
): string {
  if (!iso) return '';
  const locale = lang === 'ru' ? 'ru-RU' : 'en-US';
  try {
    const d = new Date(iso);
    return new Intl.DateTimeFormat(locale, options || { year: 'numeric', month: 'long', day: 'numeric' }).format(d);
  } catch {
    return iso;
  }
}
