/**
 * 时间管理仓储：Dexie 事务封装。
 * 所有动作都在事务内重新读取数据、调用纯函数计算、再批量写回。
 */
import { db } from '@/core/db/schema';
import type {
  StudyCalendar,
  StudyDayUsage,
  StudyEvent,
  StudyImportance,
  StudyLinkKind,
  StudyPacing,
  StudyPlanningMode,
  StudyPrefs,
  StudyRecurrenceException,
  StudyRecurrenceRule,
  StudyTask,
  StudyZone,
} from './types';
import {
  DEFAULT_STUDY_PREFS,
  DEFAULT_ZONE_ID,
  EVENT_RETENTION_DAYS,
  START_TIME_OPTIONS,
  UNASSIGNED_ZONE_ID,
  USAGE_RETENTION_DAYS,
  createDefaultZones,
} from './constants';
import { createId } from './id';
import { normalizeCalendar } from './calendar';
import {
  addZoneMinutes,
  applyConsumption,
  clearCurrentTime,
  createEmptyUsage,
  mergeZoneWindows,
} from './capacity';
import {
  createEvent,
  findLastUndoable,
  isUndoable,
  markUndone,
  pruneEvents,
  revertEvent,
} from './events';
import {
  applyEstimateChange,
  getDescendantIds,
  getDirectChildren,
  isLeafTask,
  normalizeEstimates,
  normalizeTaskZones,
  remainingMinutesOf,
  toSafeMinutes,
  reorderSiblings,
} from './taskTree';
import { isTemplate, materializeRecurring } from './recurrence';
import { logicalDayKey, shiftDayKey } from './time';

const PREFS_KEY = 'study.prefs';
const SEEDED_KEY = 'study.seeded';
const TABLES = [
  db.studyZones,
  db.studyTasks,
  db.studyWindows,
  db.studyUsage,
  db.studyEvents,
  db.studyExceptions,
  db.kv,
  db.plans,
] as const;

function tx<T>(fn: () => Promise<T>): Promise<T> {
  // 表数组在 Dexie 运行期是合法的多表事务；类型上做一次宽化。
  return db.transaction('rw', TABLES as unknown as Parameters<typeof db.transaction>[1], fn);
}

export function readPrefsFromRow(row: { value: unknown } | undefined): StudyPrefs {
  const raw = (row?.value ?? {}) as Partial<StudyPrefs>;
  return {
    planningMode: raw.planningMode === 'multi' ? 'multi' : 'single',
    calendar: normalizeCalendar(raw.calendar),
  };
}

export async function loadStudyPrefs(): Promise<StudyPrefs> {
  const row = await db.kv.get(PREFS_KEY);
  return readPrefsFromRow(row);
}

export async function saveStudyPrefs(patch: Partial<StudyPrefs>): Promise<StudyPrefs> {
  const current = await loadStudyPrefs();
  const next: StudyPrefs = {
    planningMode: patch.planningMode === 'multi' || patch.planningMode === 'single' ? patch.planningMode : current.planningMode,
    calendar: patch.calendar ? normalizeCalendar(patch.calendar) : current.calendar,
  };
  await db.kv.put({ key: PREFS_KEY, value: next });
  return next;
}

function withTaskDefaults(task: StudyTask): StudyTask {
  return {
    ...task,
    pacing: task.pacing === 'daily' ? 'daily' : 'spacious',
    plannedDate: task.plannedDate ?? null,
    linkKind: task.linkKind ?? null,
    linkId: task.linkId ?? null,
    recurrence: task.recurrence ?? null,
    seriesId: task.seriesId ?? null,
    occursOn: task.occursOn ?? null,
    overridden: task.overridden ?? false,
  };
}

export interface StudyTaskInput {
  title: string;
  note?: string;
  zoneId: string;
  parentId?: string | null;
  importance?: StudyImportance;
  estimateMinutes?: number;
  earliestStartAt?: number | null;
  softDeadlineAt?: number | null;
  hardDeadlineAt?: number | null;
  recurrence?: StudyRecurrenceRule | null;
  pacing?: StudyPacing;
  plannedDate?: string | null;
  linkKind?: StudyLinkKind | null;
  linkId?: string | null;
}

