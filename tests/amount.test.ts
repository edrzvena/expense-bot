import { describe, expect, it } from 'vitest';
import { amountAppearsInText, findAmountsInText, parseAmount } from '../src/amount.js';

describe('parseAmount', () => {
  it.each([
    ['18rb', 18_000],
    ['18 rb', 18_000],
    ['18ribu', 18_000],
    ['18 ribu', 18_000],
    ['23k', 23_000],
    ['23K', 23_000],
    ['12,5k', 12_500],
    ['2jt', 2_000_000],
    ['2 juta', 2_000_000],
    ['1,5jt', 1_500_000],
    ['1.5jt', 1_500_000],
    ['0,5jt', 500_000],
    ['1.500rb', 1_500_000],
    ['Rp 25.000', 25_000],
    ['rp25000', 25_000],
    ['Rp.25.000', 25_000],
    ['25.000', 25_000],
    ['25,000', 25_000],
    ['1.250.000', 1_250_000],
    ['25000', 25_000],
  ])('%s → %i', (input, expected) => {
    expect(parseAmount(input)).toBe(expected);
  });

  it.each([
    ['18', 'angka polos di bawah 1000 ambigu'],
    ['500', 'angka polos di bawah 1000 ambigu'],
    ['1,5', 'desimal tanpa satuan ambigu'],
    ['', 'kosong'],
    ['abc', 'bukan angka'],
    ['18rbx', 'unknown unit'],
    ['-5rb', 'negative'],
    ['0rb', 'zero'],
    ['1.2.3', 'inconsistent separators'],
    ['99999999999', 'exceeds sane limit'],
    ['goceng', 'slang not supported'],
  ])('%j → null (%s)', (input) => {
    expect(parseAmount(input)).toBeNull();
  });
});

describe('findAmountsInText', () => {
  it('finds several amounts in one sentence', () => {
    expect(findAmountsInText('kopi 18rb dan gojek 23k')).toEqual([18_000, 23_000]);
  });

  it('recognizes units separated by a space', () => {
    expect(findAmountsInText('makan siang 35 ribu')).toEqual([35_000]);
  });

  it('ignores numbers that are not amounts', () => {
    expect(findAmountsInText('tanggal 12 beli 3 kopi 54rb')).toEqual([54_000]);
  });

  it('does not include a sentence-ending period', () => {
    expect(findAmountsInText('kopi 18rb.')).toEqual([18_000]);
  });
});

describe('amountAppearsInText', () => {
  it('true when the amount is in the message, even in another format', () => {
    expect(amountAppearsInText(18_000, 'kopi 18 ribu')).toBe(true);
    expect(amountAppearsInText(18_000, 'kopi Rp18.000')).toBe(true);
  });

  it('false when the amount is not in the message (model made it up)', () => {
    expect(amountAppearsInText(180_000, 'kopi 18rb')).toBe(false);
  });
});
