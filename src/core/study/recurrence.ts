/**
 * 重复任务（设计说明书 §4.8）：模板 + 当天物化。
 *
 * 关键约定：
 *  - 模板（recurrence 非空且 seriesId 为 null）**不参与排程**，只在任务树里作为「规矩」存在；
 *  - 每个逻辑日 04:00 后为当天生成一条实例（普通任务），任务树 / 推进 / 完成 / 撤销全部沿用既有逻辑；
 *  - 生成是**幂等**的：seriesId + occursOn 唯一，重复调用不会生成第二条；
 *  - 只生成当天，**不回溯历史**（多日没打开不会补一堆任务污染统计）；
 *  - 跳过 / 删除某天的实例会写进例外表，之后不会再生成那一天。
 */

import type { StudyRecurrenceException, StudyRecurrenceRule, StudyTask } from './types';
import { createId } from './id';
import { LOGICAL_DAY_START_HOUR, HOUR_MS, logicalDayKey, parseLogicalDayKey } from './time';

/** 是否是一条重复模板。 */
export function isTemplate(task: StudyTask): boolean {
  return task.recurrence !== null && task.seriesId === null;
}

/** 是否是一条「某天的重复实例」。 */
export function isInstance(task: StudyTask): boolean {
  return task.seriesId !== null;
}

/** 把规则里的 'HH:mm' 映射到某个逻辑日上的时间戳：< 04:00 视为次日凌晨。 */
export function timeOnLogicalDay(dayKey: string, hhmm: string | null | undefined): number | null {
  if (!hhmm) return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return null;
  const hour = Math.min(23, Math.max(0, Number(match[1])));
  const minute = Math.min(59, Math.max(0, Number(match[2])));
  const dayStart = parseLogicalDayKey(dayKey);
  const offset = (hour - LOGICAL_DAY_START_HOUR + 24) % 24;
  return dayStart + offset * HOUR_MS + minute * 60_000;
}

/** 规则的中文描述，例如「每天」「每 2 天」「每周一、三、五」。 */
export function describeRule(rule: StudyRecurrenceRule, createdAt?: number): string {
  const weekdayNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const interval = Math.max(1, Math.round(rule.interval || 1));
  let base = '';
  if (rule.freq === 'daily') base = interval === 1 ? '每天' : `每 ${interval} 天`;
  else if (rule.freq === 'weekly') {
    const days = (rule.byWeekday ?? []).slice().sort((a, b) => a - b).map((d) => weekdayNames[((d % 7) + 7) % 7]);
    const prefix = interval === 1 ? '每周' : `每 ${interval} 周`;
    base = days.length > 0 ? `${prefix}${days.join('、')}` : prefix;
  } else {
    base = interval === 1 ? '每月' : `每 ${interval} 月`;
    // 创建日 ≥ 29 号时说明短月怎么处理，免得用户以为"这个月漏了"（M21）
    if (createdAt !== undefined) {
      const day = new Date(createdAt).getDate();
      if (day >= 29) base += ` ${day} 号（小月自动落到月末）`;
    }
  }
  const parts = [base];
  if (rule.softAt) parts.push(`${rule.softAt} 前想做`);
  if (rule.dueAt) parts.push(`${rule.dueAt} 前必须完成`);
  if (rule.until) parts.push(`到 ${rule.until} 为止`);
  return parts.join(' · ');
}

/** 两个逻辑日 key 相差多少天（按 04:00 起点算）。 */
function dayDiff(fromKey: string, toKey: string): number {
  return Math.round((parseLogicalDayKey(toKey) - parseLogicalDayKey(fromKey)) / (24 * HOUR_MS));
}

/**
 * 判断某个逻辑日是否命中规则。
 * @param createdAt 模板创建时间 —— 只从创建当天起算，不会凭空回溯出更早的实例。
 */
