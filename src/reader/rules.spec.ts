import { describe, expect, it } from 'vitest';
import { FIXTURES, TODAY } from './fixtures';
import { isUnreadable, readReceipt } from './rules';

describe('receipt reader rules', () => {
  for (const f of FIXTURES) {
    it(f.name, () => {
      const r = readReceipt(f.text, TODAY);
      const { missed, guessed, ...found } = r;
      expect(found).toMatchObject(f.expected);
      // A field that is expected is never reported as missed, and what is missed is exactly what we know it is.
      expect([...missed].sort()).toEqual([...(f.knownMisses ?? [])].sort());
      expect([...guessed].sort()).toEqual([...(f.guessed ?? [])].sort());
    });
  }

  it('calls a text with no amount and no date unreadable', () => {
    expect(isUnreadable(readReceipt('~~ ,\n l1 |', TODAY))).toBe(true);
    expect(isUnreadable(readReceipt('Parking\n18.11.2026', TODAY))).toBe(false);
  });

  it('never reads a date from the future', () => {
    expect(readReceipt('Resto\n05/01/2027\nTOTAL 12,00', TODAY).date).toBeUndefined();
  });

  it('has at least ten fixtures', () => {
    expect(FIXTURES.length).toBeGreaterThanOrEqual(10);
  });
});
