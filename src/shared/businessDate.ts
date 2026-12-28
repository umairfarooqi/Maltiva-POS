export const DEFAULT_STORE_TIME_ZONE = 'Asia/Karachi';

const DAY_MS = 86_400_000;

export function addBusinessDays(date: string, days: number): string {
  return new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
}

function businessDateFormatter(timeZone: string, cutoffHour: number) {
  if (!Number.isInteger(cutoffHour) || cutoffHour < 0 || cutoffHour > 23) throw new Error('Invalid business-day cutoff');
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  });

  return (instant: Date) => {
    const values = Object.fromEntries(formatter.formatToParts(instant).map(part => [part.type, part.value]));
    const date = `${values.year.padStart(4, '0')}-${values.month}-${values.day}`;
    return Number(values.hour) < cutoffHour ? addBusinessDays(date, -1) : date;
  };
}

export function businessDate(now: Date, timeZone = DEFAULT_STORE_TIME_ZONE, cutoffHour = 0): string {
  return businessDateFormatter(timeZone, cutoffHour)(now);
}

/** UTC boundary for legacy transactions that have no stored business date. */
export function startOfBusinessDay(date: string, timeZone: string, cutoffHour: number): number {
  const center = Date.parse(date);
  const dayAt = businessDateFormatter(timeZone, cutoffHour);
  let low = center - 2 * DAY_MS;
  let high = center + 2 * DAY_MS;
  while (low < high) {
    const middle = Math.floor((low + high) / 2000) * 1000;
    if (dayAt(new Date(middle)) < date) low = middle + 1000;
    else high = middle;
  }
  return low;
}
