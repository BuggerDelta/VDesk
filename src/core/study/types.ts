/**
 * VDesk 时间管理（学习工作台）核心类型。
 * 纯数据定义，无 React / Dexie 依赖，便于单测与复用。
 */

export type StudyImportance = 'low' | 'medium' | 'high' | 'critical';

export const IMPORTANCE_ORDER: StudyImportance[] = ['low', 'medium', 'high', 'critical'];

export const IMPORTANCE_LABEL: Record<StudyImportance, string> = {
  low: '低',
  medium: '中',
  high: '高',
  critical: '紧急',
};

/** 排序权重（越大越优先）。 */
export const IMPORTANCE_WEIGHT: Record<StudyImportance, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

/** 「多项并进」时按重要程度分配时间的权重。 */
export const IMPORTANCE_SHARE_WEIGHT: Record<StudyImportance, number> = {
  low: 1,
  medium: 2,
  high: 4,
  critical: 8,
};

/** 一天的日类型：工作日 / 节假日。 */
export type StudyDayType = 'workday' | 'holiday';

/** 规划模式：专注单项（按重要程度逐项完成）/ 多项并进（按重要程度分配时间）。 */
export type StudyPlanningMode = 'single' | 'multi';

/** 排程节奏：每天安排 / 时间充裕时不必每天安排。 */
export type StudyPacing = 'daily' | 'spacious';

/** 计划项来源：试卷 / 笔记 / 错题。 */
export type StudyLinkKind = 'paper' | 'note' | 'wrong';

/** 分区：可用时间分为「工作日」「节假日」两类固定额度。 */
export interface StudyZone {
  id: string;
  name: string;
  color: string;
  icon?: string;
  workdayMinutes: number;
  holidayMinutes: number;
  createdAt: number;
}

/** 一段「当前可用时间」窗口；zoneId 为 null 表示全体共享。 */
export interface StudyTimeWindow {
  id: string;
  zoneId: string | null;
  totalMinutes: number;
  remainMinutes: number;
  clearedMinutes: number;
  createdAt: number;
}

export type StudyEventKind = 'progress' | 'complete' | 'leave' | 'addTime';

export interface StudyWindowDelta {
  windowId: string;
  minutes: number;
}

/** 记账事件流。 */
export interface StudyEvent {
  id: string;
  kind: StudyEventKind;
  taskId?: string;
  zoneId: string | null;
  minutes: number;
  dayKey: string;
  at: number;
  windowDeltas: StudyWindowDelta[];
  shortfallMinutes: number;
  windowId?: string;
  undoneAt: number | null;
  note?: string;
}

export type StudyRecurrenceFreq = 'daily' | 'weekly' | 'monthly';

export interface StudyRecurrenceRule {
  freq: StudyRecurrenceFreq;
  interval: number;
  byWeekday?: number[];
  dueAt?: string;
  softAt?: string;
  until?: string;
}

export interface StudyRecurrenceException {
  seriesId: string;
  dayKey: string;
  kind: 'skip' | 'deleted';
}

export interface StudyTask {
  id: string;
  zoneId: string;
  parentId: string | null;
  title: string;
  note?: string;
  estimateMinutes: number;
  spentMinutes: number;
  actualMinutes: number | null;
  importance: StudyImportance;
  earliestStartAt: number | null;
  softDeadlineAt: number | null;
  hardDeadlineAt: number | null;
  status: 'todo' | 'doing' | 'done';
  doneAt: number | null;
  createdAt: number;
  order: number;
  recurrence: StudyRecurrenceRule | null;
  seriesId: string | null;
  occursOn: string | null;
  overridden: boolean;
  /** 每日安排 / 时间充裕不必每天安排。 */
  pacing: StudyPacing;
  /** 计划落到的逻辑日 YYYY-MM-DD；null 表示未指定日期。 */
  plannedDate: string | null;
  linkKind: StudyLinkKind | null;
  linkId: string | null;
}

export interface StudyDayUsage {
  dayKey: string;
  fixedUsedByZone: Record<string, number>;
}

