/**
 * 计划页（Clockie 式工作台）控制器：合并 StudyDesk 数据与学习会话，
 * 统一封装开始 / 休息 / 完成 / 结束本轮 / 暂时跳过 / 撤销 / 排序 / 加时与弹层状态。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from '@/core/store/toast';
import {
  addTime,
  completeTask,
  progressTask,
  reorderTask,
  undoLast,
} from '@/core/study/repo';
import { BREAK_MINUTES } from '@/core/study/constants';
import { isTemplate } from '@/core/study/recurrence';
import {
  clearSession,
  endFocusSession,
  loadSession,
  resumeWork,
  startBreak,
  startWork,
  switchFocusTask,
  tickWork,
  totalEffectiveMinutes,
} from '@/core/study/session';
import { getDirectChildren, isLeafTask } from '@/core/study/taskTree';
import type { StudyTask, StudyZone } from '@/core/study/types';
import { formatDuration } from '@/core/study/time';
import { useStudyDesk } from '@/modules/vdesk/study/useStudyDesk';
import { useStudySession } from '@/modules/vdesk/study/useStudySession';

export type PlanView = 'workbench' | 'tasks' | 'zones';

export interface TaskDialogState {
  open: boolean;
  task: StudyTask | null;
  parentId: string | null;
  zoneId: string | null;
  plannedDate: string | null;
}

export interface AddTimeDialogState {
  open: boolean;
  /** null = 全体·不限分区 */
  zoneId: string | null;
  startAfter: boolean;
  /** 指定要开始的任务（从排程/快速开始直接开始时）；null = 按推荐顺序取第一项。 */
  taskId: string | null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function usePlanController() {
  const desk = useStudyDesk();
  const { session, now: sessionNow } = useStudySession();
  const { todayKey } = desk;
  const data = desk.data;
  const plan = desk.plan;
  const [view, setView] = useState<PlanView>('workbench');
  const [taskDialog, setTaskDialog] = useState<TaskDialogState>({
    open: false, task: null, parentId: null, zoneId: null, plannedDate: null,
  });
  const [addTimeDialog, setAddTimeDialog] = useState<AddTimeDialogState>({ open: false, zoneId: null, startAfter: false, taskId: null });
  const tickBusyRef = useRef(false);
  /** 完成当前任务并接力下一项期间为 true，避免旧会话被「任务已完成」的清理效果误删。 */
  const switchingRef = useRef(false);

  /** 所有可执行（未完成、非模板、叶子）任务，按计划排序在前、其余按创建顺序。 */
  const executableTasks = useMemo(() => {
    const ordered: StudyTask[] = [];
    const seen = new Set<string>();
    const groups = plan?.groups ?? [];
    const allTasks = data?.tasks ?? [];
    for (const group of groups) {
      for (const item of group.items) {
        if (seen.has(item.task.id)) continue;
        seen.add(item.task.id);
        ordered.push(item.task);
      }
    }
    const rest = allTasks
      .filter((task) => task.status !== 'done' && !isTemplate(task) && isLeafTask(allTasks, task.id) && !seen.has(task.id))
      .sort((a, b) => (a.earliestStartAt ?? 0) - (b.earliestStartAt ?? 0) || a.createdAt - b.createdAt);
    return [...ordered, ...rest];
  }, [data, plan]);

  const taskById = useMemo(() => new Map((data?.tasks ?? []).map((task) => [task.id, task])), [data]);
  const zoneById = useMemo(() => new Map((data?.zones ?? []).map((zone) => [zone.id, zone])), [data]);

  /** 会话任务被删 / 已完成时自动清掉会话，避免计时挂在不存在的任务上。 */
  useEffect(() => {
    if (!session) return;
    const task = taskById.get(session.taskId);
    if (task && task.status !== 'done') return;
    if (switchingRef.current) return;
    let cancelled = false;
    void (async () => {
      // 只在持久化会话仍指向这个任务时清理，避免覆盖刚写入的下一项任务会话（异步竞态）。
      const current = await loadSession();
      if (!cancelled && current && current.taskId === session.taskId) await clearSession();
    })();
    return () => {
      cancelled = true;
    };
  }, [session, taskById]);

  const openCreateTask = useCallback((opts?: { zoneId?: string | null; parentId?: string | null; plannedDate?: string | null }) => {
    setTaskDialog({
      open: true,
      task: null,
      parentId: opts?.parentId ?? null,
      zoneId: opts?.zoneId ?? null,
      plannedDate: opts?.plannedDate ?? null,
    });
  }, []);

  const openEditTask = useCallback((task: StudyTask) => {
    setTaskDialog({ open: true, task, parentId: null, zoneId: null, plannedDate: null });
  }, []);

  const closeTaskDialog = useCallback(() => {
    setTaskDialog({ open: false, task: null, parentId: null, zoneId: null, plannedDate: null });
  }, []);

  const openAddTimeDialog = useCallback((opts?: { zoneId?: string | null; startAfter?: boolean; taskId?: string | null }) => {
    setAddTimeDialog({ open: true, zoneId: opts?.zoneId ?? null, startAfter: opts?.startAfter ?? false, taskId: opts?.taskId ?? null });
  }, []);

  const closeAddTimeDialog = useCallback(() => {
    setAddTimeDialog((prev) => ({ ...prev, open: false }));
  }, []);

  const handleUndo = useCallback(async () => {
    try {
      const ok = await undoLast();
      if (ok) toast.success('已撤销上一步');
      else toast.info('没有可以撤销的操作');
    } catch (error) {
      toast.error(errorText(error));
    }
  }, []);

  /** 专注心跳：每满一分钟结算一次进度；今日有效可用时间（固定额度与当前可用时间取大后汇总）耗尽时自动结束本轮专注。 */
  useEffect(() => {
    if (!session || session.phase !== 'working') return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      if (cancelled || tickBusyRef.current) return;
      const now = Date.now();
      const elapsed = session.workMs + Math.max(0, now - (session.segmentStartedAt ?? now));
      if (elapsed < 60000) return;
      tickBusyRef.current = true;
      void (async () => {
        try {
          const { session: next } = await tickWork(session, now);
          const remaining = await totalEffectiveMinutes(now);
          if (remaining <= 0) {
            await endFocusSession(next, now);
            toast.success('当前可用时间已用完，本轮专注结束');
          }
        } catch {
          // 下一个心跳周期重试
        } finally {
          tickBusyRef.current = false;
        }
      })();
    }, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [session]);

  const handleStart = useCallback(async (task: StudyTask) => {
    try {
      await startWork(task.id, task.title);
      toast.success('开始专注，加油！');
    } catch (error) {
      toast.error(errorText(error));
    }
  }, []);

  const handleProgress = useCallback(async (task: StudyTask, minutes: number) => {
    try {
      const ok = await progressTask(task.id, minutes);
      if (ok) toast.success(`已记录 ${minutes} 分钟：${task.title}`);
      else toast.info('当前没有可用时间，先加一点可用时间吧');
    } catch (error) {
      toast.error(errorText(error));
    }
  }, []);

  const handleComplete = useCallback(async (task: StudyTask) => {
    switchingRef.current = true;
    try {
      const active = !!session && session.taskId === task.id;
      const now = Date.now();
      if (active && session) await tickWork(session, now);
      const ok = await completeTask(task.id, active ? 0 : undefined, now);
      if (!ok) {
        toast.info('这个任务还有未完成的子任务');
        return;
      }
      if (active) {
        const remaining = await totalEffectiveMinutes(now);
        const next = executableTasks.find((item) => item.id !== task.id);
        if (remaining > 0 && next) {
          await startWork(next.id, next.title, now);
          toast.success(`已完成「${task.title}」，继续下一项「${next.title}」`, { action: { label: '撤销', onClick: () => void handleUndo() } });
        } else {
          await clearSession();
          toast.success(remaining <= 0 ? `已完成「${task.title}」，可用时间已用完，本轮专注结束` : `已完成「${task.title}」，没有下一项任务，本轮专注结束`, { action: { label: '撤销', onClick: () => void handleUndo() } });
        }
      } else {
        toast.success(`已完成「${task.title}」`, { action: { label: '撤销', onClick: () => void handleUndo() } });
      }
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      switchingRef.current = false;
    }
  }, [session, executableTasks, handleUndo]);

  const handleBreak = useCallback(async () => {
    if (!session) return;
    try {
      await startBreak(session);
      toast.success(`已记录进度，休息 ${BREAK_MINUTES} 分钟`);
    } catch (error) {
      toast.error(errorText(error));
    }
  }, [session]);

  const handleResume = useCallback(async () => {
    if (!session) return;
    try {
      await resumeWork(session);
      toast.success('继续开干！');
    } catch (error) {
      toast.error(errorText(error));
    }
  }, [session]);

  /** 结束本轮专注：结算整分钟并结束会话，保留剩余可用时间。 */
  const handleEndFocus = useCallback(async () => {
    if (!session) return;
    try {
      const { loggedMinutes } = await endFocusSession(session);
      toast.success(loggedMinutes > 0 ? `已结束本轮专注，记录 ${formatDuration(loggedMinutes)} 分钟` : '已结束本轮专注', { action: { label: '撤销', onClick: () => void handleUndo() } });
    } catch (error) {
      toast.error(errorText(error));
    }
  }, [session, handleUndo]);

  /** 暂时跳过：立即切到可执行队列里的下一项任务（排在当前任务之后），继续专注计时。 */
  const handleSkipTask = useCallback(async () => {
    if (!session) return;
    try {
      const index = executableTasks.findIndex((task) => task.id === session.taskId);
      const ordered = index >= 0 ? [...executableTasks.slice(index + 1), ...executableTasks.slice(0, index)] : executableTasks;
      const next = ordered.find((task) => task.id !== session.taskId);
      if (!next) {
        toast.info('没有可以切换的下一项任务');
        return;
      }
      await switchFocusTask(session, next);
      toast.success(`已暂时跳过「${session.title}」，切换到「${next.title}」`);
    } catch (error) {
      toast.error(errorText(error));
    }
  }, [session, executableTasks]);

  /** 工作台「开干！」：有任务时打开加时弹层并准备开始第一件要做的事；没任务时引导新建。 */
  const handleStartFlow = useCallback(() => {
    if (session) return;
    if (executableTasks.length === 0) {
      toast.info('还没有可开始的任务，先添加一件要做的事');
      openCreateTask({ plannedDate: todayKey });
      return;
    }
    openAddTimeDialog({ zoneId: null, startAfter: true });
  }, [session, executableTasks.length, openCreateTask, openAddTimeDialog, todayKey]);

  /** 确认加时；startAfter 时接着开始当前推荐的叶子任务。 */
  const confirmAddTime = useCallback(async (zoneId: string | null, minutes: number, startAfter: boolean) => {
    try {
      await addTime(zoneId, minutes);
      toast.success(`已加入 ${formatDuration(minutes)} 可用时间`);
      setAddTimeDialog((prev) => ({ ...prev, open: false }));
      if (startAfter) {
        const focus = (addTimeDialog.taskId ? executableTasks.find((task) => task.id === addTimeDialog.taskId) : undefined) ?? executableTasks[0];
        if (focus) {
          await startWork(focus.id, focus.title);
          toast.success(`开始专注「${focus.title}」`);
          setView('workbench');
        } else {
          toast.info('还没有可开始的任务，先添加一件要做的事');
          openCreateTask({ plannedDate: todayKey });
        }
      }
    } catch (error) {
      toast.error(errorText(error));
    }
  }, [addTimeDialog.taskId, executableTasks, openCreateTask, todayKey]);

  /** 同级上下移动（按钮辅助拖拽）：返回是否移动。 */
  const moveSibling = useCallback(async (taskId: string, direction: 'up' | 'down') => {
    const target = taskById.get(taskId);
    if (!target) return;
    const siblings = getDirectChildren(data?.tasks ?? [], target.parentId);
    const index = siblings.findIndex((task) => task.id === taskId);
    if (index < 0) return;
    let beforeId: string | null | undefined;
    if (direction === 'up') beforeId = index > 0 ? siblings[index - 1].id : undefined;
    else if (index < siblings.length - 1) beforeId = index + 2 < siblings.length ? siblings[index + 2].id : null;
    if (beforeId === undefined) return;
    await reorderTask(taskId, beforeId);
  }, [data, taskById]);

  /** 拖拽排序：把 taskId 放到同级 beforeTaskId 之前（null = 最后）。 */
  const dropBefore = useCallback(async (taskId: string, beforeTaskId: string | null) => {
    if (taskId === beforeTaskId) return;
    try {
      await reorderTask(taskId, beforeTaskId);
    } catch (error) {
      toast.error(errorText(error));
    }
  }, []);

  return {
    desk, session, sessionNow, view, setView,
    executableTasks, taskById, zoneById,
    taskDialog, openCreateTask, openEditTask, closeTaskDialog,
    addTimeDialog, openAddTimeDialog, closeAddTimeDialog, confirmAddTime,
    handleUndo, handleStart, handleStartFlow, handleProgress, handleComplete,
    handleBreak, handleResume, handleEndFocus, handleSkipTask, moveSibling, dropBefore,
  };
}

export type PlanController = ReturnType<typeof usePlanController>;
export type PlanZoneMap = Map<string, StudyZone>;
