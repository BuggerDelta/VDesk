/**
 * 双池容量模型：固定池（按工作日/节假日固定额度，按逻辑日重置、允许超额）+ 当前池（专属 + 全体窗口，永不过期）。
 * 此刻可投入 effective = max(固定池剩余, 当前池剩余)。
 */
import type {
  StudyCalendar,
  StudyDayUsage,
  StudyDayType,
  StudyTimeWindow,
  StudyZone,
  StudyZoneCapacity,
} from './types';
import { createId } from './id';
import { dayTypeOfLogicalKey, fixedMinutesOf } from './calendar';

export function createTimeWindow(zoneId: string | null, minutes: number, now: number = Date.now()): StudyTimeWindow {
  const total = Math.max(0, Math.round(minutes || 0));
  return { id: createId('win'), zoneId, totalMinutes: total, remainMinutes: total, clearedMinutes: 0, createdAt: now };
}

export function getZoneUsedMinutes(usage: StudyDayUsage, zoneId: string): number {
  return Math.max(0, usage.fixedUsedByZone[zoneId] ?? 0);
}

export function sumZoneCurrentMinutes(windows: StudyTimeWindow[], zoneId: string): number {
  return windows.filter((w) => w.zoneId === zoneId).reduce((sum, w) => sum + Math.max(0, w.remainMinutes), 0);
}

export function sumGlobalCurrentMinutes(windows: StudyTimeWindow[]): number {
  return windows.filter((w) => w.zoneId === null).reduce((sum, w) => sum + Math.max(0, w.remainMinutes), 0);
}

export function sumAllCurrentMinutes(windows: StudyTimeWindow[]): number {
  return windows.reduce((sum, w) => sum + Math.max(0, w.remainMinutes), 0);
}

/** 同一分区的多段窗口合并为一条（额度累加，createdAt 取最早）。 */
export function mergeZoneWindows(windows: StudyTimeWindow[]): StudyTimeWindow[] {
  const merged: StudyTimeWindow[] = [];
  const indexByZone = new Map<string, number>();
  for (const window of windows) {
    const key = window.zoneId ?? '__global__';
    const existingIndex = indexByZone.get(key);
    if (existingIndex === undefined) {
      indexByZone.set(key, merged.length);
      merged.push({ ...window });
      continue;
    }
    const existing = merged[existingIndex];
    merged[existingIndex] = {
      ...existing,
      totalMinutes: existing.totalMinutes + window.totalMinutes,
      remainMinutes: existing.remainMinutes + window.remainMinutes,
      clearedMinutes: existing.clearedMinutes + window.clearedMinutes,
      createdAt: Math.min(existing.createdAt, window.createdAt),
    };
  }
  return merged;
}

export function addZoneMinutes(
  windows: StudyTimeWindow[],
  zoneId: string | null,
  minutes: number,
  now: number = Date.now(),
): StudyTimeWindow[] {
  return mergeZoneWindows([...windows, createTimeWindow(zoneId, minutes, now)]);
}

export function computeZoneCapacity(
  zone: StudyZone,
  dayType: StudyDayType,
  windows: StudyTimeWindow[],
  usage: StudyDayUsage,
  globalRemaining: number,
): StudyZoneCapacity {
  const used = getZoneUsedMinutes(usage, zone.id);
  const daily = fixedMinutesOf(zone, dayType);
  const fixedRemaining = Math.max(0, daily - used);
  const overused = Math.max(0, used - daily);
  const currentRemaining = sumZoneCurrentMinutes(windows, zone.id) + globalRemaining;
  return {
    zoneId: zone.id,
    dailyFixedMinutes: daily,
    fixedRemainingMinutes: fixedRemaining,
    overusedMinutes: overused,
    currentRemainingMinutes: currentRemaining,
    globalRemainingMinutes: globalRemaining,
    effectiveMinutes: Math.max(fixedRemaining, currentRemaining),
  };
}

export function computeAllCapacities(
  zones: StudyZone[],
  calendar: StudyCalendar,
  dayKey: string,
  windows: StudyTimeWindow[],
  usage: StudyDayUsage,
): { byZone: Map<string, StudyZoneCapacity>; globalRemaining: number } {
  const globalRemaining = sumGlobalCurrentMinutes(windows);
  const dayType = dayTypeOfLogicalKey(dayKey, calendar);
  const byZone = new Map<string, StudyZoneCapacity>();
  for (const zone of zones) {
    byZone.set(zone.id, computeZoneCapacity(zone, dayType, windows, usage, globalRemaining));
  }
  return { byZone, globalRemaining };
}

export interface WindowDelta {
  windowId: string;
  minutes: number;
}

export interface ConsumptionPlan {
  fromZoneCurrent: number;
  fromGlobal: number;
  fromFixed: number;
  windowDeltas: WindowDelta[];
  shortfallMinutes: number;
}

export interface ConsumptionResult {
  windows: StudyTimeWindow[];
  usage: StudyDayUsage;
  plan: ConsumptionPlan;
}

