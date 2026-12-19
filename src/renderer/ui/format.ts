// Stored numbers as text. A row from a hand-edited database (a restored backup, a portable
// library) may hold any integer, so these clamp or blank, and never throw (ADR-593).

/** A rating as stars, ★ for each and ☆ for the rest of five; none for 0. */
export function stars(rating: number): string {
  const n = starCount(rating);
  return n === 0 ? '' : '★'.repeat(n) + '☆'.repeat(5 - n);
}

/** A rating clamped to 0–5 whole stars. */
export const starCount = (rating: number): number =>
  Math.min(5, Math.max(0, Math.trunc(rating) || 0));

/** An epoch-ms time through `f`; blank for one outside what a Date holds. */
export const formatDate = (f: Intl.DateTimeFormat, ms: number): string =>
  Number.isNaN(new Date(ms).getTime()) ? '' : f.format(ms);
