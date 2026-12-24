import type { Percentile } from './stats';

const number = new Intl.NumberFormat('en-US');
export const formatCount = (value: number) => number.format(value);

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${formatCount(count)} ${count === 1 ? one : many}`;

/** Never rounds up to 100% or down to 0% while there is something on the other side. */
export function formatRate(part: number, whole: number): string {
  if (whole === 0) return 'No data';
  if (part === 0) return '0%';
  if (part === whole) return '100%';
  const percent = Math.min(99.9, Math.max(0.1, (part / whole) * 100));
  return `${Number(percent.toFixed(1))}%`;
}

export function formatDuration(ms: number): string {
  if (ms < 1) return '<1 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 59.95) return `${Number(seconds.toFixed(1))} s`;
  const units = [
    ['d', 86400],
    ['h', 3600],
    ['min', 60],
    ['s', 1],
  ] as const;
  const whole = Math.round(seconds);
  const first = units.findIndex(([, size]) => whole >= size);
  const [unit, size] = units[first]!;
  const next = units[first + 1];
  const rest = next ? Math.floor((whole % size) / next[1]) : 0;
  return `${Math.floor(whole / size)} ${unit}${rest && next ? ` ${rest} ${next[0]}` : ''}`;
}

export function formatPercentile(value: Percentile | undefined): string {
  if (!value) return 'No data';
  if (value.above) return `> ${formatDuration(value.ms)}`;
  // Two figures: more would look like a measurement.
  return `≈ ${formatDuration(Number(value.ms.toPrecision(2)))}`;
}

export function formatAgo(iso: string, now: number): string {
  const seconds = Math.floor((now - Date.parse(iso)) / 1000);
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds} s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86400)} d ago`;
}

export const formatClock = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium', timeZone }).format(new Date(iso));

export const formatDateTime = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'medium', timeZone }).format(
    new Date(iso),
  );

/** Control characters could hide or reorder what a receiver answered. */
export const plainText = (value: string) =>
  value.replace(/\r\n/g, '\n').replace(/[^\P{C}\n\t]/gu, '\u{fffd}');

export const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Turns a code like `expired_token` into words. */
export const humanize = (code: string) => capitalize(code.replace(/[_-]+/g, ' ').trim());
