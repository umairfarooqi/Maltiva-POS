import { DEFAULT_STORE_TIME_ZONE } from '../shared/businessDate';

export { DEFAULT_STORE_TIME_ZONE } from '../shared/businessDate';

export function receiptTimestamp(value: string): string {
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value) ? value.replace(' ', 'T') + 'Z' : value;
}

export function formatReceiptDateTime(value: string, timeZone = DEFAULT_STORE_TIME_ZONE): string {
  const date = new Date(receiptTimestamp(value));
  if (!Number.isFinite(date.getTime())) return 'Date and time unavailable';
  return date.toLocaleString('en-GB', { timeZone, dateStyle: 'medium', timeStyle: 'short', hour12: true });
}
