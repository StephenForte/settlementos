/** Encode a cell as CSV text without allowing a leading spreadsheet formula. */
export function csvCell(value: unknown): string {
  const s = String(value ?? "");
  // Neutralise before quoting: the apostrophe must be part of the cell value.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
