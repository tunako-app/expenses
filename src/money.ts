import { cents, lastDayOf, nextPeriod, periodOf } from './util';

export interface Cap {
  amount: number;
  unit: 'expense' | 'night' | 'guest' | 'day';
}

export interface Reimbursement {
  day: number | 'last';
  monthsAfter: number;
}

/** Tax contained in a gross amount: 28,50 at 10 % holds 2,59 of VAT. */
export function taxIn(gross: number, ratePercent: number): number {
  return cents((gross * ratePercent) / (100 + ratePercent));
}

/** The planned reimbursement day of a report approved on `approvedOn`: the calendar of the settings. */
export function plannedReimbursement(approvedOn: string, cal: Reimbursement): string {
  const period = nextPeriod(periodOf(approvedOn), cal.monthsAfter);
  if (cal.day === 'last') return lastDayOf(period);
  return `${period}-${String(cal.day).padStart(2, '0')}`;
}

/**
 * How much a line goes over its cap, in the base currency; 0 when it does not. A cap per night or per guest
 * counts the units the employee gave (one when none): 96 € for one night at 110 € is fine, 250 € is not.
 */
export function capExcess(cap: Cap | null, amountBase: number, units: number | null): number {
  if (!cap) return 0;
  const count = cap.unit === 'expense' ? 1 : Math.max(1, units ?? 1);
  return Math.max(0, cents(amountBase - cap.amount * count));
}

/** The merchant as the duplicate search compares it: no case, no accent, no punctuation, one space. */
export function normMerchant(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** `1234.5` as `1 234,50 €`, the French way the screens and mails write money. */
export function euros(amount: number, currency = 'EUR'): string {
  const sym = currency === 'EUR' ? '€' : currency;
  return `${new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount)} ${sym}`;
}