function buildTask(tasks: StudyTask[], zones: StudyZone[], input: StudyTaskInput, now: number): StudyTask {
  const parentId = input.parentId ?? null;
  const parent = parentId ? tasks.find((t) => t.id === parentId) : undefined;
  const zoneId = parent ? parent.zoneId : input.zoneId;
  const fallbackZone = zones[0]?.id ?? DEFAULT_ZONE_ID;
  const siblings = tasks.filter((t) => t.parentId === parentId);
  const maxOrder = siblings.reduce((max, t) => Math.max(max, t.order), -1);
  const importance: StudyImportance =
    input.importance && ['low', 'medium', 'high', 'critical'].includes(input.importance) ? input.importance : 'medium';
  const recurrence = input.recurrence ?? null;
  return {
    id: createId('task'),
    zoneId: zoneId || fallbackZone,
    parentId,
    title: (input.title ?? '').trim() || '未命名任务',
    note: input.note?.trim() || undefined,
    estimateMinutes: toSafeMinutes(input.estimateMinutes ?? 30),
    spentMinutes: 0,
    actualMinutes: null,
    importance,
    earliestStartAt: input.earliestStartAt ?? null,
    softDeadlineAt: input.softDeadlineAt ?? null,
    hardDeadlineAt: input.hardDeadlineAt ?? null,
    status: 'todo',
    doneAt: null,
    createdAt: now,
    order: maxOrder + 1,
    recurrence,
    seriesId: null,
    occursOn: null,
    overridden: false,
    pacing: input.pacing === 'daily' ? 'daily' : 'spacious',
    plannedDate: input.plannedDate ?? null,
    linkKind: input.linkKind ?? null,
    linkId: input.linkId ?? null,
  };
}

async function getUsage(dayKey: string): Promise<StudyDayUsage> {
  return (await db.studyUsage.get(dayKey)) ?? createEmptyUsage(dayKey);
}

/** 初始化学习工作台数据、物化当天重复任务、裁剪过期记录。可重复调用（幂等）。 */
export async function ensureStudyDay(now: number = Date.now()): Promise<void> {
  await tx(async () => {
    const todayKey = logicalDayKey(now);
    let zones = await db.studyZones.toArray();
    let tasks = (await db.studyTasks.toArray()).map(withTaskDefaults);
    const seeded = await db.kv.get(SEEDED_KEY);
    let dirty = false;
    if (!seeded) {
      if (zones.length === 0) {
        zones = createDefaultZones(now);
        await db.studyZones.bulkPut(zones);
      }
      // 把旧版今日计划（plans 表）一次性迁移成学习任务
      const legacy = await db.plans.toArray();
      const zoneId = zones.find((z) => z.id === DEFAULT_ZONE_ID)?.id ?? zones[0]?.id ?? UNASSIGNED_ZONE_ID;
      const imported: StudyTask[] = [];
      for (const plan of legacy as unknown as Array<{ id: string; title: string; date: string; done: boolean; priority?: string; subject?: string; note?: string; createdAt?: number }>) {
        imported.push({
          id: createId('task'),
          zoneId,
          parentId: null,
          title: (plan.title ?? '').trim() || '未命名任务',
          note: plan.note,
          estimateMinutes: 30,
          spentMinutes: plan.done ? 30 : 0,
          actualMinutes: plan.done ? 30 : null,
          importance: plan.priority === 'high' ? 'high' : plan.priority === 'low' ? 'low' : 'medium',
          earliestStartAt: null,
          softDeadlineAt: null,
          hardDeadlineAt: null,
          status: plan.done ? 'done' : 'todo',
          doneAt: plan.done ? now : null,
          createdAt: plan.createdAt ?? now,
          order: imported.length,
          recurrence: null,
          seriesId: null,
          occursOn: null,
          overridden: false,
          pacing: 'daily',
          plannedDate: plan.date ?? todayKey,
          linkKind: null,
          linkId: null,
        });
      }
      if (imported.length > 0) tasks = [...tasks, ...imported];
      await db.kv.put({ key: SEEDED_KEY, value: true });
      dirty = true;
    }
    const exceptions = await db.studyExceptions.toArray();
    const materialized = materializeRecurring(tasks, exceptions, todayKey, now);
    if (materialized.created.length > 0) {
      tasks = materialized.tasks;
      dirty = true;
    }
    if (dirty) {
      tasks = normalizeTaskZones(normalizeEstimates(tasks));
      await db.studyTasks.bulkPut(tasks);
    }
    if (!(await db.studyUsage.get(todayKey))) {
      await db.studyUsage.put(createEmptyUsage(todayKey));
    }
    // 裁剪过量历史：事件保留 90 天，用量保留 14 天
    const events = await db.studyEvents.toArray();
    const pruned = pruneEvents(events, todayKey, EVENT_RETENTION_DAYS);
    if (pruned.length !== events.length) {
      const keep = new Set(pruned.map((e) => e.id));
      const removed = events.filter((e) => !keep.has(e.id)).map((e) => e.id);
      if (removed.length > 0) await db.studyEvents.bulkDelete(removed);
    }
    const cutoffKey = shiftDayKey(todayKey, -USAGE_RETENTION_DAYS);
    const oldUsageKeys = (await db.studyUsage.toArray()).map((u) => u.dayKey).filter((k) => k < cutoffKey);
    if (oldUsageKeys.length > 0) await db.studyUsage.bulkDelete(oldUsageKeys);
  });
}

