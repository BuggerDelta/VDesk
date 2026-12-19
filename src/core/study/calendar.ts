/** 工作日 / 节假日日历与分区固定额度。 */
import type { StudyCalendar, StudyDayType, StudyZone } from './types';
import { FALLBACK_HORIZON_DAYS, UNASSIGNED_ZONE_ID } from './constants';
import { dateKey, logicalDaysUntil, parseLogicalDayKey, shiftDayKey } from './time';

export const DEFAULT_STUDY_CALENDAR: StudyCalendar = { holidayWeekdays: [0, 6], dayOverrides: {} };

export function normalizeCalendar(input: unknown): StudyCalendar {
  const raw = (input ?? {}) as Partial<StudyCalendar>;
  const weekdays = Array.isArray(raw.holidayWeekdays)
    ? Array.from(new Set(raw.holidayWeekdays.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))).sort()
    : DEFAULT_STUDY_CALENDAR.holidayWeekdays;
  const overrides: Record<string, StudyDayType> = {};
  if (raw.dayOverrides && typeof raw.dayOverrides === 'object') {
    for (const [key, value] of Object.entries(raw.dayOverrides)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(key) && (value === 'workday' || value === 'holiday')) overrides[key] = value;
    }
  }
  return { holidayWeekdays: weekdays, dayOverrides: overrides };
}

export function weekdayOfDayKey(dayKey: string): number {
  return new Date(parseLogicalDayKey(dayKey)).getDay();
}

/** 某个逻辑日属于工作日还是节假日（日期覆盖 > 星期规则）。 */
export function dayTypeOfLogicalKey(dayKey: string, calendar: StudyCalendar): StudyDayType {
  const override = calendar.dayOverrides?.[dayKey];
  if (override === 'workday' || override === 'holiday') return override;
  const holidays = calendar.holidayWeekdays ?? DEFAULT_STUDY_CALENDAR.holidayWeekdays;
  return holidays.indexOf(weekdayOfDayKey(dayKey)) >= 0 ? 'holiday' : 'workday';
}

export function dayTypeOf(ts: number, calendar: StudyCalendar): StudyDayType {
  return dayTypeOfLogicalKey(dateKey(ts), calendar);
}

/** 分区在某个逻辑日的固定额度（分钟）。 */
export function fixedMinutesOf(zone: Pick<StudyZone, 'workdayMinutes' | 'holidayMinutes'>, dayType: StudyDayType): number {
  const raw = dayType === 'holiday' ? zone.holidayMinutes : zone.workdayMinutes;
  return Math.max(0, Math.round(Number.isFinite(raw) ? raw : 0));
}

/** 某分区即日起到截止日（或无截止时按 30 天估算）的可用固定额度合计（不含今天，只算未来逻辑日）。 */
export function futureFixedCapacity(
  zone: Pick<StudyZone, 'workdayMinutes' | 'holidayMinutes'>,
  calendar: StudyCalendar,
  todayKey: string,
  extraDays: number,
): number {
  const days = Math.max(0, Math.min(366, Math.round(extraDays)));
  let sum = 0;
  for (let i = 1; i <= days; i += 1) {
    sum += fixedMinutesOf(zone, dayTypeOfLogicalKey(shiftDayKey(todayKey, i), calendar));
  }
  return sum;
}

/** 从现在到某个截止点的可用总容量：今天用实际可投入，此后每个逻辑日按该日类型固定额度计满。 */
export function computeHorizonCapacity(
  todayCapacity: number,
  zone: Pick<StudyZone, 'workdayMinutes' | 'holidayMinutes'>,
  calendar: StudyCalendar,
  deadline: number | null,
  now: number,
): number {
  const todayKey = dateKey(now);
  const extraDays = deadline === null ? FALLBACK_HORIZON_DAYS : Math.max(0, logicalDaysUntil(deadline, now));
  return todayCapacity + futureFixedCapacity(zone, calendar, todayKey, extraDays);
}

/** 返回 dayKey 所在逻辑周的 7 个逻辑日（周一为一周开始）。 */
export function weekDayKeys(dayKey: string): string[] {
  const weekday = weekdayOfDayKey(dayKey);
  const offsetToMonday = (weekday + 6) % 7;
  return Array.from({ length: 7 }, (_, i) => shiftDayKey(dayKey, i - offsetToMonday));
}

export function zoneDisplayName(zoneId: string, name: string): string {
  return zoneId === UNASSIGNED_ZONE_ID ? name || '未分配' : name;
}
