/** 时间工具：逻辑日 04:00 切日；展示型日期用自然日。 */
export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
export const QUARTER_HOUR_MINUTES = 15;
export const LOGICAL_DAY_START_HOUR = 4;

export function startOfDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function endOfDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(23, 59, 59, 999);
  return d.getTime();
}

export function dateKey(ts: number = Date.now()): string {
  return formatDateKey(new Date(ts));
}

function formatDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = `${d.getMonth() + 1}`.padStart(2, '0');
  const day = `${d.getDate()}`.padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function logicalDayStart(ts: number = Date.now()): number {
  const shifted = ts - LOGICAL_DAY_START_HOUR * HOUR_MS;
  return startOfDay(shifted) + LOGICAL_DAY_START_HOUR * HOUR_MS;
}

export function logicalDayEnd(ts: number = Date.now()): number {
  return logicalDayStart(ts) + DAY_MS - 1;
}

export function logicalDayKey(ts: number = Date.now()): string {
  return dateKey(logicalDayStart(ts));
}

export function parseLogicalDayKey(key: string): number {
  const [year, month, day] = key.split('-').map((p) => Number(p));
  return new Date(year, month - 1, day, LOGICAL_DAY_START_HOUR, 0, 0, 0).getTime();
}

export function isSameLogicalDay(a: number, b: number): boolean {
  return logicalDayStart(a) === logicalDayStart(b);
}

export function logicalDaysUntil(toTs: number, fromTs: number = Date.now()): number {
  return Math.round((logicalDayStart(toTs) - logicalDayStart(fromTs)) / DAY_MS);
}

/** 逻辑日 key 偏移 n 天（按日历日计算，避免夏令时误差）。 */
export function shiftDayKey(key: string, days: number): string {
  const [y, m, d] = key.split('-').map((p) => Number(p));
  return formatDateKey(new Date(y, m - 1, d + days, 12, 0, 0, 0));
}

export function diffCalendarDays(fromTs: number, toTs: number): number {
  return Math.round((startOfDay(toTs) - startOfDay(fromTs)) / DAY_MS);
}

export function isSameDay(a: number, b: number): boolean {
  return startOfDay(a) === startOfDay(b);
}

export function daysUntil(ts: number, now: number = Date.now()): number {
  return Math.floor((startOfDay(ts) - startOfDay(now)) / DAY_MS);
}

export function minutesToHours(minutes: number): number {
  return Math.round((minutes / 60) * 100) / 100;
}

export function hoursToMinutes(hours: number): number {
  if (!Number.isFinite(hours) || hours <= 0) return 0;
  return Math.round((hours * 60) / QUARTER_HOUR_MINUTES) * QUARTER_HOUR_MINUTES;
}

export function formatDuration(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes || 0));
  if (safe === 0) return '0 分钟';
  const hours = Math.floor(safe / 60);
  const rest = safe % 60;
  if (hours === 0) return `${rest} 分钟`;
  if (rest === 0) return `${hours} 小时`;
  return `${hours} 小时 ${rest} 分钟`;
}

export function formatCompactDuration(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes || 0));
  if (safe === 0) return '0m';
  if (safe < 60) return `${safe}m`;
  return `${Math.round((safe / 60) * 100) / 100}h`;
}

export function formatHHmm(ts: number): string {
  const d = new Date(ts);
  return `${`${d.getHours()}`.padStart(2, '0')}:${`${d.getMinutes()}`.padStart(2, '0')}`;
}

export function formatDateTime(ts: number): string {
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${formatHHmm(ts)}`;
}

export function formatMonthDay(key: string): string {
  const [, m, d] = key.split('-').map((p) => Number(p));
  return `${m}月${d}日`;
}

export function toDateTimeLocalValue(ts: number | null): string {
  if (ts === null || Number.isNaN(ts)) return '';
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = `${d.getMonth() + 1}`.padStart(2, '0');
  const day = `${d.getDate()}`.padStart(2, '0');
  const h = `${d.getHours()}`.padStart(2, '0');
  const min = `${d.getMinutes()}`.padStart(2, '0');
  return `${y}-${m}-${day}T${h}:${min}`;
}

export function fromDateTimeLocalValue(value: string): number | null {
  if (!value) return null;
  const ts = new Date(value).getTime();
  return Number.isNaN(ts) ? null : ts;
}

export function deadlineCountdown(deadline: number, now: number = Date.now()): string {
  const diff = deadline - now;
  const abs = Math.abs(diff);
  const suffix = diff >= 0 ? '后截止' : '已逾期';
  if (abs < MINUTE_MS) return `不到 1 分钟${suffix}`;
  if (abs < HOUR_MS) return `${Math.max(1, Math.round(abs / MINUTE_MS))} 分钟${suffix}`;
  if (abs < DAY_MS) return `${Math.round(abs / HOUR_MS)} 小时${suffix}`;
  return `${Math.round(abs / DAY_MS)} 天${suffix}`;
}

export function dayLabel(ts: number, now: number = Date.now()): string {
  const d = daysUntil(ts, now);
  if (d === 0) return '今天';
  if (d === 1) return '明天';
  if (d === 2) return '后天';
  if (d === -1) return '昨天';
  const date = new Date(ts);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

export function addMinutes(ts: number, minutes: number): number {
  return ts + minutes * MINUTE_MS;
}
