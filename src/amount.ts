/**
 * Deterministic Rupiah amount parser.
 *
 * The LLM only copies the amount text ("18rb"); the number is computed here.
 * That way the model never invents or miscalculates money, and the result is testable.
 */

const MAX_IDR = 10_000_000_000;

const UNIT_MULTIPLIER: Record<string, number> = {
  rb: 1_000,
  ribu: 1_000,
  k: 1_000,
  jt: 1_000_000,
  juta: 1_000_000,
};

/** Number before a unit: "1,5" / "1.5" = decimal, "1.500" / "1.250.000" = thousands separators. */
function parseNumberBeforeUnit(raw: string): number | null {
  const hasDot = raw.includes('.');
  const hasComma = raw.includes(',');
  let normalized: string;

  if (hasDot && hasComma) {
    const decimalSep = raw.lastIndexOf(',') > raw.lastIndexOf('.') ? ',' : '.';
    const thousandsSep = decimalSep === ',' ? '.' : ',';
    normalized = raw.split(thousandsSep).join('').replace(decimalSep, '.');
  } else if (hasDot || hasComma) {
    const sep = hasDot ? '.' : ',';
    const parts = raw.split(sep);
    if (parts.length > 2 || parts[1]?.length === 3) {
      normalized = parts.join('');
    } else {
      normalized = `${parts[0]}.${parts[1]}`;
    }
  } else {
    normalized = raw;
  }

  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

/** Number without a unit: plain digits or well-formed thousands separators only ("25.000"). */
function parsePlainNumber(raw: string): number | null {
  if (/^\d+$/.test(raw)) return Number(raw);
  if (/^\d{1,3}(?:\.\d{3})+$/.test(raw) || /^\d{1,3}(?:,\d{3})+$/.test(raw)) {
    return Number(raw.replace(/[.,]/g, ''));
  }
  return null;
}

/**
 * Converts amount text to whole Rupiah, or null when ambiguous/invalid.
 *
 * Examples: "18rb" → 18000, "23k" → 23000, "1,5jt" → 1500000, "Rp 25.000" → 25000.
 * Bare numbers below 1000 ("kopi 18") are ambiguous and rejected.
 */
export function parseAmount(input: string): number | null {
  const s = input
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/^(?:rp|idr)\.?/, '');

  const match = /^(\d+(?:[.,]\d+)*)(rb|ribu|k|jt|juta)?$/.exec(s);
  if (!match) return null;

  const [, numberPart = '', unit] = match;
  let value: number | null;

  if (unit) {
    const base = parseNumberBeforeUnit(numberPart);
    value = base === null ? null : base * (UNIT_MULTIPLIER[unit] ?? 1);
  } else {
    value = parsePlainNumber(numberPart);
    if (value !== null && value < 1000) return null;
  }

  if (value === null) return null;
  const rounded = Math.round(value);
  if (!Number.isFinite(rounded) || rounded <= 0 || rounded > MAX_IDR) return null;
  return rounded;
}

const AMOUNT_IN_TEXT = /(?:rp\.?\s*)?\d+(?:[.,]\d+)*(?:\s*(?:ribu|juta|rb|jt|k)\b)?/gi;

/** Every amount that can be read from a sentence. */
export function findAmountsInText(text: string): number[] {
  const found: number[] = [];
  for (const match of text.matchAll(AMOUNT_IN_TEXT)) {
    const amount = parseAmount(match[0]);
    if (amount !== null) found.push(amount);
  }
  return found;
}

/** Whether an amount really appears in the user's message (guards against model hallucination). */
export function amountAppearsInText(amount: number, text: string): boolean {
  return findAmountsInText(text).includes(amount);
}
