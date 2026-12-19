/**
 * 任务树工具：树形遍历、预期耗时联动（比例分配 / 向上冒泡）、截止校验。
 *
 * 全部为纯函数，输入 StudyTask[] 返回新的 StudyTask[]（不修改入参），便于单测与在 reducer 中使用。
 */

import type { StudyTask, ValidationResult } from './types';
import { isTemplate } from './recurrence';

/**
 * 把任务数组索引成 Map，便于 O(1) 查找。
 */
export function indexTasks(tasks: StudyTask[]): Map<string, StudyTask> {
  const map = new Map<string, StudyTask>();
  for (const task of tasks) {
    map.set(task.id, task);
  }
  return map;
}

/**
 * 子任务的分区必须与父任务一致（M24）。
 *
 * 一条任务只能属于一个分区，而子任务是父任务的一部分 —— 父在「学习」、子却在「工作」，
 * 会让「这个分区还能投入多少」算得莫名其妙。这里从根往下走一遍，把每个子任务的分区对齐到父任务；
 * **没有任何改动时返回原数组引用**（别让 store 误以为数据变了）。
 * 只改 `zoneId`，不动耗时与层级；父任务缺失的孤儿任务当作顶层、保持原分区。
 */
export function normalizeTaskZones(tasks: StudyTask[]): StudyTask[] {
  const childrenOf = new Map<string, StudyTask[]>();
  for (const task of tasks) {
    if (task.parentId === null) continue;
    const list = childrenOf.get(task.parentId);
    if (list) list.push(task);
    else childrenOf.set(task.parentId, [task]);
  }

  const known = new Set(tasks.map((task) => task.id));
  const fixed = new Map<string, string>();
  let changed = false;

  const visit = (task: StudyTask, parentZone: string | null): void => {
    const zone = parentZone ?? task.zoneId;
    if (parentZone !== null && task.zoneId !== zone) {
      fixed.set(task.id, zone);
      changed = true;
    }
    for (const child of childrenOf.get(task.id) ?? []) visit(child, zone);
  };

  for (const task of tasks) {
    if (task.parentId === null || !known.has(task.parentId)) visit(task, null);
  }

  if (!changed) return tasks;
  return tasks.map((task) => {
    const zone = fixed.get(task.id);
    return zone === undefined ? task : { ...task, zoneId: zone };
  });
}

/**
 * 取某个任务实际所属的分区（跟着父任务走，M24）。
 * 找不到任务时返回 null，由调用方兜底。
 */
export function zoneOfTask(tasks: StudyTask[], taskId: string): string | null {
  const task = tasks.find((item) => item.id === taskId);
  if (!task) return null;
  if (task.parentId === null) return task.zoneId;
  return zoneOfTask(tasks, task.parentId) ?? task.zoneId;
}

/**
 * 取某父任务的直接子任务，按 order 升序排列。
 * @param parentId 父任务 id；传 null 取根任务。
 */
export function getDirectChildren(tasks: StudyTask[], parentId: string | null): StudyTask[] {
  return tasks
    .filter((t) => t.parentId === parentId)
    .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
}

/**
 * 判断任务是否为叶子任务（没有任何子任务）。
 */
/**
 * 把某个任务在同级里挪到 `beforeTaskId` 之前（M20 拖拽排序；null = 挪到最后）。
 *
 * 同级任务的 `order` 会被**重新压实成 0..n-1**，所以反复拖动也不会把 order 撑成
 * 一堆大数字；不在同一父任务下的任务一律不动（树形结构里跨层拖动没有意义）。
 */
export function reorderSiblings(tasks: StudyTask[], taskId: string, beforeTaskId: string | null): StudyTask[] {
  const target = tasks.find((task) => task.id === taskId);
  if (!target || beforeTaskId === taskId) return tasks;
  const siblings = getDirectChildren(tasks, target.parentId);
  if (!siblings.some((task) => task.id === beforeTaskId) && beforeTaskId !== null) return tasks;

  const remaining = siblings.filter((task) => task.id !== taskId);
  const insertAt = beforeTaskId === null ? remaining.length : remaining.findIndex((task) => task.id === beforeTaskId);
  if (insertAt < 0) return tasks;
  const ordered = [...remaining.slice(0, insertAt), target, ...remaining.slice(insertAt)];

  // 没有任何位移时不做无谓的写库
  if (ordered.every((task, index) => siblings[index]?.id === task.id)) return tasks;

  const orderById = new Map(ordered.map((task, index) => [task.id, index]));
  return tasks.map((task) => {
    const order = orderById.get(task.id);
    return order === undefined || order === task.order ? task : { ...task, order };
  });
}

export function isLeafTask(tasks: StudyTask[], taskId: string): boolean {
  return !tasks.some((t) => t.parentId === taskId);
}

