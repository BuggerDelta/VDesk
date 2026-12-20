import type { StudyPrefs, StudyZone } from './types';

export const UNASSIGNED_ZONE_ID = 'zone-unassigned';
export const FALLBACK_HORIZON_DAYS = 30;
export const MUST_DO_MIN_SLACK_MINUTES = 60;
export const MUST_DO_SLACK_RATIO = 0.25;
/** 「时间充裕不必每天安排」的判定：软截止余量 > max(240 分钟, 1.5 × 剩余耗时) 时暂不排入每日计划。 */
export const DEFER_MIN_SLACK_MINUTES = 240;
export const DEFER_SLACK_RATIO = 1.5;
export const EVENT_RETENTION_DAYS = 90;
export const USAGE_RETENTION_DAYS = 14;
export const START_TIME_OPTIONS = [15, 30, 60, 120];
export const PROGRESS_OPTIONS = [10, 15, 25, 30, 45, 60];

export const DEFAULT_ZONE_ID = 'zone-study';
/** 首页右上角最多钉选的目标数量。 */
export const PINNED_GOAL_LIMIT = 3;
/** 一次「休息一下」的默认时长（分钟）。 */
export const BREAK_MINUTES = 5;

export function createDefaultZones(now: number): StudyZone[] {
  return [
    { id: DEFAULT_ZONE_ID, name: '学习', color: '#4f6ef7', icon: 'book', workdayMinutes: 120, holidayMinutes: 180, createdAt: now },
    { id: UNASSIGNED_ZONE_ID, name: '未分配', color: '#8b95a7', icon: 'inbox', workdayMinutes: 60, holidayMinutes: 120, createdAt: now },
  ];
}

export const DEFAULT_STUDY_PREFS: StudyPrefs = {
  planningMode: 'single',
  calendar: { holidayWeekdays: [0, 6], dayOverrides: {} },
};
