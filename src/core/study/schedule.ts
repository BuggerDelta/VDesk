/**
 * 学习计划排程：
 *  - 评估每个可执行叶子任务的剩余耗时与软/硬截止缺口；
 *  - 归入 现在/今天尽量完成、可以完成、时间充裕暂不安排、可能做不完；
 *  - 专注单项（single）：按重要程度逐项完成，只为优先级最高的一项排时间；
 *  - 多项并进（multi）：按重要程度权重分配时间预算，再按优先级时间轴模拟扣容量。
 * 工作日 / 节假日的固定额度按日历逐日计算到截止日。
 */
import type {
  StudyCalendar,
  StudyDayUsage,
  StudyDayType,
  StudyPlanGroup,
  StudyPlanGroupKey,
  StudyPlanItem,
  StudyPlanResult,
  StudyPlanningMode,
  StudyTask,
  StudyTaskEvaluation,
  StudyTimeWindow,
  StudyZone,
} from './types';
import {
  DEFER_MIN_SLACK_MINUTES,
  DEFER_SLACK_RATIO,
  MUST_DO_MIN_SLACK_MINUTES,
  MUST_DO_SLACK_RATIO,
} from './constants';
import { IMPORTANCE_SHARE_WEIGHT, IMPORTANCE_WEIGHT } from './types';
import { computeAllCapacities } from './capacity';
import { computeHorizonCapacity, dayTypeOfLogicalKey, fixedMinutesOf } from './calendar';
import { collectExecutableLeafTasks, distributeProportionally, getTaskPathTitles, remainingMinutesOf } from './taskTree';
import { isSameLogicalDay, logicalDayKey } from './time';

export interface StudyPlanContext {
  tasks: StudyTask[];
  zones: StudyZone[];
  windows: StudyTimeWindow[];
  usage: StudyDayUsage;
  now: number;
  calendar: StudyCalendar;
  mode: StudyPlanningMode;
}

export function evaluateTask(
  task: StudyTask,
  ctx: StudyPlanContext,
  capacityByZone: Map<string, number>,
): StudyTaskEvaluation {
  const zone = ctx.zones.find((z) => z.id === task.zoneId);
  const todayCapacity = capacityByZone.get(task.zoneId) ?? 0;
  const remainingMinutes = remainingMinutesOf(task);
  const hard = task.hardDeadlineAt;
  const soft = task.softDeadlineAt;
  const hardLike = hard ?? soft;
  const capacityEstimated = hardLike === null;
  const horizon = (deadline: number | null): number =>
    zone ? computeHorizonCapacity(todayCapacity, zone, ctx.calendar, deadline, ctx.now) : todayCapacity;
  const capacityUntilHard = horizon(hardLike);
  const capacityUntilSoft = soft !== null ? horizon(soft) : capacityUntilHard;
  const hardSlack = capacityUntilHard - remainingMinutes;
  const softSlack = capacityUntilSoft - remainingMinutes;
  const isHardRisk = remainingMinutes > capacityUntilHard;
  const isSoftRisk = !isHardRisk && remainingMinutes > capacityUntilSoft;
  const isOverdue = hard !== null && hard < ctx.now && remainingMinutes > 0 && task.status !== 'done';
  const overdueMinutes = isOverdue ? Math.max(0, Math.round((ctx.now - (hard as number)) / 60_000)) : 0;
  return {
    task,
    remainingMinutes,
    earliestStart: Math.max(ctx.now, task.earliestStartAt ?? 0),
    todayCapacity,
    capacityUntilHard,
    capacityUntilSoft,
    hardSlack,
    softSlack,
    isHardRisk,
    isSoftRisk,
    isOverdue,
    overdueMinutes,
    capacityEstimated,
    path: getTaskPathTitles(ctx.tasks, task.id),
  };
}

/** 时间充裕（且未逾期、无风险）的任务今天不必勉强排入。 */
export function shouldDefer(evaluation: StudyTaskEvaluation, now: number): boolean {
  const task = evaluation.task;
  if (task.pacing !== 'spacious') return false;
  if (evaluation.isOverdue || evaluation.isHardRisk || evaluation.isSoftRisk) return false;
  if (task.softDeadlineAt === null && task.hardDeadlineAt === null) return false;
  const todayKey = logicalDayKey(now);
  // 用户明确安排了今天（或安排日期已过）的任务不推迟
  if (task.plannedDate !== null && task.plannedDate <= todayKey) return false;
  const threshold = Math.max(DEFER_MIN_SLACK_MINUTES, DEFER_SLACK_RATIO * evaluation.remainingMinutes);
  return evaluation.softSlack > threshold;
}