/**
 * 收集某任务的所有后代 id（不含自身）。
 */
export function getDescendantIds(tasks: StudyTask[], taskId: string): string[] {
  const result: string[] = [];
  const stack = [taskId];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    for (const task of tasks) {
      if (task.parentId === current) {
        result.push(task.id);
        stack.push(task.id);
      }
    }
  }
  return result;
}

/**
 * 收集某任务自身 + 所有后代 id。
 */
export function getSubtreeIds(tasks: StudyTask[], taskId: string): string[] {
  return [taskId, ...getDescendantIds(tasks, taskId)];
}

/**
 * 取某任务的祖先链（从最顶层父任务到直接父任务，不含自身）。
 */
export function getAncestors(tasks: StudyTask[], taskId: string): StudyTask[] {
  const map = indexTasks(tasks);
  const result: StudyTask[] = [];
  let current = map.get(taskId);
  let guard = 0;
  while (current && current.parentId && guard < 1000) {
    const parent = map.get(current.parentId);
    if (!parent) break;
    result.unshift(parent);
    current = parent;
    guard += 1;
  }
  return result;
}

/**
 * 取某任务的父任务路径标题数组，例如 ['项目 A', '阶段一']（不含自身）。
 */
export function getTaskPathTitles(tasks: StudyTask[], taskId: string): string[] {
  return getAncestors(tasks, taskId).map((t) => t.title);
}

/**
 * 计算直接子任务的预期耗时之和（分钟）。
 */
export function sumDirectChildrenMinutes(tasks: StudyTask[], parentId: string): number {
  return getDirectChildren(tasks, parentId).reduce((sum, child) => sum + Math.max(0, child.estimateMinutes), 0);
}

/**
 * 计算直接子任务的已投入耗时之和（分钟）。
 */
export function sumDirectChildrenSpent(tasks: StudyTask[], parentId: string): number {
  return getDirectChildren(tasks, parentId).reduce((sum, child) => sum + Math.max(0, child.spentMinutes ?? 0), 0);
}

/**
 * 任务的剩余预期耗时 = max(0, 预期 - 已投入)。
 * 排程、卡片展示与完成弹窗的默认值都用它，保证「做过一段就不再重复计算」。
 */
export function remainingMinutesOf(task: StudyTask): number {
  return Math.max(0, Math.round(task.estimateMinutes) - Math.max(0, Math.round(task.spentMinutes ?? 0)));
}

/**
 * 某任务（含子树）实际投入的分钟数：叶子取自身，父任务取子树叶子之和。
 */
export function subtreeSpentMinutes(tasks: StudyTask[], taskId: string): number {
  const ids = new Set(getSubtreeIds(tasks, taskId));
  const leaves = tasks.filter((t) => ids.has(t.id) && isLeafTask(tasks, t.id));
  const target = leaves.length > 0 ? leaves : tasks.filter((t) => ids.has(t.id));
  return target.reduce((sum, t) => sum + Math.max(0, t.spentMinutes ?? 0), 0);
}

/**
 * 判断某个父任务的汇总值是否与其子任务之和不一致（关闭比例分配时会出现）。
 */
export function hasInconsistentSummary(tasks: StudyTask[], task: StudyTask): boolean {
  const children = getDirectChildren(tasks, task.id);
  if (children.length === 0) return false;
  return Math.round(sumDirectChildrenMinutes(tasks, task.id)) !== Math.round(task.estimateMinutes);
}

/**
 * 按权重把总量分配到 n 份，使用「最大余数法」保证各份之和严格等于总量。
 * @param total 待分配总量（分钟，非负整数）。
 * @param weights 各份权重（当前耗时）；全为 0 时平均分配。
 * @returns 长度与 weights 相同的整数数组。
 */
export function distributeProportionally(total: number, weights: number[]): number[] {
  const n = weights.length;
  if (n === 0) return [];
  const safeTotal = Math.max(0, Math.round(total));
  if (safeTotal === 0) return new Array<number>(n).fill(0);

  const weightSum = weights.reduce((sum, w) => sum + Math.max(0, w), 0);
  const base = weights.map((w) =>
    weightSum > 0 ? Math.floor((safeTotal * Math.max(0, w)) / weightSum) : Math.floor(safeTotal / n),
  );

  let residual = safeTotal - base.reduce((sum, v) => sum + v, 0);
  // 余数按「小数部分降序（最大余数法）→ 权重降序 → 索引升序」依次补 1 分钟，保证结果稳定可预期。
  const remainder = weights.map((w, i) => (weightSum > 0 ? (safeTotal * Math.max(0, w)) / weightSum - base[i] : 0));
  const order = weights
    .map((_, i) => i)
    .sort(
      (a, b) =>
        remainder[b] - remainder[a] ||
        Math.max(0, weights[b]) - Math.max(0, weights[a]) ||
        base[b] - base[a] ||
        a - b,
    );
  let cursor = 0;
  while (residual > 0) {
    base[order[cursor % n]] += 1;
    residual -= 1;
    cursor += 1;
  }
  return base;
}