export function shouldOccurOn(rule: StudyRecurrenceRule, dayKey: string, createdAt: number): boolean {
  if (rule.until && dayKey > rule.until) return false;
  const createdKey = logicalDayKey(createdAt);
  if (dayKey < createdKey) return false;
  const diff = dayDiff(createdKey, dayKey);
  if (diff < 0) return false;

  const interval = Math.max(1, Math.round(rule.interval || 1));
  if (rule.freq === 'daily') return diff % interval === 0;
  if (rule.freq === 'weekly') {
    const weekday = new Date(parseLogicalDayKey(dayKey)).getDay();
    const days = rule.byWeekday && rule.byWeekday.length > 0 ? rule.byWeekday : [new Date(parseLogicalDayKey(createdKey)).getDay()];
    if (days.indexOf(weekday) < 0) return false;
    if (interval === 1) return true;
    // 每 N 周：以创建周为第 0 周
    const weekDiff = Math.floor(diff / 7);
    return weekDiff % interval === 0;
  }
  // monthly：按「每月同一天」处理，遇到短月**顺延到该月最后一天**（M21）
  const created = new Date(parseLogicalDayKey(createdKey));
  const target = new Date(parseLogicalDayKey(dayKey));
  const monthDiff = (target.getFullYear() - created.getFullYear()) * 12 + (target.getMonth() - created.getMonth());
  if (monthDiff < 0 || monthDiff % interval !== 0) return false;
  return target.getDate() === monthlyOccurrenceDay(created.getDate(), target.getFullYear(), target.getMonth());
}

/**
 * 每月规则在某个月里实际落在哪一天（M21 短月结转）。
 *
 * 规则：想落的那一天那个月没有（比如 31 号遇到 2 月），就落到**该月最后一天**。
 * 不这么做的话，「每月 31 号」的任务在 2 月会整月消失 —— 用户看到的是"这个月漏了一次"。
 *
 * @param desiredDay 规则想要的日号（一般取模板创建那天的日号）
 * @param year 目标年份
 * @param month 目标月份（0 = 一月，与 Date 一致）
 */
export function monthlyOccurrenceDay(desiredDay: number, year: number, month: number): number {
  const lastDay = new Date(year, month + 1, 0).getDate();
  return Math.min(Math.max(1, Math.round(desiredDay)), lastDay);
}

/** 物化结果。 */
export interface MaterializeResult {
  tasks: StudyTask[];
  /** 本次新建的实例（用于 UI 提示或统计）。 */
  created: StudyTask[];
}

/**
 * 为某个逻辑日生成缺失的重复实例（幂等）。
 *
 * @param tasks 当前任务列表（含模板与历史实例）
 * @param exceptions 例外表（跳过 / 删除过的日子）
 * @param dayKey 目标逻辑日
 * @param now 当前时间戳
 */
export function materializeRecurring(
  tasks: StudyTask[],
  exceptions: StudyRecurrenceException[],
  dayKey: string,
  now: number,
): MaterializeResult {
  const templates = tasks.filter(isTemplate);
  if (templates.length === 0) return { tasks, created: [] };

  const exceptionKeys = new Set(exceptions.map((item) => `${item.seriesId}@${item.dayKey}`));
  const existingKeys = new Set(
    tasks.filter(isInstance).map((task) => `${task.seriesId}@${task.occursOn}`),
  );

  const created: StudyTask[] = [];
  for (const template of templates) {
    const rule = template.recurrence;
    if (!rule) continue;
    const key = `${template.id}@${dayKey}`;
    if (exceptionKeys.has(key) || existingKeys.has(key)) continue;
    if (!shouldOccurOn(rule, dayKey, template.createdAt)) continue;

    // 只在当天还没有同名实例时生成
    const siblings = tasks.filter((task) => task.parentId === template.parentId);
    const nextOrder = siblings.reduce((max, task) => Math.max(max, task.order), -1) + 1;

    created.push({
      ...template,
      id: createId('task'),
      title: template.title,
      note: template.note,
      estimateMinutes: Math.max(0, Math.round(template.estimateMinutes)),
      spentMinutes: 0,
      actualMinutes: null,
      softDeadlineAt: timeOnLogicalDay(dayKey, rule.softAt),
      hardDeadlineAt: timeOnLogicalDay(dayKey, rule.dueAt),
      status: 'todo',
      doneAt: null,
      createdAt: now,
      order: nextOrder,
      recurrence: null,
      seriesId: template.id,
      occursOn: dayKey,
      overridden: false,
    });
  }

  if (created.length === 0) return { tasks, created: [] };
  return { tasks: [...tasks, ...created], created };
}

/** 取某个逻辑日里由重复规则生成的实例。 */
export function listInstancesOn(tasks: StudyTask[], dayKey: string): StudyTask[] {
  return tasks.filter((task) => isInstance(task) && task.occursOn === dayKey);
}

/** 取模板对应的实例（可能不存在）。 */
export function findInstance(tasks: StudyTask[], seriesId: string, dayKey: string): StudyTask | undefined {
  return tasks.find((task) => task.seriesId === seriesId && task.occursOn === dayKey);
}