export interface StudyZoneInput {
  name: string;
  workdayMinutes: number;
  holidayMinutes: number;
  color?: string;
  icon?: string;
}

const ZONE_COLORS = ['#4f6ef7', '#e06c4f', '#3fa66b', '#b06cd9', '#d99a2b', '#2f9bb5'];

export async function addZone(input: StudyZoneInput, now: number = Date.now()): Promise<StudyZone> {
  return tx(async () => {
    const zones = await db.studyZones.toArray();
    const zone: StudyZone = {
      id: createId('zone'),
      name: input.name.trim() || '未命名分区',
      color: input.color || ZONE_COLORS[zones.length % ZONE_COLORS.length],
      icon: input.icon,
      workdayMinutes: toSafeMinutes(input.workdayMinutes),
      holidayMinutes: toSafeMinutes(input.holidayMinutes),
      createdAt: now,
    };
    await db.studyZones.put(zone);
    return zone;
  });
}

export async function updateZone(id: string, patch: Partial<StudyZoneInput>): Promise<void> {
  await tx(async () => {
    const zone = await db.studyZones.get(id);
    if (!zone) return;
    const next: StudyZone = {
      ...zone,
      name: patch.name !== undefined ? patch.name.trim() || '未命名分区' : zone.name,
      color: patch.color ?? zone.color,
      icon: patch.icon ?? zone.icon,
      workdayMinutes: patch.workdayMinutes !== undefined ? toSafeMinutes(patch.workdayMinutes) : zone.workdayMinutes,
      holidayMinutes: patch.holidayMinutes !== undefined ? toSafeMinutes(patch.holidayMinutes) : zone.holidayMinutes,
    };
    await db.studyZones.put(next);
  });
}

