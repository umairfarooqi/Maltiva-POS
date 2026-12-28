import { addBusinessDays, businessDate, DEFAULT_STORE_TIME_ZONE, startOfBusinessDay } from '../shared/businessDate';
import { receiptTimestamp } from './receiptDateTime';

export type DateFilter = 'today' | 'yesterday' | 'week' | 'month' | 'custom' | 'all';

interface ReportRange {
  today: string;
  from: string;
  to: string;
  start: number;
  end: number;
  error: string;
}

function isCalendarDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && addBusinessDays(value, 0) === value;
}

export function dateRange(filter: DateFilter, start = '', end = '', now = new Date(), timeZone = DEFAULT_STORE_TIME_ZONE, cutoffHour = 0): ReportRange {
  let today: string;
  try { today = businessDate(now, timeZone, cutoffHour); }
  catch { return { today: '', from: '', to: '', start: 0, end: 0, error: 'Review the store time zone and business-day cutoff.' }; }

  if (filter === 'all') return { today, from: '', to: '', start: -Infinity, end: Infinity, error: '' };
  let from = today;
  let to = today;
  if (filter === 'yesterday') from = to = addBusinessDays(today, -1);
  if (filter === 'week') from = addBusinessDays(today, -6);
  if (filter === 'month') from = `${today.slice(0, 7)}-01`;
  if (filter === 'custom') {
    if (!isCalendarDate(start) || !isCalendarDate(end)) {
      return { today, from: '', to: '', start: 0, end: 0, error: 'Choose valid start and end dates.' };
    }
    if (start > end) return { today, from: '', to: '', start: 0, end: 0, error: 'End date must be on or after the start date.' };
    if (end > today) return { today, from: '', to: '', start: 0, end: 0, error: 'Business dates cannot be in the future.' };
    from = start;
    to = end;
  }

  return {
    today, from, to,
    start: startOfBusinessDay(from, timeZone, cutoffHour),
    end: startOfBusinessDay(addBusinessDays(to, 1), timeZone, cutoffHour),
    error: '',
  };
}

export function isInReportRange(entry: { businessDate?: string | null; createdAt: string }, range: ReportRange): boolean {
  if (range.error) return false;
  // A saved business date stays attached to its sale or refund if the store changes its cutoff.
  if (entry.businessDate) return !range.from || (entry.businessDate >= range.from && entry.businessDate <= range.to);
  const time = Date.parse(receiptTimestamp(entry.createdAt));
  return time >= range.start && time < range.end;
}