export interface StudyZoneCapacity {
  zoneId: string;
  dailyFixedMinutes: number;
  fixedRemainingMinutes: number;
  overusedMinutes: number;
  currentRemainingMinutes: number;
  globalRemainingMinutes: number;
  effectiveMinutes: number;
}

export interface StudyTaskEvaluation {
  task: StudyTask;
  remainingMinutes: number;
  earliestStart: number;
  todayCapacity: number;
  capacityUntilHard: number;
  capacityUntilSoft: number;
  hardSlack: number;
  softSlack: number;
  isHardRisk: boolean;
  isSoftRisk: boolean;
  isOverdue: boolean;
  overdueMinutes: number;
  capacityEstimated: boolean;
  path: string[];
}

export type StudyPlanGroupKey = 'mustDo' | 'canDo' | 'deferred' | 'atRisk';

export interface StudyPlanItem {
  task: StudyTask;
  zone?: StudyZone;
  evaluation: StudyTaskEvaluation;
  startAt: number;
  endAt: number;
  scheduledMinutes: number;
  /** 「多项并进」时按重要程度分到的预算；专注单项 / 延期 / 风险任务可为 0。 */
  allocatedMinutes: number;
  remainingAfterThisSegment: number;
  truncated: boolean;
  shortfallMinutes: number;
}

export interface StudyPlanGroup {
  key: StudyPlanGroupKey;
  title: string;
  description: string;
  items: StudyPlanItem[];
}

export interface StudyPlanSegment {
  taskId: string;
  startAt: number;
  endAt: number;
  minutes: number;
  remainingAfterThisSegment: number;
}

export interface StudyPlanResult {
  groups: StudyPlanGroup[];
  segments: StudyPlanSegment[];
  generatedAt: number;
  mode: StudyPlanningMode;
}

export interface StudyCalendar {
  /** 一周里哪些星期算节假日（0=周日 … 6=周六），默认周六、周日。 */
  holidayWeekdays: number[];
  /** 按日期覆盖日类型，优先级高于星期规则。 */
  dayOverrides: Record<string, StudyDayType>;
}

export interface StudyPrefs {
  planningMode: StudyPlanningMode;
  calendar: StudyCalendar;
}

export interface ValidationResult {
  ok: boolean;
  errors: Record<string, string>;
}

/** 目标的分类。 */
export type StudyGoalCategory = 'study' | 'exam' | 'habit' | 'skill' | 'other';

export const GOAL_CATEGORY_LABEL: Record<StudyGoalCategory, string> = {
  study: '学习',
  exam: '考试',
  habit: '习惯',
  skill: '技能',
  other: '其他',
};

export const GOAL_CATEGORY_ORDER: StudyGoalCategory[] = ['study', 'exam', 'habit', 'skill', 'other'];

/** 目标：可配置实现时间、进度，并可钉选到首页右上角（有上限）。 */
export interface StudyGoal {
  id: string;
  title: string;
  description: string;
  category: StudyGoalCategory;
  /** 目标完成日期 YYYY-MM-DD；null 表示长期目标。 */
  targetDate: string | null;
  /** 进度 0–100。 */
  progress: number;
  status: 'active' | 'done' | 'archived';
  pinned: boolean;
  pinnedAt: number | null;
  createdAt: number;
  updatedAt: number;
  doneAt: number | null;
}

/** 一次「开干 / 休息 / 离开」学习会话（持久化在 kv 'study.session'）。 */
export interface StudySession {
  taskId: string;
  title: string;
  phase: 'working' | 'break';
  /** 已结算轮次之外、尚未记账的累计毫秒（不足 1 分钟的部分跨休息保留）。 */
  workMs: number;
  /** 当前连续工作段的开始时间；休息中为 null。 */
  segmentStartedAt: number | null;
  startedAt: number;
  /** 休息结束时间（phase === 'break' 时有效）。 */
  breakEndsAt: number | null;
  updatedAt: number;
}
