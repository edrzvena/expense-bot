export const CATEGORIES = [
  'makan_minum',
  'transportasi',
  'belanja',
  'tagihan',
  'hiburan',
  'kesehatan',
  'pendidikan',
  'lainnya',
] as const;

export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABEL: Record<Category, string> = {
  makan_minum: 'Makan & minum',
  transportasi: 'Transportasi',
  belanja: 'Belanja',
  tagihan: 'Tagihan',
  hiburan: 'Hiburan',
  kesehatan: 'Kesehatan',
  pendidikan: 'Pendidikan',
  lainnya: 'Lainnya',
};

export function isCategory(value: unknown): value is Category {
  return typeof value === 'string' && (CATEGORIES as readonly string[]).includes(value);
}
