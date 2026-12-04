/**
 * Timezone-aware calendar date helpers for financial grouping (occurred_on & budget periods).
 */

export const DEFAULT_TIMEZONE = 'America/Sao_Paulo' as const;

const MONTH_OR_DATE_REGEX = /^(\d{4})-(0[1-9]|1[0-2])(?:-(\d{2}))?$/;

/**
 * Formats a JS Date into 'YYYY-MM-DD' in the given IANA timezone (via Intl 'en-CA').
 * Safely falls back to 'America/Sao_Paulo' if an invalid or empty timezone is supplied.
 */
export function formatDateInTimezone(
  date: Date,
  timeZone: string = DEFAULT_TIMEZONE,
): string {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new RangeError('Invalid Date passed to formatDateInTimezone');
  }

  const candidateTz = timeZone?.trim() || DEFAULT_TIMEZONE;
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: candidateTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: DEFAULT_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  }
}

/**
 * Validates 'YYYY-MM' or 'YYYY-MM-DD' (with real calendar day validation) and normalizes to 'YYYY-MM-01'.
 */
export function normalizeMonthToPeriodStart(monthOrDate: string): string {
  const trimmed = monthOrDate.trim();
  const match = MONTH_OR_DATE_REGEX.exec(trimmed);
  if (!match) {
    throw new RangeError(`Invalid month or date format (expected YYYY-MM or YYYY-MM-DD): "${monthOrDate}"`);
  }

  const yearStr = match[1]!;
  const monthStr = match[2]!;
  const dayStr = match[3];

  if (dayStr !== undefined) {
    const year = Number.parseInt(yearStr, 10);
    const month = Number.parseInt(monthStr, 10);
    const day = Number.parseInt(dayStr, 10);
    const check = new Date(Date.UTC(year, month - 1, day));
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      throw new RangeError(`Invalid calendar date: "${monthOrDate}"`);
    }
  }

  return `${yearStr}-${monthStr}-01`;
}
