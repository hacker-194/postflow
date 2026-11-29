/**
 * Local-time date helpers.
 * The daily post counter must roll over at local midnight, matching the overnight
 * pause, not at UTC midnight (`toISOString()`).
 */

export function localDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