export async function deleteZone(id: string, mode: 'moveToUnassigned' | 'delete' = 'moveToUnassigned'): Promise<void> {
  if (id === UNASSIGNED_ZONE_ID) return;
  await tx(async () => {
    const zones = await db.studyZones.toArray();
    if (!zones.some((z) => z.id === id)) return;
    let tasks = await db.studyTasks.toArray();
    let windows = await db.studyWindows.toArray();
    if (mode === 'moveToUnassigned') {
      if (!zones.some((z) => z.id === UNASSIGNED_ZONE_ID)) {
        const fallback = createDefaultZones(Date.now()).find((z) => z.id === UNASSIGNED_ZONE_ID) as StudyZone;
        await db.studyZones.put(fallback);
      }
      tasks = tasks.map((t) => (t.zoneId === id ? { ...t, zoneId: UNASSIGNED_ZONE_ID } : t));
      windows = mergeZoneWindows(windows.map((w) => (w.zoneId === id ? { ...w, zoneId: UNASSIGNED_ZONE_ID } : w)));
    } else {
      tasks = tasks.map((t) => (t.zoneId === id ? { ...t, zoneId: UNASSIGNED_ZONE_ID } : t));
      windows = windows.filter((w) => w.zoneId !== id);
    }
    await db.studyTasks.bulkPut(tasks);
    await db.studyWindows.clear();
    if (windows.length > 0) await db.studyWindows.bulkPut(windows);
    await db.studyZones.delete(id);
  });
}

export async function addTime(zoneId: string | null, minutes: number, now: number = Date.now()): Promise<void> {
  const amount = Math.max(0, Math.round(minutes || 0));
  if (amount <= 0) return;
  await tx(async () => {
    const windows = await db.studyWindows.toArray();
    const next = addZoneMinutes(windows, zoneId, amount, now);
    const touched = next.find((w) => w.zoneId === zoneId);
    const event = createEvent({
      kind: 'addTime',
      zoneId,
      minutes: amount,
      dayKey: logicalDayKey(now),
      at: now,
      windowId: touched?.id,
      note: `增加可用时间 ${amount} 分钟`,
    });
    await db.studyWindows.clear();
    await db.studyWindows.bulkPut(next);
    await db.studyEvents.put(event);
  });
}

export async function removeZoneTime(zoneId: string | null): Promise<void> {
  await tx(async () => {
    const windows = await db.studyWindows.toArray();
    const next = windows.filter((w) => w.zoneId !== zoneId);
    await db.studyWindows.clear();
    if (next.length > 0) await db.studyWindows.bulkPut(next);
  });
}

/** 离开 / 清空当前额度（可撤销）。scope: 'all' 或分区 id 或 'global'（全体窗口）。 */
export async function clearTime(scope: 'all' | string = 'all', now: number = Date.now()): Promise<boolean> {
  return tx(async () => {
    const windows = await db.studyWindows.toArray();
    const result = clearCurrentTime(windows, scope);
    if (result.clearedMinutes <= 0) return false;
    const event = createEvent({
      kind: 'leave',
      zoneId: scope === 'all' || scope === 'global' ? null : scope,
      minutes: result.clearedMinutes,
      dayKey: logicalDayKey(now),
      at: now,
      windowDeltas: result.details.map((d) => ({ windowId: d.windowId, minutes: d.minutes })),
      note: '离开，清空当前额度',
    });
    await db.studyWindows.clear();
    await db.studyWindows.bulkPut(result.windows);
    await db.studyEvents.put(event);
    return true;
  });
}

export async function addTask(input: StudyTaskInput, now: number = Date.now()): Promise<StudyTask> {
  return tx(async () => {
    const zones = await db.studyZones.toArray();
    let tasks = (await db.studyTasks.toArray()).map(withTaskDefaults);
    const task = buildTask(tasks, zones, input, now);
    tasks = normalizeTaskZones(normalizeEstimates([...tasks, task]));
    await db.studyTasks.bulkPut(tasks);
    return tasks.find((t) => t.id === task.id) ?? task;
  });
}

export interface StudyTaskPatch {
  title?: string;
  note?: string;
  zoneId?: string;
  importance?: StudyImportance;
  estimateMinutes?: number;
  earliestStartAt?: number | null;
  softDeadlineAt?: number | null;
  hardDeadlineAt?: number | null;
  pacing?: StudyPacing;
  plannedDate?: string | null;
  recurrence?: StudyRecurrenceRule | null;
}

