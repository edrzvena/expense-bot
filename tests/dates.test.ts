import { describe, expect, it } from 'vitest';
import { addDays, daysBetween, isValidDate, jakartaDate, periodRange } from '../src/dates.js';
import { NOW } from './helpers.js';

describe('jakartaDate', () => {
  it('uses the Jakarta time zone, not UTC', () => {
    // 17:30 UTC is still 11 Dec in UTC, but already 12 Dec 00:30 in Jakarta.
    expect(jakartaDate(new Date('2026-12-11T17:30:00Z'))).toBe('2026-12-12');
    expect(jakartaDate(new Date('2026-12-11T16:30:00Z'))).toBe('2026-12-11');
  });
});

describe('isValidDate', () => {
  it('accepts real dates and rejects nonexistent ones', () => {
    expect(isValidDate('2026-12-12')).toBe(true);
    expect(isValidDate('2028-02-29')).toBe(true);
    expect(isValidDate('2026-02-29')).toBe(false);
    expect(isValidDate('2026-13-01')).toBe(false);
    expect(isValidDate('12-12-2026')).toBe(false);
    expect(isValidDate('')).toBe(false);
  });
});

describe('addDays / daysBetween', () => {
  it('crosses month and year boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(daysBetween('2026-12-01', '2026-12-12')).toBe(11);
  });
});

describe('periodRange (NOW = Saturday 12 Dec 2026)', () => {
  it.each([
    ['today', '2026-12-12', '2026-12-12'],
    ['yesterday', '2026-12-11', '2026-12-11'],
    ['this_week', '2026-12-07', '2026-12-12'],
    ['last_week', '2026-11-30', '2026-12-06'],
    ['this_month', '2026-12-01', '2026-12-12'],
    ['last_month', '2026-11-01', '2026-11-30'],
  ] as const)('%s', (period, from, to) => {
    expect(periodRange(period, NOW)).toEqual({ from, to });
  });

  it("last_month in January goes back to the previous year's December", () => {
    expect(periodRange('last_month', new Date('2027-01-15T03:00:00Z'))).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
    });
  });

  it('last_month handles a leap-year February', () => {
    expect(periodRange('last_month', new Date('2028-03-10T03:00:00Z'))).toEqual({
      from: '2028-02-01',
      to: '2028-02-29',
    });
  });

  it('weeks start on Monday even when today is Sunday', () => {
    // Sunday 13 Dec 2026
    expect(periodRange('this_week', new Date('2026-12-13T03:00:00Z')).from).toBe('2026-12-07');
  });
});