export function planConsumption(windows: StudyTimeWindow[], zoneId: string | null, minutes: number): ConsumptionPlan {
  const need = Math.max(0, Math.round(minutes || 0));
  const plan: ConsumptionPlan = { fromZoneCurrent: 0, fromGlobal: 0, fromFixed: need, windowDeltas: [], shortfallMinutes: 0 };
  if (need === 0) return plan;
  const ordered = [
    ...windows.filter((w) => zoneId !== null && w.zoneId === zoneId).sort((a, b) => a.createdAt - b.createdAt),
    ...windows.filter((w) => w.zoneId === null).sort((a, b) => a.createdAt - b.createdAt),
  ];
  let remaining = need;
  for (const window of ordered) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, Math.max(0, window.remainMinutes));
    if (take <= 0) continue;
    if (window.zoneId === null) plan.fromGlobal += take;
    else plan.fromZoneCurrent += take;
    plan.windowDeltas.push({ windowId: window.id, minutes: take });
    remaining -= take;
  }
  plan.shortfallMinutes = Math.max(0, remaining);
  return plan;
}

export function updateZoneUsage(usage: StudyDayUsage, zoneId: string, fixedDelta: number): StudyDayUsage {
  const current = getZoneUsedMinutes(usage, zoneId);
  return {
    ...usage,
    fixedUsedByZone: { ...usage.fixedUsedByZone, [zoneId]: Math.max(0, current + fixedDelta) },
  };
}

export function applyConsumption(
  windows: StudyTimeWindow[],
  usage: StudyDayUsage,
  zoneId: string | null,
  minutes: number,
): ConsumptionResult {
  const plan = planConsumption(windows, zoneId, minutes);
  const deltaMap = new Map<string, number>();
  for (const delta of plan.windowDeltas) deltaMap.set(delta.windowId, (deltaMap.get(delta.windowId) ?? 0) + delta.minutes);
  const nextWindows = windows.map((w) => {
    const take = deltaMap.get(w.id) ?? 0;
    return take > 0 ? { ...w, remainMinutes: Math.max(0, w.remainMinutes - take) } : w;
  });
  const nextUsage = zoneId === null ? usage : updateZoneUsage(usage, zoneId, plan.fromFixed);
  return { windows: nextWindows, usage: nextUsage, plan };
}

export function applyRefund(
  windows: StudyTimeWindow[],
  usage: StudyDayUsage,
  zoneId: string | null,
  plan: Pick<ConsumptionPlan, 'fromZoneCurrent' | 'fromGlobal' | 'windowDeltas'>,
  minutes: number,
): ConsumptionResult {
  const deltaMap = new Map<string, number>();
  for (const delta of plan.windowDeltas) deltaMap.set(delta.windowId, (deltaMap.get(delta.windowId) ?? 0) + delta.minutes);
  const nextWindows = windows.map((w) => {
    const give = deltaMap.get(w.id) ?? 0;
    return give > 0 ? { ...w, remainMinutes: Math.max(0, w.remainMinutes + give) } : w;
  });
  const refund = Math.max(0, Math.round(minutes));
  const nextUsage = zoneId === null ? usage : updateZoneUsage(usage, zoneId, -refund);
  return {
    windows: nextWindows,
    usage: nextUsage,
    plan: {
      fromZoneCurrent: plan.fromZoneCurrent,
      fromGlobal: plan.fromGlobal,
      fromFixed: refund,
      windowDeltas: plan.windowDeltas,
      shortfallMinutes: 0,
    },
  };
}

export function createEmptyUsage(dayKey: string): StudyDayUsage {
  return { dayKey, fixedUsedByZone: {} };
}

export interface ClearedDetail {
  windowId: string;
  minutes: number;
}

export interface LeaveResult {
  windows: StudyTimeWindow[];
  clearedMinutes: number;
  clearedByZone: Record<string, number>;
  details: ClearedDetail[];
}

export function clearCurrentTime(windows: StudyTimeWindow[], scope: 'all' | string): LeaveResult {
  const clearedByZone: Record<string, number> = {};
  const details: ClearedDetail[] = [];
  let clearedMinutes = 0;
  const nextWindows = windows.map((w) => {
    const hit = scope === 'all' || scope === 'global' ? scope === 'all' || w.zoneId === null : w.zoneId === scope;
    const amount = hit ? Math.max(0, w.remainMinutes) : 0;
    if (amount <= 0) return w;
    clearedMinutes += amount;
    details.push({ windowId: w.id, minutes: amount });
    const key = w.zoneId ?? 'global';
    clearedByZone[key] = (clearedByZone[key] ?? 0) + amount;
    return { ...w, remainMinutes: 0, clearedMinutes: w.clearedMinutes + amount };
  });
  return { windows: nextWindows, clearedMinutes, clearedByZone, details };
}

export function restoreClearedTime(windows: StudyTimeWindow[], details: ClearedDetail[]): StudyTimeWindow[] {
  const map = new Map<string, number>();
  for (const detail of details) map.set(detail.windowId, (map.get(detail.windowId) ?? 0) + detail.minutes);
  return windows.map((w) => {
    const give = map.get(w.id) ?? 0;
    if (give <= 0) return w;
    return {
      ...w,
      remainMinutes: Math.max(0, w.remainMinutes + give),
      clearedMinutes: Math.max(0, w.clearedMinutes - give),
    };
  });
}
