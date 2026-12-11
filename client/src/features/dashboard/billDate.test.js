import { describe, it, expect } from 'vitest';
import { billDate } from './makeSalesDocuments.js';

describe('the date a billing document prints', () => {
  const keyed = '2026-12-10T08:46:00+08:00';
  it('an order keyed in on the 10th and completed on the 11th prints the 11th', () => {
    expect(billDate({ createdAt: keyed, completedAt: '2026-12-11T09:00:00+08:00' }).toISOString()).toBe(new Date('2026-12-11T09:00:00+08:00').toISOString());
  });
  it('an order still open prints today', () => {
    expect(Math.abs(billDate({ createdAt: keyed }).getTime() - Date.now())).toBeLessThan(5000);
  });
  it('a backdated sale keeps the date it was entered for', () => {
    expect(billDate({ createdAt: keyed, completedAt: '2026-12-11T09:00:00+08:00', isBackdated: true }).toISOString()).toBe(new Date(keyed).toISOString());
  });
});