/**
 * 从指定任务向上递归重算所有祖先的预期耗时（= 其直接子任务之和）。
 */
export function recomputeAncestors(tasks: StudyTask[], taskId: string): StudyTask[] {
  const ancestors = getAncestors(tasks, taskId);
  if (ancestors.length === 0) return tasks;
  let next = tasks;
  // getAncestors 返回「由顶层到直接父」，这里反转成自底向上，保证每层都用到已更新的子任务值。
  for (const ancestor of [...ancestors].reverse()) {
    const sum = sumDirectChildrenMinutes(next, ancestor.id);
    next = next.map((t) => (t.id === ancestor.id ? { ...t, estimateMinutes: sum } : t));
  }
  return next;
}

/**
 * 把任意输入钳成一个合法的分钟数（非负整数）。
 * NaN / Infinity / 负数一律视为 0（BUG-3：旧实现只处理了 NaN 与负数，漏掉了 Infinity）。
 */
export function toSafeMinutes(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value));
}

/** 改父任务耗时时的分配概览（供表单提示用）。 */
export interface EstimateSplit {
  /** 已完成子任务之和：这部分锁定，不参与重分配。 */
  lockedMinutes: number;
  /** 可以分配给「未完成」子任务的总量 = max(0, 新总量 - 已完成之和)。 */
  distributableMinutes: number;
  /** 未完成子任务的数量。 */
  pendingCount: number;
  /** 父任务最终会得到的量（= 已完成之和 + 分配出去的量）。 */
  effectiveMinutes: number;
  /** 新总量小于「已完成之和」→ 会被抬到已完成之和。 */
  clampedToLocked: boolean;
}

/**
 * 计算「改父任务耗时」会怎么分配，供表单实时提示（纯函数，不修改数据）。
 */
export function summarizeEstimateSplit(tasks: StudyTask[], taskId: string, newMinutes: number): EstimateSplit {
  const children = getDirectChildren(tasks, taskId);
  const done = children.filter((child) => child.status === 'done');
  const pending = children.filter((child) => child.status !== 'done');
  const lockedMinutes = done.reduce((sum, child) => sum + Math.max(0, child.estimateMinutes), 0);
  const safeMinutes = toSafeMinutes(newMinutes);
  const distributableMinutes = Math.max(0, safeMinutes - lockedMinutes);
  return {
    lockedMinutes,
    distributableMinutes,
    pendingCount: pending.length,
    effectiveMinutes: lockedMinutes + distributableMinutes,
    clampedToLocked: safeMinutes < lockedMinutes,
  };
}

/**
 * 修改任务预期耗时的核心入口（设计说明书 §4.7）。
 *
 * - **叶子任务**：直接赋值，并向上冒泡重算所有祖先。
 * - **父任务**：已完成的子任务耗时锁定，新总量扣掉这部分后，余量只按当前耗时比例分配给
 *   **未完成**的子任务（最大余数法，严格等和），再递归下发到叶子。
 *   若新总量小于「已完成之和」，未完成子任务全部归零，父任务实得「已完成之和」。
 *
 * 父任务的 estimateMinutes 永远等于「Σ 直接子任务」，不存在「汇总值与子任务不一致」的状态。
 *
 * @param tasks 当前任务列表。
 * @param taskId 目标任务 id。
 * @param newMinutes 新的预期耗时（分钟）；非法值（NaN / Infinity / 负数）按 0 处理。
 */
export function applyEstimateChange(tasks: StudyTask[], taskId: string, newMinutes: number): StudyTask[] {
  const safeMinutes = toSafeMinutes(newMinutes);
  const target = tasks.find((t) => t.id === taskId);
  if (!target) return tasks;

  let next = tasks;
  const children = getDirectChildren(next, taskId);

  if (children.length === 0) {
    next = next.map((t) => (t.id === taskId ? { ...t, estimateMinutes: safeMinutes } : t));
    return recomputeAncestors(next, taskId);
  }

  const done = children.filter((child) => child.status === 'done');
  const pending = children.filter((child) => child.status !== 'done');
  const locked = done.reduce((sum, child) => sum + Math.max(0, child.estimateMinutes), 0);
  const distributable = Math.max(0, safeMinutes - locked);
  const weights = pending.map((child) => Math.max(0, child.estimateMinutes));
  const allocated = distributeProportionally(distributable, weights);

  // 先递归下发到子树，确保叶子任务承载最终分配值。
  pending.forEach((child, index) => {
    next = applyEstimateChange(next, child.id, allocated[index]);
  });

  // 递归过程中祖先重算可能覆盖自身，这里按「已完成之和 + 未完成分配之和」落定。
  const effective = locked + allocated.reduce((sum, value) => sum + value, 0);
  next = next.map((t) => (t.id === taskId ? { ...t, estimateMinutes: effective } : t));
  return recomputeAncestors(next, taskId);
}

