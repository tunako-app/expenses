import { describe, expect, it } from 'vitest';
import { capExcess, normMerchant, plannedReimbursement, taxIn } from './money';
import { lastDayOf, nextPeriod } from './util';

describe('money', () => {
  it('finds the VAT in a gross amount', () => {
    expect(taxIn(28.5, 10)).toBe(2.59);
    expect(taxIn(100, 20)).toBe(16.67);
    expect(taxIn(50, 0)).toBe(0);
  });

  it('plans the reimbursement the month after the approval, on the day of the calendar', () => {
    expect(plannedReimbursement('2026-11-30', { day: 15, monthsAfter: 1 })).toBe('2026-12-15');
    expect(plannedReimbursement('2026-12-02', { day: 15, monthsAfter: 1 })).toBe('2027-01-15');
    expect(plannedReimbursement('2026-12-02', { day: 'last', monthsAfter: 0 })).toBe('2026-12-31');
    expect(plannedReimbursement('2026-01-20', { day: 'last', monthsAfter: 1 })).toBe('2026-02-28');
  });

  it('measures a cap excess by unit', () => {
    expect(capExcess({ amount: 25, unit: 'expense' }, 28.5, null)).toBe(3.5);
    expect(capExcess({ amount: 110, unit: 'night' }, 96, 1)).toBe(0);
    expect(capExcess({ amount: 110, unit: 'night' }, 250, 2)).toBe(30);
    expect(capExcess({ amount: 40, unit: 'guest' }, 64, 2)).toBe(0);
    expect(capExcess(null, 999, null)).toBe(0);
  });

  it('normalises a merchant', () => {
    expect(normMerchant("Hôtel d'Angleterre,  Grenoble")).toBe('hotel d angleterre grenoble');
    expect(normMerchant('LE BISTROT DE LA GARE')).toBe(normMerchant('Le Bistrot de la gare'));
  });

  it('counts months across a year end', () => {
    expect(nextPeriod('2026-12')).toBe('2027-01');
    expect(nextPeriod('2026-11', 3)).toBe('2027-02');
    expect(lastDayOf('2028-02')).toBe('2028-02-29');
  });
});