export async function updateTask(id: string, patch: StudyTaskPatch, now: number = Date.now()): Promise<void> {
  await tx(async () => {
    let tasks = (await db.studyTasks.toArray()).map(withTaskDefaults);
    const target = tasks.find((t) => t.id === id);
    if (!target) return;
    const isChild = target.parentId !== null;
    tasks = tasks.map((t) => {
      if (t.id !== id) return t;
      const next: StudyTask = {
        ...t,
        title: patch.title !== undefined ? patch.title.trim() || t.title : t.title,
        note: patch.note !== undefined ? patch.note.trim() || undefined : t.note,
        importance: patch.importance ?? t.importance,
        earliestStartAt: patch.earliestStartAt !== undefined ? patch.earliestStartAt : t.earliestStartAt,
        softDeadlineAt: patch.softDeadlineAt !== undefined ? patch.softDeadlineAt : t.softDeadlineAt,
        hardDeadlineAt: patch.hardDeadlineAt !== undefined ? patch.hardDeadlineAt : t.hardDeadlineAt,
        pacing: patch.pacing ?? t.pacing,
        plannedDate: patch.plannedDate !== undefined ? patch.plannedDate : t.plannedDate,
        recurrence: patch.recurrence !== undefined ? patch.recurrence : t.recurrence,
        overridden: t.seriesId !== null ? true : t.overridden,
      };
      if (t.seriesId !== null && patch.recurrence === undefined) next.recurrence = null;
      return next;
    });
    if (patch.zoneId !== undefined && !isChild) {
      const subtree = new Set(getDescendantIds(tasks, id));
      subtree.add(id);
      tasks = tasks.map((t) => (subtree.has(t.id) ? { ...t, zoneId: patch.zoneId as string } : t));
    }
    if (patch.estimateMinutes !== undefined) {
      tasks = applyEstimateChange(tasks, id, patch.estimateMinutes);
    }
    tasks = normalizeTaskZones(normalizeEstimates(tasks));
    await db.studyTasks.bulkPut(tasks);
  });
}

export async function deleteTask(id: string): Promise<void> {
  await tx(async () => {
    const tasks = await db.studyTasks.toArray();
    const target = tasks.find((t) => t.id === id);
    if (!target) return;
    const removed = new Set([id, ...getDescendantIds(tasks, id)]);
    const nextTasks = normalizeEstimates(tasks.filter((t) => !removed.has(t.id)));
    await db.studyTasks.bulkPut(nextTasks);
    await db.studyTasks.bulkDelete(Array.from(removed));
    if (target.seriesId !== null && target.occursOn !== null) {
      const exception: StudyRecurrenceException = { seriesId: target.seriesId, dayKey: target.occursOn, kind: 'deleted' };
      await db.studyExceptions.put(exception);
    }
    if (isTemplate(target)) {
      const exceptions = await db.studyExceptions.toArray();
      const own = exceptions.filter((e) => e.seriesId === target.id).map((e) => [e.seriesId, e.dayKey] as [string, string]);
      if (own.length > 0) await db.studyExceptions.bulkDelete(own);
    }
    const events = await db.studyEvents.toArray();
    const stale = events.filter((e) => e.taskId && removed.has(e.taskId)).map((e) => e.id);
    if (stale.length > 0) await db.studyEvents.bulkDelete(stale);
  });
}

export async function skipRecurringInstance(taskId: string): Promise<void> {
  await tx(async () => {
    const tasks = await db.studyTasks.toArray();
    const target = tasks.find((t) => t.id === taskId);
    if (!target || target.seriesId === null || target.occursOn === null) return;
    const removed = new Set([taskId, ...getDescendantIds(tasks, taskId)]);
    await db.studyTasks.bulkDelete(Array.from(removed));
    await db.studyExceptions.put({ seriesId: target.seriesId, dayKey: target.occursOn, kind: 'skip' });
  });
}

export async function setTaskEstimate(id: string, minutes: number): Promise<void> {
  await tx(async () => {
    const tasks = await db.studyTasks.toArray();
    const next = normalizeEstimates(applyEstimateChange(tasks.map(withTaskDefaults), id, minutes));
    await db.studyTasks.bulkPut(next);
  });
}

