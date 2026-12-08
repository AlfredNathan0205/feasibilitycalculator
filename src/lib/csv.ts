/**
 * CSV cell encoding for exports.
 *
 * Besides quoting, text that starts with = + - @ (or a tab / carriage return)
 * is prefixed with an apostrophe. Spreadsheet programs would otherwise run it
 * as a formula, and several export columns hold free text typed by other
 * users (customer names, rationales, comments). Numbers and dates are not text
 * and pass through unchanged.
 */
export function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return "";
  let str = value instanceof Date ? value.toISOString() : String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(str)) str = `'${str}`;
  return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}
