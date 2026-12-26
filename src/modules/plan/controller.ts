/**
 * 计划页（Clockie 式工作台）控制器：合并 StudyDesk 数据与学习会话，
 * 统一封装开始 / 休息 / 离开 / 完成 / 撤销 / 排序 / 加时与弹层状态。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from '@/core/store/toast';
import {
  addTime,
  clearTime,
  completeTask,
  progressTask,
  reorderTask,
  undoLast,
} from '@/core/study/repo';
import { BREAK_MINUTES } from '@/core/study/constants';
import { isTemplate } from '@/core/study/recurrence';
import {
  clearSession,
  leaveSession,
  resumeWork,
  startBreak,
  startWork,
} from '@/core/study/session';
import { getDirectChildren, isLeafTask } from '@/core/study/taskTree';
import type { StudyTask, StudyZone } from '@/core/study/types';
import { formatDuration } from '@/core/study/time';
import { useStudyDesk } from '@/modules/vdesk/study/useStudyDesk';
import { useStudySession } from '@/modules/vdesk/study/useStudySession';

export type PlanView = 'workbench' | 'tasks' | 'zones' | 'review' | 'settings';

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
  const [addTimeDialog, setAddTimeDialog] = useState<AddTimeDialogState>({ open: false, zoneId: null, startAfter: false });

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
    if (!task || task.status === 'done') void clearSession();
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

  const openAddTimeDialog = useCallback((opts?: { zoneId?: string | null; startAfter?: boolean }) => {
    setAddTimeDialog({ open: true, zoneId: opts?.zoneId ?? null, startAfter: opts?.startAfter ?? false });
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
    try {
      if (session && session.taskId === task.id) await startBreak(session);
      const ok = await completeTask(task.id);
      if (ok) {
        if (session && session.taskId === task.id) await clearSession();
        toast.success(`已完成「${task.title}」`, { action: { label: '撤销', onClick: () => void handleUndo() } });
      } else {
        toast.info('这个任务还有未完成的子任务');
      }
    } catch (error) {
      toast.error(errorText(error));
    }
  }, [session, handleUndo]);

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

  const handleLeave = useCallback(async () => {
    try {
      if (session) {
        const result = await leaveSession(session);
        const text = result.loggedMinutes > 0
          ? `已离开，记录 ${formatDuration(result.loggedMinutes)} 并清空当前可用时间`
          : '已离开并清空当前可用时间';
        toast.success(text, { action: { label: '撤销', onClick: () => void handleUndo() } });
      } else {
        const cleared = await clearTime('all');
        if (cleared) toast.success('已清空当前可用时间', { action: { label: '撤销', onClick: () => void handleUndo() } });
        else toast.info('当前没有可用时间需要清空');
      }
    } catch (error) {
      toast.error(errorText(error));
    }
  }, [session, handleUndo]);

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
        const focus = executableTasks[0];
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
  }, [executableTasks, openCreateTask, todayKey]);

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

  const handleOpenSettings = useCallback(() => setView('settings'), []);

  return {
    desk, session, sessionNow, view, setView,
    executableTasks, taskById, zoneById,
    taskDialog, openCreateTask, openEditTask, closeTaskDialog,
    addTimeDialog, openAddTimeDialog, closeAddTimeDialog, confirmAddTime,
    handleUndo, handleStart, handleStartFlow, handleProgress, handleComplete,
    handleBreak, handleResume, handleLeave, moveSibling, dropBefore,
    handleOpenSettings,
  };
}

export type PlanController = ReturnType<typeof usePlanController>;
export type PlanZoneMap = Map<string, StudyZone>;