/** 判定任务归属分组（时间充裕 → deferred）。 */
export function classifyTask(evaluation: StudyTaskEvaluation, now: number): StudyPlanGroupKey {
  if (evaluation.isOverdue) return 'mustDo';
  if (evaluation.isHardRisk || evaluation.isSoftRisk) return 'atRisk';
  const threshold = Math.max(MUST_DO_MIN_SLACK_MINUTES, MUST_DO_SLACK_RATIO * evaluation.remainingMinutes);
  if (evaluation.hardSlack <= threshold) return 'mustDo';
  if (evaluation.task.hardDeadlineAt !== null && isSameLogicalDay(evaluation.task.hardDeadlineAt, now)) return 'mustDo';
  if (evaluation.task.softDeadlineAt !== null && evaluation.task.softDeadlineAt < now) return 'mustDo';
  if (shouldDefer(evaluation, now)) return 'deferred';
  return 'canDo';
}

export function riskLevel(evaluation: StudyTaskEvaluation): number {
  if (evaluation.isHardRisk) return 2;
  if (evaluation.isSoftRisk) return 1;
  return 0;
}

export function compareEvaluations(a: StudyTaskEvaluation, b: StudyTaskEvaluation): number {
  const levelA = riskLevel(a);
  const levelB = riskLevel(b);
  if (levelA !== levelB) return levelB - levelA;
  if (levelA > 0 && a.hardSlack !== b.hardSlack) return a.hardSlack - b.hardSlack;
  const hardA = a.task.hardDeadlineAt;
  const hardB = b.task.hardDeadlineAt;
  if (hardA !== null && hardB === null) return -1;
  if (hardA === null && hardB !== null) return 1;
  if (hardA !== null && hardB !== null && hardA !== hardB) return hardA - hardB;
  const weightA = IMPORTANCE_WEIGHT[a.task.importance];
  const weightB = IMPORTANCE_WEIGHT[b.task.importance];
  if (weightA !== weightB) return weightB - weightA;
  if (a.remainingMinutes !== b.remainingMinutes) return a.remainingMinutes - b.remainingMinutes;
  if (a.task.order !== b.task.order) return a.task.order - b.task.order;
  if (a.task.createdAt !== b.task.createdAt) return a.task.createdAt - b.task.createdAt;
  return a.task.id < b.task.id ? -1 : a.task.id > b.task.id ? 1 : 0;
}

export function evaluateTasks(ctx: StudyPlanContext): StudyTaskEvaluation[] {
  const todayKey = logicalDayKey(ctx.now);
  const { byZone } = computeAllCapacities(ctx.zones, ctx.calendar, todayKey, ctx.windows, ctx.usage);
  const capacityByZone = new Map<string, number>();
  for (const [zoneId, cap] of byZone) capacityByZone.set(zoneId, cap.effectiveMinutes);
  return collectExecutableLeafTasks(ctx.tasks).map((task) => evaluateTask(task, ctx, capacityByZone));
}

/** 今天是否需要在日计划里展示：已安排到未来且不紧急的任务只在每周计划里出现。 */
export function isRelevantToday(evaluation: StudyTaskEvaluation, now: number): boolean {
  const task = evaluation.task;
  const todayKey = logicalDayKey(now);
  if (task.plannedDate === null || task.plannedDate <= todayKey) return true;
  if (evaluation.isOverdue || evaluation.isHardRisk || evaluation.isSoftRisk) return true;
  if (task.hardDeadlineAt !== null && isSameLogicalDay(task.hardDeadlineAt, now)) return true;
  if (task.softDeadlineAt !== null && task.softDeadlineAt < now) return true;
  return false;
}

/** 专注单项：只给排在最前的一项排时间（按重要程度优先）。 */
export function pickFocusIndex(evaluations: StudyTaskEvaluation[]): number {
  return evaluations.length > 0 ? 0 : -1;
}

