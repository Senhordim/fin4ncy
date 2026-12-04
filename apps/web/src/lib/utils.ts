import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/**
 * Converte dígitos digitados em um campo monetário para centavos inteiros (nunca float).
 * Ex.: "8990" -> 8990 (R$ 89,90)
 */
export function parseDigitsToCents(rawInput: string): number {
  const digits = rawInput.replace(/\D/g, '');
  if (!digits) return 0;
  const parsed = Number.parseInt(digits.slice(0, 12), 10);
  return Number.isSafeInteger(parsed) ? parsed : 0;
}

/**
 * Retorna chave YYYY-MM-DD em fuso local para agrupamento de extrato por dia.
 */
export function toDateKey(isoOrDate: string): string {
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return isoOrDate.slice(0, 10);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Formata uma chave YYYY-MM-DD como "Hoje", "Ontem" ou "03 dez".
 */
export function formatDayHeading(dateKey: string, now: Date = new Date()): string {
  const todayKey = toDateKey(now.toISOString());
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const yesterdayKey = toDateKey(yesterday.toISOString());

  if (dateKey === todayKey) return 'Hoje';
  if (dateKey === yesterdayKey) return 'Ontem';

  const [year, month, day] = dateKey.split('-').map((n) => Number.parseInt(n, 10));
  if (!year || !month || !day) return dateKey;
  const d = new Date(year, month - 1, day);
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: 'short',
    ...(year !== now.getFullYear() ? { year: 'numeric' } : {})
  }).format(d);
}

export interface DayGroup<T> {
  dateKey: string;
  label: string;
  items: T[];
}

export function groupTransactionsByDay<T extends { occurred_at: string }>(
  items: T[],
  now: Date = new Date()
): DayGroup<T>[] {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const key = toDateKey(item.occurred_at);
    const list = map.get(key);
    if (list) {
      list.push(item);
    } else {
      map.set(key, [item]);
    }
  }
  return Array.from(map.entries())
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([dateKey, groupItems]) => ({
      dateKey,
      label: formatDayHeading(dateKey, now),
      items: groupItems
    }));
}

export function currentMonthKey(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

export function formatLocalDate(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getMonthDateRange(monthKey: string): { dateFrom: string; dateTo: string } {
  const [y, m] = monthKey.split('-').map((n) => Number.parseInt(n, 10));
  if (!y || !m) {
    const fallback = currentMonthKey();
    return getMonthDateRange(fallback);
  }
  const lastDay = new Date(y, m, 0).getDate();
  const mm = String(m).padStart(2, '0');
  return {
    dateFrom: `${y}-${mm}-01`,
    dateTo: `${y}-${mm}-${String(lastDay).padStart(2, '0')}`
  };
}

export function isDemoModeEnabled(options: {
  publicEnableDemo?: string;
  isDev?: boolean;
}): boolean {
  return options.publicEnableDemo === 'true' || Boolean(options.isDev);
}

export function shouldRestoreDemoMode(options: {
  storedFlag: string | null;
  publicEnableDemo?: string;
  isDev?: boolean;
}): boolean {
  return options.storedFlag === '1' && isDemoModeEnabled(options);
}

export function shiftMonthKey(monthKey: string, deltaMonths: number): string {
  const [y, m] = monthKey.split('-').map((n) => Number.parseInt(n, 10));
  if (!y || !m) return currentMonthKey();
  const d = new Date(y, m - 1 + deltaMonths, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function formatMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split('-').map((n) => Number.parseInt(n, 10));
  if (!y || !m) return monthKey;
  return new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' }).format(
    new Date(y, m - 1, 1)
  );
}
