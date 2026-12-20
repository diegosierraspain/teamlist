import type { CurrencyCode } from '../types';

// TS ES2022 lib narrows useGrouping to boolean; runtime ES Intl supports 'always'.
const GROUP_ALWAYS = 'always' as unknown as boolean;

const CURRENCY_CONFIG: Record<CurrencyCode, { locale: string; symbol: string }> = {
  EUR: { locale: 'es-ES', symbol: '€' },
  USD: { locale: 'en-US', symbol: '$' },
  GBP: { locale: 'en-GB', symbol: '£' },
};

export function fmtNumber(num: number, decimals = 2): string {
  const safe = Number.isFinite(num) ? num : 0;
  return new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: GROUP_ALWAYS,
  }).format(safe);
}

export function fmtMoney(num: number, currency: CurrencyCode, decimals = 2): string {
  const safe = Number.isFinite(num) ? num : 0;
  const cfg = CURRENCY_CONFIG[currency];
  return new Intl.NumberFormat(cfg.locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: GROUP_ALWAYS,
  }).format(safe);
}

export function fmtSignedMoney(num: number, currency: CurrencyCode): string {
  const prefix = num > 0 ? '+' : '';
  return `${prefix}${fmtMoney(num, currency)}`;
}

export function fmtDateShort(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) return isoDate;
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  if (Number.isNaN(dt.getTime())) return isoDate;
  return new Intl.DateTimeFormat('es-ES', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(dt);
}

export function currencySymbol(currency: CurrencyCode): string {
  return CURRENCY_CONFIG[currency].symbol;
}