/** 同级排序：把任务挪到同级 beforeTaskId 之前（null = 移到最后）；返回是否真的发生了变化。 */
export async function reorderTask(taskId: string, beforeTaskId: string | null): Promise<boolean> {
  return tx(async () => {
    const tasks = (await db.studyTasks.toArray()).map(withTaskDefaults);
    const next = reorderSiblings(tasks, taskId, beforeTaskId);
    if (next === tasks) return false;
    await db.studyTasks.bulkPut(normalizeTaskZones(normalizeEstimates(next)));
    return true;
  });
}

async function runUndo(eventId: string, now: number): Promise<boolean> {
  return tx(async () => {
    const events = (await db.studyEvents.toArray()).sort((a, b) => a.at - b.at);
    const event = events.find((e) => e.id === eventId);
    if (!event || !isUndoable(event)) return false;
    const windows = await db.studyWindows.toArray();
    const usageRows = await db.studyUsage.toArray();
    const usageByDay: Record<string, StudyDayUsage> = {};
    for (const row of usageRows) usageByDay[row.dayKey] = row;
    const result = revertEvent(windows, usageByDay, event);
    if (!result.ok) return false;
    await db.studyWindows.clear();
    if (result.windows.length > 0) await db.studyWindows.bulkPut(result.windows);
    if (result.usageByDay[event.dayKey]) await db.studyUsage.put(result.usageByDay[event.dayKey]);
    await db.studyEvents.put({ ...event, undoneAt: now });
    if (event.taskId && (event.kind === 'progress' || event.kind === 'complete')) {
      let tasks = (await db.studyTasks.toArray()).map(withTaskDefaults);
      const target = tasks.find((t) => t.id === event.taskId);
      if (target) {
        const spent = Math.max(0, Math.round((target.spentMinutes || 0) - event.minutes));
        tasks = tasks.map((t) =>
          t.id === target.id
            ? { ...t, spentMinutes: spent, actualMinutes: null, status: spent > 0 ? 'doing' : 'todo', doneAt: null }
            : t,
        );
        tasks = normalizeTaskZones(normalizeEstimates(tasks));
        await db.studyTasks.bulkPut(tasks);
      }
    }
    return true;
  });
}

export async function undoEvent(eventId: string, now: number = Date.now()): Promise<boolean> {
  return runUndo(eventId, now);
}

export async function undoLast(now: number = Date.now()): Promise<boolean> {
  const events = (await db.studyEvents.toArray()).sort((a, b) => a.at - b.at);
  const event = findLastUndoable(events);
  if (!event) return false;
  return runUndo(event.id, now);
}

export async function progressTask(id: string, minutes: number, now: number = Date.now()): Promise<boolean> {
  return tx(async () => {
    const tasks = (await db.studyTasks.toArray()).map(withTaskDefaults);
    const target = tasks.find((t) => t.id === id);
    if (!target || target.status === 'done' || isTemplate(target) || !isLeafTask(tasks, id)) return false;
    const amount = Math.max(0, Math.round(minutes || 0));
    if (amount <= 0) return false;
    const dayKey = logicalDayKey(now);
    const windows = await db.studyWindows.toArray();
    const usage = await getUsage(dayKey);
    const result = applyConsumption(windows, usage, target.zoneId, amount);
    const event = createEvent({
      kind: 'progress',
      taskId: id,
      zoneId: target.zoneId,
      minutes: amount,
      dayKey,
      at: now,
      windowDeltas: result.plan.windowDeltas,
      shortfallMinutes: result.plan.shortfallMinutes,
    });
    const nextTasks = normalizeTaskZones(
      normalizeEstimates(
        tasks.map((t) =>
          t.id === id
            ? { ...t, spentMinutes: Math.max(0, Math.round(t.spentMinutes || 0)) + amount, status: 'doing' as const }
            : t,
        ),
      ),
    );
    await db.studyWindows.clear();
    if (result.windows.length > 0) await db.studyWindows.bulkPut(result.windows);
    await db.studyUsage.put(result.usage);
    await db.studyEvents.put(event);
    await db.studyTasks.bulkPut(nextTasks);
    return true;
  });
}

