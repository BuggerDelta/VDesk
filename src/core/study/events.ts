/** 记账事件流：进度的可撤销依据、今日投入汇总的来源。 */
import type {
  StudyDayUsage,
  StudyEvent,
  StudyEventKind,
  StudyTimeWindow,
} from './types';
import { createId } from './id';
import { createEmptyUsage, restoreClearedTime, updateZoneUsage } from './capacity';
import { parseLogicalDayKey } from './time';

export const UNDOABLE_KINDS: StudyEventKind[] = ['progress', 'complete', 'leave'];

export interface EventInput {
  kind: StudyEventKind;
  zoneId: string | null;
  minutes: number;
  dayKey: string;
  taskId?: string;
  windowDeltas?: { windowId: string; minutes: number }[];
  shortfallMinutes?: number;
  windowId?: string;
  note?: string;
  at?: number;
}

export function createEvent(input: EventInput): StudyEvent {
  return {
    id: createId('evt'),
    kind: input.kind,
    taskId: input.taskId,
    zoneId: input.zoneId,
    minutes: Math.max(0, Math.round(input.minutes || 0)),
    dayKey: input.dayKey,
    at: input.at ?? Date.now(),
    windowDeltas: input.windowDeltas ? input.windowDeltas.map((d) => ({ ...d })) : [],
    shortfallMinutes: Math.max(0, Math.round(input.shortfallMinutes ?? 0)),
    windowId: input.windowId,
    undoneAt: null,
    note: input.note,
  };
}

export function isUndoable(event: StudyEvent): boolean {
  return event.undoneAt === null && UNDOABLE_KINDS.indexOf(event.kind) >= 0;
}

export function isActive(event: StudyEvent): boolean {
  return event.undoneAt === null;
}

export function findLastUndoable(events: StudyEvent[], predicate?: (event: StudyEvent) => boolean): StudyEvent | undefined {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (!isUndoable(event)) continue;
    if (predicate && !predicate(event)) continue;
    return event;
  }
  return undefined;
}

export function findLastUndoableForTask(events: StudyEvent[], taskId: string): StudyEvent | undefined {
  return findLastUndoable(events, (event) => event.taskId === taskId);
}

export function markUndone(events: StudyEvent[], eventId: string, at: number): StudyEvent[] {
  return events.map((event) => (event.id === eventId ? { ...event, undoneAt: at } : event));
}

export interface RevertOutcome {
  windows: StudyTimeWindow[];
  usageByDay: Record<string, StudyDayUsage>;
  ok: boolean;
}

export function revertEvent(
  windows: StudyTimeWindow[],
  usageByDay: Record<string, StudyDayUsage>,
  event: StudyEvent,
): RevertOutcome {
  if (!isUndoable(event)) return { windows, usageByDay, ok: false };
  if (event.kind === 'leave') {
    const restored = restoreClearedTime(
      windows,
      event.windowDeltas.map((delta) => ({ windowId: delta.windowId, minutes: delta.minutes })),
    );
    return { windows: restored, usageByDay, ok: true };
  }
  const deltaMap = new Map<string, number>();
  for (const delta of event.windowDeltas) deltaMap.set(delta.windowId, (deltaMap.get(delta.windowId) ?? 0) + delta.minutes);
  const refundedWindows = windows.map((w) => {
    const give = deltaMap.get(w.id) ?? 0;
    return give > 0 ? { ...w, remainMinutes: Math.max(0, w.remainMinutes + give) } : w;
  });
  const day = usageByDay[event.dayKey] ?? createEmptyUsage(event.dayKey);
  const nextDay = event.zoneId === null ? day : updateZoneUsage(day, event.zoneId, -event.minutes);
  return { windows: refundedWindows, usageByDay: { ...usageByDay, [event.dayKey]: nextDay }, ok: true };
}

export function listActiveEvents(events: StudyEvent[], dayKey: string): StudyEvent[] {
  return events.filter((event) => event.dayKey === dayKey && isActive(event));
}

export function sumInvestedMinutes(events: StudyEvent[], dayKey: string, zoneId?: string): number {
  return listActiveEvents(events, dayKey)
    .filter((event) => event.kind === 'complete' || event.kind === 'progress')
    .filter((event) => (zoneId === undefined ? true : event.zoneId === zoneId))
    .reduce((sum, event) => sum + event.minutes, 0);
}

export function sumClearedMinutes(events: StudyEvent[], dayKey: string): number {
  return listActiveEvents(events, dayKey).filter((e) => e.kind === 'leave').reduce((sum, e) => sum + e.minutes, 0);
}

export function sumAddedMinutes(events: StudyEvent[], dayKey: string): number {
  return listActiveEvents(events, dayKey).filter((e) => e.kind === 'addTime').reduce((sum, e) => sum + e.minutes, 0);
}

export function pruneEvents(events: StudyEvent[], todayKey: string, retentionDays: number): StudyEvent[] {
  const cutoff = parseLogicalDayKey(todayKey) - retentionDays * 24 * 60 * 60 * 1000;
  return events.filter((event) => event.dayKey === todayKey || parseLogicalDayKey(event.dayKey) >= cutoff);
}
