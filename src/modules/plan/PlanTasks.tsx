import { useMemo, useState, type DragEvent } from 'react';
import clsx from 'clsx';
import { ArrowDown, ArrowUp, CheckCircle2, ChevronDown, ChevronRight, Circle, GripVertical, Pencil, Plus, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { toast } from '@/core/store/toast';
import { deleteTask } from '@/core/study/repo';
import type { StudyDeskData } from '@/modules/vdesk/study/useStudyDesk';
import { isTemplate } from '@/core/study/recurrence';
import { getDirectChildren, summarizeProgress } from '@/core/study/taskTree';
import { IMPORTANCE_LABEL, type StudyImportance, type StudyTask } from '@/core/study/types';
import { formatCompactDuration } from '@/core/study/time';
import type { PlanController } from './controller';
import { DeadlineChips, ImportanceChip, ZoneIcon, zonePendingCount } from './PlanBits';

type StatusFilter = 'open' | 'done' | 'all';

/** 任务树：筛选 + 子任务 + 同级排序（拖拽 / 上下移）+ 编辑 / 删除 / 完成。 */
export function PlanTasks({ ctrl }: { ctrl: PlanController }) {
  const data = ctrl.desk.data;
  if (!data) return null;
  return <PlanTasksInner ctrl={ctrl} data={data} />;
}

function PlanTasksInner({ ctrl, data }: { ctrl: PlanController; data: StudyDeskData }) {
  const { desk, dropBefore, openCreateTask, openEditTask, handleComplete } = ctrl;
  const { todayKey, now } = desk;
  const [zoneFilter, setZoneFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('open');
  const [importanceFilter, setImportanceFilter] = useState<'all' | StudyImportance>('all');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [deleting, setDeleting] = useState<StudyTask | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const childrenByParent = useMemo(() => {
    const map = new Map<string | null, StudyTask[]>();
    for (const parentId of [null, ...data.tasks.map((task) => task.id)]) {
      const children = getDirectChildren(data.tasks, parentId).filter((task) => !isTemplate(task));
      if (children.length > 0) map.set(parentId, children);
    }
    return map;
  }, [data.tasks]);

  const roots = childrenByParent.get(null) ?? [];

  const visibleIds = useMemo(() => {
    const matches = (task: StudyTask) => {
      if (zoneFilter !== 'all' && task.zoneId !== zoneFilter) return false;
      if (statusFilter === 'open' && task.status === 'done') return false;
      if (statusFilter === 'done' && task.status !== 'done') return false;
      if (importanceFilter !== 'all' && task.importance !== importanceFilter) return false;
      return true;
    };
    const visible = new Set<string>();
    const visit = (task: StudyTask): boolean => {
      let childVisible = false;
      for (const child of childrenByParent.get(task.id) ?? []) {
        if (visit(child)) childVisible = true;
      }
      const self = matches(task);
      if (self || childVisible) visible.add(task.id);
      return self || childVisible;
    };
    for (const root of roots) visit(root);
    return visible;
  }, [roots, childrenByParent, zoneFilter, statusFilter, importanceFilter]);

  const hasActiveFilter = zoneFilter !== 'all' || statusFilter !== 'open' || importanceFilter !== 'all';
  const visibleCount = visibleIds.size;
  const undoneCount = data.tasks.filter((task) => task.status !== 'done' && !isTemplate(task)).length;
  const selectedZone = data.zones.find((zone) => zone.id === zoneFilter);

  function toggleCollapse(id: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function confirmDelete() {
    if (!deleting) return;
    try {
      await deleteTask(deleting.id);
      toast.success(`已删除「${deleting.title}」`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
    setDeleting(null);
  }

  function onDragStart(event: DragEvent<HTMLLIElement>, task: StudyTask) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', task.id);
    setDragId(task.id);
  }

  function onDragOver(event: DragEvent<HTMLLIElement>, task: StudyTask) {
    if (!dragId || dragId === task.id) return;
    const dragged = data.tasks.find((item) => item.id === dragId);
    if (!dragged || dragged.parentId !== task.parentId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dragOverId !== task.id) setDragOverId(task.id);
  }

  function onDrop(event: DragEvent<HTMLLIElement>, task: StudyTask) {
    event.preventDefault();
    const id = dragId ?? event.dataTransfer.getData('text/plain');
    const dragged = data.tasks.find((item) => item.id === id);
    if (id && dragged && id !== task.id && dragged.parentId === task.parentId) {
      void dropBefore(id, task.id);
    }
    setDragId(null);
    setDragOverId(null);
  }

  function toggleDone(task: StudyTask) {
    if (task.status === 'done') {
      toast.info('已完成的任务可在工作台「今天已完成」里撤销最近一条完成记录后重新打开');
      return;
    }
    void handleComplete(task);
  }

  function renderNode(task: StudyTask, depth: number, siblings: StudyTask[], index: number): JSX.Element {
    const children = childrenByParent.get(task.id) ?? [];
    const open = !collapsed.has(task.id);
    const progress = summarizeProgress(data.tasks, task.id);
    const zone = ctrl.zoneById.get(task.zoneId);
    const done = task.status === 'done';
    const isDragOver = dragOverId === task.id;
    const titleId = `task-${task.id}`;
    const visibleSiblings = siblings.filter((item) => visibleIds.has(item.id));
    const visibleIndex = visibleSiblings.findIndex((item) => item.id === task.id);

    return (
      <li
        key={task.id}
        data-pt-item={task.id}
        data-pt-level={depth}
        data-pt-done={done ? '1' : '0'}
        draggable
        onDragStart={(event) => onDragStart(event, task)}
        onDragOver={(event) => onDragOver(event, task)}
        onDrop={(event) => onDrop(event, task)}
        onDragEnd={() => { setDragId(null); setDragOverId(null); }}
        className={clsx('border-b border-line/70 last:border-b-0 transition-colors', isDragOver && 'bg-accentsoft/70', dragId === task.id && 'opacity-60')}
      >
        <div
          className="flex items-start gap-1.5 py-2.5 pr-2 hover:bg-paper/50 sm:gap-2 sm:pr-4"
          style={{ paddingLeft: `${8 + Math.min(depth, 6) * 16}px` }}
        >
          <button
            type="button"
            data-pt-drag-handle
            aria-label={`拖动排序：${task.title}`}
            title="拖动排序（同级内）"
            className="mt-0.5 shrink-0 cursor-grab rounded p-0.5 text-muted/50 transition hover:text-accent active:cursor-grabbing focus-ring"
          >
            <GripVertical size={15} />
          </button>
          {children.length > 0 ? (
            <button
              type="button"
              data-pt-collapse={task.id}
              aria-label={open ? '收起子任务' : '展开子任务'}
              aria-expanded={open}
              onClick={() => toggleCollapse(task.id)}
              className="mt-0.5 shrink-0 rounded p-0.5 text-muted transition hover:bg-accentsoft hover:text-accent focus-ring"
            >
              {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            </button>
          ) : (
            <span aria-hidden className="mt-0.5 inline-block h-[19px] w-[19px] shrink-0" />
          )}
          <button
            type="button"
            data-pt-toggle={task.id}
            aria-label={done ? '已完成' : `完成任务：${task.title}`}
            aria-pressed={done}
            title={done ? '已完成（可在工作台撤销后重新打开）' : children.length > 0 ? '完成（需先完成所有子任务）' : '标记完成'}
            onClick={() => toggleDone(task)}
            className={clsx('mt-0.5 shrink-0 rounded-full transition focus-ring', done ? 'text-success' : 'text-muted hover:text-accent')}
          >
            {done ? <CheckCircle2 size={18} /> : <Circle size={18} />}
          </button>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span
                id={titleId}
                data-pt-title
                className={clsx('min-w-0 break-words text-sm leading-5', done ? 'text-muted line-through' : 'text-ink')}
              >
                {task.title}
              </span>
              {children.length > 0 && (
                <span data-pt-progress={task.id} className="shrink-0 rounded-full bg-paper px-1.5 py-0.5 text-[10px] tabular-nums text-muted">
                  {progress.done}/{progress.total}
                </span>
              )}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <ImportanceChip importance={task.importance} />
              <span className="shrink-0 rounded-full border border-line bg-paper px-2 py-0.5 text-[11px] tabular-nums text-muted" title={`预估 ${formatCompactDuration(task.estimateMinutes)} · 已投入 ${formatCompactDuration(task.spentMinutes)}`}>
                {formatCompactDuration(task.estimateMinutes)}
              </span>
              {task.status === 'doing' && (
                <span className="shrink-0 rounded-full bg-accentsoft px-2 py-0.5 text-[11px] text-accent">进行中 · 已投入 {formatCompactDuration(task.spentMinutes)}</span>
              )}
              <DeadlineChips task={task} now={now} />
              {zone && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line bg-paper px-2 py-0.5 text-[11px] text-muted">
                  <ZoneIcon zone={zone} size={11} />
                  {zone.name}
                </span>
              )}
              {task.note && <span className="min-w-0 max-w-full truncate text-[11px] text-muted">{task.note}</span>}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              data-pt-add-child={task.id}
              title="添加子任务"
              aria-label={`添加子任务：${task.title}`}
              onClick={() => openCreateTask({ parentId: task.id, zoneId: task.zoneId, plannedDate: null })}
              className="rounded-md p-1.5 text-muted transition hover:bg-accentsoft hover:text-accent focus-ring"
            >
              <Plus size={14} />
            </button>
            <button
              type="button"
              data-pt-edit={task.id}
              title="编辑任务"
              aria-label={`编辑任务：${task.title}`}
              onClick={() => openEditTask(task)}
              className="rounded-md p-1.5 text-muted transition hover:bg-accentsoft hover:text-accent focus-ring"
            >
              <Pencil size={14} />
            </button>
            <button
              type="button"
              data-pt-up={task.id}
              title="上移"
              aria-label={`上移：${task.title}`}
              disabled={visibleIndex <= 0}
              onClick={() => {
                const before = visibleIndex > 0 ? visibleSiblings[visibleIndex - 1].id : undefined;
                if (before !== undefined) void dropBefore(task.id, before);
              }}
              className="rounded-md p-1.5 text-muted transition hover:bg-accentsoft hover:text-accent disabled:cursor-not-allowed disabled:opacity-25 focus-ring"
            >
              <ArrowUp size={14} />
            </button>
            <button
              type="button"
              data-pt-down={task.id}
              title="下移"
              aria-label={`下移：${task.title}`}
              disabled={visibleIndex < 0 || visibleIndex >= visibleSiblings.length - 1}
              onClick={() => {
                const after = visibleIndex >= 0 && visibleIndex < visibleSiblings.length - 1
                  ? (visibleIndex + 2 < visibleSiblings.length ? visibleSiblings[visibleIndex + 2].id : null)
                  : undefined;
                if (after !== undefined) void dropBefore(task.id, after);
              }}
              className="rounded-md p-1.5 text-muted transition hover:bg-accentsoft hover:text-accent disabled:cursor-not-allowed disabled:opacity-25 focus-ring"
            >
              <ArrowDown size={14} />
            </button>
            <button
              type="button"
              data-pt-delete={task.id}
              title="删除任务"
              aria-label={`删除任务：${task.title}`}
              onClick={() => setDeleting(task)}
              className="rounded-md p-1.5 text-muted transition hover:bg-danger/10 hover:text-danger focus-ring"
            >
              <Trash2 size={14} />
            </button>
          </div>
        </div>
        {children.length > 0 && open && (
          <ul data-pt-children={task.id}>
            {children.map((child, childIndex) =>
              visibleIds.has(child.id) ? renderNode(child, depth + 1, children, childIndex) : null,
            )}
          </ul>
        )}
      </li>
    );
  }

  return (
    <div className="space-y-4" data-plan-tasks-view>
      <section className="card-surface overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 px-4 py-4 sm:px-5">
          <div className="min-w-0 flex-1">
            <h2 className="font-serif text-xl font-semibold text-ink">任务</h2>
            <p className="mt-0.5 text-xs leading-relaxed text-muted">
              拖左侧把手或用上下箭头调整同级顺序；子任务继承父任务的分区，完成后进度自动汇总。
            </p>
          </div>
          <button
            type="button"
            data-pt-new
            onClick={() => openCreateTask({ plannedDate: todayKey, zoneId: zoneFilter !== 'all' ? zoneFilter : null })}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-ctrl bg-accent px-3.5 py-2 text-sm font-medium text-white shadow-sm transition hover:brightness-105 focus-ring"
          >
            <Plus size={15} /> 新建任务
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-line bg-paper/40 px-4 py-3 sm:px-5" data-pt-filters>
          <select
            value={zoneFilter}
            onChange={(event) => setZoneFilter(event.target.value)}
            data-pt-filter-zone
            aria-label="按分区筛选"
            className="h-9 max-w-[170px] rounded-ctrl border border-line bg-surface px-2.5 text-xs text-ink outline-none focus:border-accent"
          >
            <option value="all">全部区</option>
            {data.zones.map((zone) => (
              <option key={zone.id} value={zone.id}>{zone.name}（{zonePendingCount(data.tasks, zone.id)}）</option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}
            data-pt-filter-status
            aria-label="按状态筛选"
            className="h-9 max-w-[150px] rounded-ctrl border border-line bg-surface px-2.5 text-xs text-ink outline-none focus:border-accent"
          >
            <option value="open">未完成</option>
            <option value="done">已完成</option>
            <option value="all">全部状态</option>
          </select>
          <select
            value={importanceFilter}
            onChange={(event) => setImportanceFilter(event.target.value as 'all' | StudyImportance)}
            data-pt-filter-importance
            aria-label="按重要度筛选"
            className="h-9 max-w-[150px] rounded-ctrl border border-line bg-surface px-2.5 text-xs text-ink outline-none focus:border-accent"
          >
            <option value="all">全部重要度</option>
            {(['critical', 'high', 'medium', 'low'] as StudyImportance[]).map((level) => (
              <option key={level} value={level}>{IMPORTANCE_LABEL[level]}</option>
            ))}
          </select>
          <span data-pt-summary className="ml-auto text-[11px] text-muted">
            显示 {visibleCount} 项 · 未完成 {undoneCount} 项
          </span>
          {hasActiveFilter && (
            <button
              type="button"
              data-pt-filter-clear
              onClick={() => { setZoneFilter('all'); setStatusFilter('open'); setImportanceFilter('all'); }}
              className="rounded-ctrl border border-line bg-surface px-2.5 py-1.5 text-[11px] text-muted transition hover:border-accent hover:text-accent focus-ring"
            >
              清空筛选
            </button>
          )}
        </div>

        <div className="border-t border-line" data-pt-tree-wrap>
          {visibleCount === 0 ? (
            <div className="px-5 py-10 text-center" data-pt-empty>
              <p className="text-sm text-ink">没有符合条件的任务</p>
              <p className="mt-1 text-xs leading-relaxed text-muted">
                {selectedZone ? `「${selectedZone.name}」里暂时没有符合条件的任务。` : '调整筛选条件，或新建一件要做的事。'}
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                {hasActiveFilter && (
                  <button
                    type="button"
                    onClick={() => { setZoneFilter('all'); setStatusFilter('open'); setImportanceFilter('all'); }}
                    className="rounded-ctrl border border-line bg-surface px-3 py-1.5 text-xs text-ink transition hover:border-accent hover:text-accent focus-ring"
                  >
                    清空筛选
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openCreateTask({ plannedDate: todayKey, zoneId: zoneFilter !== 'all' ? zoneFilter : null })}
                  className="rounded-ctrl bg-accent px-3 py-1.5 text-xs font-medium text-white transition hover:brightness-105 focus-ring"
                >
                  + 新建任务
                </button>
              </div>
            </div>
          ) : (
            <ul data-pt-tree className="min-w-0">
              {roots.map((root, index) =>
                visibleIds.has(root.id) ? renderNode(root, 0, roots, index) : null,
              )}
            </ul>
          )}
        </div>
        <div className="border-t border-line bg-paper/40 px-4 py-2.5 text-[11px] leading-relaxed text-muted sm:px-5">
          提示：拖动排序只在同一父任务下生效；要调整所属分区请在编辑弹层里修改。已完成的任务可通过工作台「今天已完成」撤销最近一条完成记录后重新打开。
        </div>
      </section>

      <ConfirmDialog
        open={deleting !== null}
        title={deleting ? `删除「${deleting.title}」？` : '删除任务'}
        message={deleting && data.tasks.some((task) => task.parentId === deleting.id)
          ? '它下面的子任务会一起删除，相关的进度、完成记录也会清除，此操作不可撤销。'
          : '与它相关的进度、完成记录也会清除，此操作不可撤销。'}
        confirmLabel="删除"
        danger
        onConfirm={confirmDelete}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