export async function completeTask(id: string, actualMinutes?: number, now: number = Date.now()): Promise<boolean> {
  return tx(async () => {
    const tasks = (await db.studyTasks.toArray()).map(withTaskDefaults);
    const target = tasks.find((t) => t.id === id);
    if (!target || target.status === 'done' || isTemplate(target)) return false;
    const children = getDirectChildren(tasks, id);
    if (children.length > 0 && children.some((c) => c.status !== 'done')) return false;
    const isParent = children.length > 0;
    const finalMinutes = isParent ? 0 : actualMinutes === undefined ? remainingMinutesOf(target) : Math.max(0, Math.round(actualMinutes));
    const dayKey = logicalDayKey(now);
    const windows = await db.studyWindows.toArray();
    const usage = await getUsage(dayKey);
    const result = applyConsumption(windows, usage, target.zoneId, finalMinutes);
    const event = createEvent({
      kind: 'complete',
      taskId: id,
      zoneId: target.zoneId,
      minutes: finalMinutes,
      dayKey,
      at: now,
      windowDeltas: result.plan.windowDeltas,
      shortfallMinutes: result.plan.shortfallMinutes,
    });
    const spentAfter = isParent ? Math.max(0, Math.round(target.spentMinutes || 0)) : Math.max(0, Math.round(target.spentMinutes || 0)) + finalMinutes;
    const nextTasks = normalizeTaskZones(
      normalizeEstimates(
        tasks.map((t) =>
          t.id === id
            ? { ...t, spentMinutes: spentAfter, actualMinutes: spentAfter, status: 'done' as const, doneAt: now }
            : t,
        ),
      ),
    );
    await db.studyWindows.clear();
    if (result.windows.length > 0) await db.studyWindows.bulkPut(result.windows);
    await db.studyUsage.put(result.usage);
    await db.studyEvents.put(event);
    await db.studyTasks.bulkPut(nextTasks);
    return true;
  });
}

/** 一键把试卷 / 笔记 / 错题加入计划（同来源未完成则去重）。 */
export async function addSourceToPlan(
  kind: StudyLinkKind,
  sourceId: string,
  title: string,
  options: { estimateMinutes?: number; importance?: StudyImportance; zoneId?: string; pacing?: StudyPacing } = {},
  now: number = Date.now(),
): Promise<{ added: boolean; taskId?: string }> {
  return tx(async () => {
    const rawTasks = await db.studyTasks.toArray();
    const existing = rawTasks.find((t) => t.linkKind === kind && t.linkId === sourceId && t.status !== 'done');
    if (existing) return { added: false, taskId: existing.id };
    const zones = await db.studyZones.toArray();
    const defaults =
      kind === 'paper'
        ? { estimateMinutes: 30, importance: 'medium' as StudyImportance }
        : kind === 'note'
          ? { estimateMinutes: 15, importance: 'medium' as StudyImportance }
          : { estimateMinutes: 10, importance: 'high' as StudyImportance };
    const zoneId = options.zoneId ?? (zones.find((z) => z.id === DEFAULT_ZONE_ID)?.id ?? zones[0]?.id ?? UNASSIGNED_ZONE_ID);
    let tasks = rawTasks.map(withTaskDefaults);
    const task = buildTask(
      tasks,
      zones,
      {
        title,
        zoneId,
        importance: options.importance ?? defaults.importance,
        estimateMinutes: options.estimateMinutes ?? defaults.estimateMinutes,
        pacing: options.pacing ?? 'daily',
        plannedDate: logicalDayKey(now),
        linkKind: kind,
        linkId: sourceId,
      },
      now,
    );
    tasks = normalizeTaskZones(normalizeEstimates([...tasks, task]));
    await db.studyTasks.bulkPut(tasks);
    return { added: true, taskId: task.id };
  });
}

export const STUDY_ADD_TIME_OPTIONS = START_TIME_OPTIONS;
export type { StudyCalendar, StudyPlanningMode, StudyEvent };