export function buildPlan(ctx: StudyPlanContext): StudyPlanResult {
  const todayKey = logicalDayKey(ctx.now);
  const evaluations = evaluateTasks(ctx).filter((evaluation) => isRelevantToday(evaluation, ctx.now));
  const { byZone, globalRemaining } = computeAllCapacities(ctx.zones, ctx.calendar, todayKey, ctx.windows, ctx.usage);
  const grouped: Record<StudyPlanGroupKey, StudyTaskEvaluation[]> = { mustDo: [], canDo: [], deferred: [], atRisk: [] };
  for (const evaluation of evaluations) grouped[classifyTask(evaluation, ctx.now)].push(evaluation);

  const mustDoIds = new Set(grouped.mustDo.map((e) => e.task.id));
  const scheduledEvaluations = [...grouped.mustDo, ...grouped.canDo].sort((a, b) => {
    const priorityA = mustDoIds.has(a.task.id) ? 0 : 1;
    const priorityB = mustDoIds.has(b.task.id) ? 0 : 1;
    if (priorityA !== priorityB) return priorityA - priorityB;
    return compareEvaluations(a, b);
  });
  for (const key of ['mustDo', 'canDo', 'deferred', 'atRisk'] as StudyPlanGroupKey[]) grouped[key].sort(compareEvaluations);

  // 每种模式下的「预算上限」：single 只排第一项，multi 按重要程度权重在同分区内分配。
  const budget = new Map<string, number>();
  if (ctx.mode === 'single') {
    if (scheduledEvaluations.length > 0) budget.set(scheduledEvaluations[0].task.id, scheduledEvaluations[0].remainingMinutes);
  } else {
    for (const zone of ctx.zones) {
      const list = scheduledEvaluations.filter((e) => e.task.zoneId === zone.id && e.remainingMinutes > 0);
      if (list.length === 0) continue;
      const cap = byZone.get(zone.id);
      const totalRemaining = list.reduce((sum, e) => sum + e.remainingMinutes, 0);
      const zoneBudget = Math.min(totalRemaining, Math.max(0, cap ? cap.effectiveMinutes : 0));
      const weights = list.map((e) => IMPORTANCE_SHARE_WEIGHT[e.task.importance] ?? 1);
      const allocations = distributeProportionally(zoneBudget, weights);
      list.forEach((e, index) => budget.set(e.task.id, Math.min(e.remainingMinutes, allocations[index])));
    }
  }

  const todayDayType: StudyDayType = dayTypeOfLogicalKey(todayKey, ctx.calendar);
  const dailyFixed = new Map<string, number>();
  const fixedUsed = new Map<string, number>();
  const zoneCurrentLeft = new Map<string, number>();
  for (const zone of ctx.zones) dailyFixed.set(zone.id, fixedMinutesOf(zone, todayDayType));
  for (const [zoneId, cap] of byZone) {
    fixedUsed.set(zoneId, Math.max(0, ctx.usage.fixedUsedByZone[zoneId] ?? 0));
    zoneCurrentLeft.set(zoneId, Math.max(0, cap.currentRemainingMinutes - globalRemaining));
  }
  let globalLeft = globalRemaining;
  let cursor = ctx.now;
  const planItems = new Map<string, StudyPlanItem>();

  const scheduleAt = (evaluation: StudyTaskEvaluation, start: number): number => {
    const zoneId = evaluation.task.zoneId;
    const quota = dailyFixed.get(zoneId) ?? 0;
    const used = fixedUsed.get(zoneId) ?? 0;
    const fixedLeft = Math.max(0, quota - used);
    const own = zoneCurrentLeft.get(zoneId) ?? 0;
    const available = Math.max(0, Math.max(fixedLeft, own + globalLeft));
    const limit = Math.min(evaluation.remainingMinutes, budget.get(evaluation.task.id) ?? 0);
    const minutes = Math.max(0, Math.min(limit, available));
    if (minutes > 0) {
      fixedUsed.set(zoneId, used + minutes);
      const fromOwn = Math.min(minutes, own);
      const fromGlobal = minutes - fromOwn;
      zoneCurrentLeft.set(zoneId, Math.max(0, own - fromOwn));
      globalLeft = Math.max(0, globalLeft - fromGlobal);
    }
    const end = start + minutes * 60_000;
    planItems.set(evaluation.task.id, {
      task: evaluation.task,
      zone: ctx.zones.find((z) => z.id === zoneId),
      evaluation,
      startAt: start,
      endAt: end,
      scheduledMinutes: minutes,
      allocatedMinutes: budget.get(evaluation.task.id) ?? 0,
      remainingAfterThisSegment: Math.max(0, evaluation.remainingMinutes - minutes),
      truncated: evaluation.remainingMinutes > minutes,
      shortfallMinutes: Math.max(0, evaluation.remainingMinutes - minutes),
    });
    return end;
  };

  // 专注单项：只有第一项拥有预算，其余任务留在分组里排队（scheduledMinutes=0）。
  const waiting = [...scheduledEvaluations];
  while (waiting.length > 0) {
    const readyIndex = waiting.findIndex((evaluation) => evaluation.earliestStart <= cursor);
    if (readyIndex >= 0) {
      const evaluation = waiting.splice(readyIndex, 1)[0];
      cursor = scheduleAt(evaluation, cursor);
      continue;
    }
    let earliest = 0;
    for (let i = 1; i < waiting.length; i += 1) {
      if (waiting[i].earliestStart < waiting[earliest].earliestStart) earliest = i;
    }
    const evaluation = waiting.splice(earliest, 1)[0];
    cursor = scheduleAt(evaluation, Math.max(cursor, evaluation.earliestStart));
  }

  for (const evaluation of grouped.atRisk) {
    const start = Math.max(ctx.now, evaluation.task.earliestStartAt ?? 0);
    planItems.set(evaluation.task.id, {
      task: evaluation.task,
      zone: ctx.zones.find((z) => z.id === evaluation.task.zoneId),
      evaluation,
      startAt: start,
      endAt: start,
      scheduledMinutes: 0,
      allocatedMinutes: 0,
      remainingAfterThisSegment: evaluation.remainingMinutes,
      truncated: true,
      shortfallMinutes: evaluation.remainingMinutes,
    });
  }
  for (const evaluation of grouped.deferred) {
    planItems.set(evaluation.task.id, {
      task: evaluation.task,
      zone: ctx.zones.find((z) => z.id === evaluation.task.zoneId),
      evaluation,
      startAt: ctx.now,
      endAt: ctx.now,
      scheduledMinutes: 0,
      allocatedMinutes: 0,
      remainingAfterThisSegment: evaluation.remainingMinutes,
      truncated: false,
      shortfallMinutes: 0,
    });
  }

  const toItems = (list: StudyTaskEvaluation[]): StudyPlanItem[] =>
    list
      .map((evaluation) => planItems.get(evaluation.task.id))
      .filter((item): item is StudyPlanItem => item !== undefined)
      .sort(comparePlanItems);

  const groups: StudyPlanGroup[] = [
    { key: 'mustDo', title: ctx.mode === 'single' ? '现在 / 今天优先' : '现在 / 今天尽量完成', description: ctx.mode === 'single' ? '按重要程度与截止顺序，一项一项来' : '时间很紧、今天就到期，或已经过了你期望的完成时间', items: toItems(grouped.mustDo) },
    { key: 'canDo', title: '可以完成', description: '今天排得下，时间也还宽裕', items: toItems(grouped.canDo) },
    { key: 'deferred', title: '时间充裕 · 暂不安排', description: '离截止还远，今天不必勉强排进来（临近截止会自动提醒）', items: toItems(grouped.deferred) },
    { key: 'atRisk', title: '可能做不完', description: '按当前可用时间算来不及了 —— 需要加时间、缩范围或改截止', items: toItems(grouped.atRisk) },
  ];

  const segments = [...grouped.mustDo, ...grouped.canDo]
    .map((evaluation) => planItems.get(evaluation.task.id))
    .filter((item): item is StudyPlanItem => item !== undefined && item.scheduledMinutes > 0)
    .sort(comparePlanItems)
    .map((item) => ({
      taskId: item.task.id,
      startAt: item.startAt,
      endAt: item.endAt,
      minutes: item.scheduledMinutes,
      remainingAfterThisSegment: item.remainingAfterThisSegment,
    }));

  return { groups, segments, generatedAt: ctx.now, mode: ctx.mode };
}