/**
 * 全量重算所有父任务的派生字段（自底向上），用于导入 / 初始化 / 修复数据：
 *  - 预期耗时：父 = Σ 直接子任务
 *  - 已投入耗时：父 = Σ 直接子任务
 * 顺带补齐缺失的新字段（spentMinutes / actualMinutes），让老数据也能通过类型约束。
 */
export function normalizeEstimates(tasks: StudyTask[]): StudyTask[] {
  let next = tasks.map((task) => ({
    ...task,
    estimateMinutes: Math.max(0, Math.round(task.estimateMinutes || 0)),
    spentMinutes: Math.max(0, Math.round(task.spentMinutes ?? 0)),
    actualMinutes: task.actualMinutes ?? null,
    recurrence: task.recurrence ?? null,
    seriesId: task.seriesId ?? null,
    occursOn: task.occursOn ?? null,
    overridden: task.overridden ?? false,
    pacing: task.pacing ?? 'spacious',
    plannedDate: task.plannedDate ?? null,
    linkKind: task.linkKind ?? null,
    linkId: task.linkId ?? null,
  }));
  let changed = true;
  let guard = 0;
  while (changed && guard < 100) {
    changed = false;
    guard += 1;
    // 逆序（后创建的通常是更深的节点）多轮收敛，直到稳定。
    for (let i = next.length - 1; i >= 0; i -= 1) {
      const task = next[i];
      const children = getDirectChildren(next, task.id);
      if (children.length === 0) continue;
      const estimateSum = sumDirectChildrenMinutes(next, task.id);
      const spentSum = sumDirectChildrenSpent(next, task.id);
      if (Math.round(task.estimateMinutes) !== estimateSum || Math.round(task.spentMinutes) !== spentSum) {
        next = next.map((t) =>
          t.id === task.id ? { ...t, estimateMinutes: estimateSum, spentMinutes: spentSum } : t,
        );
        changed = true;
      }
    }
  }
  return next;
}

/**
 * 校验软/硬截止约束（规则 3）：软性截止必须早于硬性截止。
 * @param soft 软性截止时间戳或 null。
 * @param hard 硬性截止时间戳或 null。
 * @returns 校验结果；错误挂在 errors.softDeadlineAt。
 */
export function validateDeadlines(soft: number | null, hard: number | null): ValidationResult {
  const errors: Record<string, string> = {};
  if (soft !== null && hard !== null && soft >= hard) {
    errors.softDeadlineAt = '软性截止必须早于硬性截止';
  }
  return { ok: Object.keys(errors).length === 0, errors };
}

/**
 * 校验任务表单。
 * @param input 表单字段。
 */
export function validateTaskForm(input: {
  title: string;
  softDeadlineAt: number | null;
  hardDeadlineAt: number | null;
}): ValidationResult {
  const errors: Record<string, string> = {};
  if (!input.title.trim()) {
    errors.title = '请填写任务标题';
  }
  const deadlineErrors = validateDeadlines(input.softDeadlineAt, input.hardDeadlineAt).errors;
  Object.assign(errors, deadlineErrors);
  return { ok: Object.keys(errors).length === 0, errors };
}

/**
 * 统计某任务树的完成情况（用于父任务进度展示）。
 */
export function summarizeProgress(tasks: StudyTask[], taskId: string): { total: number; done: number } {
  const ids = new Set(getSubtreeIds(tasks, taskId));
  const list = tasks.filter((t) => ids.has(t.id));
  const leaves = list.filter((t) => isLeafTask(tasks, t.id));
  const target = leaves.length > 0 ? leaves : list;
  return {
    total: target.length,
    done: target.filter((t) => t.status === 'done').length,
  };
}

/**
 * 取某任务所在子树中所有叶子且未完成的任务（父任务不作为可执行项）。
 */
export function collectExecutableLeafTasks(tasks: StudyTask[]): StudyTask[] {
  // doing（推进过但未完成）与 todo 一样都是可执行项，只有 done 才排除；
  // 重复模板（M8）不是可执行项 —— 真正要做的是它每天生成的实例。
  return tasks.filter((t) => t.status !== 'done' && !isTemplate(t) && isLeafTask(tasks, t.id));
}
