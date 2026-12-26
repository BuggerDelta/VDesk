/**
 * 学习会话（开干 / 休息 / 离开）：持久化到 kv 'study.session'。
 * 专注时长按整分钟写入任务进度，不足一分钟的余数跨休息保留。
 */
import { db } from '@/core/db/schema';
import type { StudySession } from './types';
import { BREAK_MINUTES } from './constants';
import { progressTask, clearTime } from './repo';
import { computeAllCapacities, createEmptyUsage } from './capacity';
import { readPrefsFromRow } from './repo';
import { logicalDayKey } from './time';

export const SESSION_KEY = 'study.session';

export function readSessionFromRow(row: { value: unknown } | undefined | null): StudySession | null {
  const raw = row?.value as Partial<StudySession> | undefined;
  if (!raw || typeof raw !== 'object') return null;
  if (!raw.taskId || (raw.phase !== 'working' && raw.phase !== 'break')) return null;
  return {
    taskId: raw.taskId,
    title: String(raw.title ?? ''),
    phase: raw.phase,
    workMs: Number.isFinite(Number(raw.workMs)) ? Math.max(0, Number(raw.workMs)) : 0,
    segmentStartedAt: raw.phase === 'working' ? (typeof raw.segmentStartedAt === 'number' ? raw.segmentStartedAt : Date.now()) : null,
    startedAt: typeof raw.startedAt === 'number' ? raw.startedAt : Date.now(),
    breakEndsAt: raw.phase === 'break' && typeof raw.breakEndsAt === 'number' ? raw.breakEndsAt : null,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
  };
}

export async function loadSession(): Promise<StudySession | null> {
  const row = await db.kv.get(SESSION_KEY);
  return readSessionFromRow(row);
}

export async function saveSession(session: StudySession): Promise<void> {
  await db.kv.put({ key: SESSION_KEY, value: session });
}

export async function clearSession(): Promise<void> {
  await db.kv.delete(SESSION_KEY);
}

/** 开始 / 切换到某个任务：立即进入工作计时。 */
export async function startWork(taskId: string, title: string, now: number = Date.now()): Promise<StudySession> {
  const session: StudySession = {
    taskId,
    title,
    phase: 'working',
    workMs: 0,
    segmentStartedAt: now,
    startedAt: now,
    breakEndsAt: null,
    updatedAt: now,
  };
  await saveSession(session);
  return session;
}

/** 休息结束 / 继续开干：重新开始一个连续工作段。 */
export async function resumeWork(session: StudySession, now: number = Date.now()): Promise<StudySession> {
  const next: StudySession = {
    ...session,
    phase: 'working',
    segmentStartedAt: now,
    breakEndsAt: null,
    updatedAt: now,
  };
  await saveSession(next);
  return next;
}

/** 结算当前累计的整分钟并写入任务进度；返回剩余毫秒。 */
async function settleMinutes(session: StudySession, now: number): Promise<{ remainingMs: number; loggedMinutes: number }> {
  const elapsed = session.workMs + (session.phase === 'working' && session.segmentStartedAt !== null ? Math.max(0, now - session.segmentStartedAt) : 0);
  const minutes = Math.floor(elapsed / 60000);
  let logged = 0;
  if (minutes > 0) {
    const ok = await progressTask(session.taskId, minutes, now);
    logged = ok ? minutes : 0;
  }
  // 任务已不存在 / 已完成时无法记账，丢弃这段时间避免反复累积
  const remainingMs = logged > 0 ? elapsed - logged * 60000 : minutes > 0 ? 0 : elapsed;
  return { remainingMs, loggedMinutes: logged };
}

/** 休息一下：结算已完成的整分钟，进入 5 分钟休息倒计时。 */
export async function startBreak(session: StudySession, now: number = Date.now()): Promise<StudySession> {
  const { remainingMs } = await settleMinutes(session, now);
  const next: StudySession = {
    ...session,
    phase: 'break',
    workMs: remainingMs,
    segmentStartedAt: null,
    breakEndsAt: now + BREAK_MINUTES * 60000,
    updatedAt: now,
  };
  await saveSession(next);
  return next;
}

/** 离开：结算整分钟、清空当前可用时间（可撤销）并结束会话（保留给旧数据/兼容调用，界面不再提供入口）。 */
export async function leaveSession(session: StudySession, now: number = Date.now()): Promise<{ loggedMinutes: number; cleared: boolean }> {
  const { loggedMinutes } = await settleMinutes(session, now);
  const cleared = await clearTime('all', now);
  await clearSession();
  return { loggedMinutes, cleared };
}

/** 导出结算：把当前累计整分钟写入任务进度并返回剩余毫秒，供完成当前任务 / 结束本轮专注 / 切换任务前调用。 */
export async function settleWork(session: StudySession, now: number = Date.now()): Promise<{ remainingMs: number; loggedMinutes: number }> {
  return settleMinutes(session, now);
}

/** 定时心跳结算：累计满整分钟写进度并保留余数毫秒；不足一分钟也刷新段起点，避免长时间累计精度漂移。 */
export async function tickWork(session: StudySession, now: number = Date.now()): Promise<{ session: StudySession; loggedMinutes: number }> {
  if (session.phase !== 'working') return { session, loggedMinutes: 0 };
  const { remainingMs, loggedMinutes } = await settleMinutes(session, now);
  const next: StudySession = {
    ...session,
    workMs: remainingMs,
    segmentStartedAt: now,
    updatedAt: now,
  };
  await saveSession(next);
  return { session: next, loggedMinutes };
}

/** 结束本轮专注：结算整分钟、保留当前可用时间并结束会话（不清空额度）。 */
export async function endFocusSession(session: StudySession, now: number = Date.now()): Promise<{ loggedMinutes: number }> {
  const { loggedMinutes } = await tickWork(session, now);
  await clearSession();
  return { loggedMinutes };
}

/** 切换到下一项任务：结算当前任务整分钟，并立即为下一项任务开始新的专注段。 */
export async function switchFocusTask(session: StudySession, nextTask: { id: string; title: string }, now: number = Date.now()): Promise<{ session: StudySession; loggedMinutes: number }> {
  const { loggedMinutes } = await tickWork(session, now);
  const next = await startWork(nextTask.id, nextTask.title, now);
  return { session: next, loggedMinutes };
}

/** 读取今日所有分区的有效可用时间之和（固定额度和当前可用时间取较大值后逐分区相加）。 */
export async function totalEffectiveMinutes(now: number = Date.now()): Promise<number> {
  const dayKey = logicalDayKey(now);
  const [zones, windows, usageRow, prefsRow] = await Promise.all([
    db.studyZones.toArray(),
    db.studyWindows.toArray(),
    db.studyUsage.get(dayKey),
    db.kv.get('study.prefs'),
  ]);
  const prefs = readPrefsFromRow(prefsRow);
  const usage = usageRow ?? createEmptyUsage(dayKey);
  const { byZone } = computeAllCapacities(zones, prefs.calendar, dayKey, windows, usage);
  let total = 0;
  for (const cap of byZone.values()) total += cap.effectiveMinutes;
  return total;
}

/** 当前会话累计的专注毫秒数（实时）。 */
export function sessionWorkMs(session: StudySession, now: number): number {
  return session.workMs + (session.phase === 'working' && session.segmentStartedAt !== null ? Math.max(0, now - session.segmentStartedAt) : 0);
}

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
