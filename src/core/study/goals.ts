/**
 * 目标仓储：目标管理 + 首页钉选（有上限）。
 */
import { db } from '@/core/db/schema';
import type { StudyGoal, StudyGoalCategory } from './types';
import { GOAL_CATEGORY_LABEL } from './types';
import { PINNED_GOAL_LIMIT } from './constants';
import { createId } from './id';

export interface StudyGoalInput {
  title: string;
  description?: string;
  category?: StudyGoalCategory;
  targetDate?: string | null;
  progress?: number;
  pinned?: boolean;
}

export type StudyGoalPatch = Partial<StudyGoalInput> & { status?: StudyGoal['status'] };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function clampProgress(value: unknown): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return 0;
  return Math.min(100, Math.max(0, n));
}

function normalizeDate(value: string | null | undefined): string | null {
  if (!value) return null;
  return DATE_RE.test(value) ? value : null;
}

function normalizeCategory(value: unknown): StudyGoalCategory {
  return typeof value === 'string' && value in GOAL_CATEGORY_LABEL ? (value as StudyGoalCategory) : 'study';
}

function normalizeTitle(value: unknown): string {
  return String(value ?? '').trim() || '未命名目标';
}

export async function pinnedGoalLimitError(): Promise<string | null> {
  const count = await db.studyGoals.filter((g) => g.pinned && g.status === 'active').count();
  return count >= PINNED_GOAL_LIMIT ? `最多只能钉选 ${PINNED_GOAL_LIMIT} 个目标，请先取消其它目标的钉选` : null;
}

/** 列表：进行中在前，其次按钉选时间 / 目标日期 / 创建时间。 */
export async function listGoals(): Promise<StudyGoal[]> {
  const all = await db.studyGoals.toArray();
  return all.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.pinned && b.pinned) return (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
    if (a.targetDate !== b.targetDate) {
      if (!a.targetDate) return 1;
      if (!b.targetDate) return -1;
      return a.targetDate.localeCompare(b.targetDate);
    }
    return a.createdAt - b.createdAt;
  });
}

export async function addGoal(input: StudyGoalInput, now: number = Date.now()): Promise<StudyGoal> {
  return db.transaction('rw', db.studyGoals, async () => {
    const pinned = !!input.pinned;
    if (pinned) {
      const err = await pinnedGoalLimitError();
      if (err) throw new Error(err);
    }
    const goal: StudyGoal = {
      id: createId('goal'),
      title: normalizeTitle(input.title),
      description: String(input.description ?? '').trim(),
      category: normalizeCategory(input.category),
      targetDate: normalizeDate(input.targetDate),
      progress: clampProgress(input.progress),
      status: 'active',
      pinned,
      pinnedAt: pinned ? now : null,
      createdAt: now,
      updatedAt: now,
      doneAt: null,
    };
    await db.studyGoals.put(goal);
    return goal;
  });
}

export async function updateGoal(id: string, patch: StudyGoalPatch, now: number = Date.now()): Promise<StudyGoal | undefined> {
  return db.transaction('rw', db.studyGoals, async () => {
    const goal = await db.studyGoals.get(id);
    if (!goal) return undefined;
    let pinned = goal.pinned;
    let pinnedAt = goal.pinnedAt;
    if (patch.pinned !== undefined && patch.pinned !== goal.pinned) {
      if (patch.pinned) {
        const count = await db.studyGoals.filter((g) => g.pinned && g.status === 'active' && g.id !== id).count();
        if (count >= PINNED_GOAL_LIMIT) throw new Error(`最多只能钉选 ${PINNED_GOAL_LIMIT} 个目标，请先取消其它目标的钉选`);
        pinned = true;
        pinnedAt = now;
      } else {
        pinned = false;
        pinnedAt = null;
      }
    }
    const next: StudyGoal = {
      ...goal,
      title: patch.title !== undefined ? normalizeTitle(patch.title) : goal.title,
      description: patch.description !== undefined ? String(patch.description).trim() : goal.description,
      category: patch.category !== undefined ? normalizeCategory(patch.category) : goal.category,
      targetDate: patch.targetDate !== undefined ? normalizeDate(patch.targetDate) : goal.targetDate,
      progress: patch.progress !== undefined ? clampProgress(patch.progress) : goal.progress,
      status: patch.status ?? goal.status,
      pinned,
      pinnedAt,
      updatedAt: now,
    };
    if (next.status === 'done' && goal.status !== 'done') {
      next.doneAt = now;
      next.pinned = false;
      next.pinnedAt = null;
    } else if (next.status === 'active' && goal.status === 'done') {
      next.doneAt = null;
    }
    await db.studyGoals.put(next);
    return next;
  });
}

export async function deleteGoal(id: string): Promise<void> {
  await db.studyGoals.delete(id);
}

export async function toggleGoalDone(id: string, now: number = Date.now()): Promise<StudyGoal | undefined> {
  const goal = await db.studyGoals.get(id);
  if (!goal) return undefined;
  return updateGoal(id, goal.status === 'done' ? { status: 'active' } : { status: 'done' }, now);
}

export async function toggleGoalPin(id: string, now: number = Date.now()): Promise<StudyGoal | undefined> {
  const goal = await db.studyGoals.get(id);
  if (!goal) return undefined;
  if (!goal.pinned && goal.status !== 'active') throw new Error('已完成的目标不能钉选到首页');
  return updateGoal(id, { pinned: !goal.pinned }, now);
}