export function comparePlanItems(a: StudyPlanItem, b: StudyPlanItem): number {
  if (a.startAt !== b.startAt) return a.startAt - b.startAt;
  return compareEvaluations(a.evaluation, b.evaluation);
}

export function timelineItems(plan: StudyPlanResult): StudyPlanItem[] {
  return plan.groups
    .flatMap((group) => group.items)
    .filter((item) => item.scheduledMinutes > 0)
    .sort((a, b) => a.startAt - b.startAt);
}

export function pickCurrentItem(plan: StudyPlanResult): StudyPlanItem | undefined {
  return timelineItems(plan)[0];
}

export function pickNextItem(plan: StudyPlanResult, currentTaskId: string | undefined): StudyPlanItem | undefined {
  const timeline = timelineItems(plan);
  const index = timeline.findIndex((item) => item.task.id === currentTaskId);
  if (index < 0) return timeline[0];
  return timeline[index + 1];
}

export function countSchedulableItems(plan: StudyPlanResult): number {
  return plan.groups.filter((group) => group.key !== 'atRisk' && group.key !== 'deferred').reduce((sum, group) => sum + group.items.length, 0);
}

export interface TaskProgress {
  investedMinutes: number;
  estimateMinutes: number;
  percent: number;
  overMinutes: number;
}

export function taskProgress(task: { estimateMinutes: number; spentMinutes: number }, pendingMinutes = 0): TaskProgress {
  const estimateMinutes = Math.max(1, Math.round(task.estimateMinutes || 0));
  const investedMinutes = Math.max(0, Math.round(task.spentMinutes || 0)) + Math.max(0, Math.round(pendingMinutes || 0));
  return {
    investedMinutes,
    estimateMinutes,
    percent: Math.min(100, Math.round((investedMinutes / estimateMinutes) * 100)),
    overMinutes: Math.max(0, investedMinutes - estimateMinutes),
  };
}

export function getGroup(plan: StudyPlanResult, key: StudyPlanGroupKey) {
  return plan.groups.find((g) => g.key === key);
}