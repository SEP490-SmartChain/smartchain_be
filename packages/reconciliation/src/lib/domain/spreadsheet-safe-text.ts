/**
 * UC-142: a text cell starting with a formula trigger is executed by spreadsheet applications
 * (CSV/formula injection). Prefixing an apostrophe keeps the value visible as plain text.
 */
export function spreadsheetSafeText(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}
