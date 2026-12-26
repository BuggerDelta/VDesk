import { useMemo } from 'react';
import { Pencil, Play, Plus } from 'lucide-react';
import { ZonePanel, WeeklyPlan } from '@/modules/vdesk/study/StudyPanels';
import { getDirectChildren, remainingMinutesOf, summarizeProgress } from '@/core/study/taskTree';
import { formatCompactDuration } from '@/core/study/time';
import { isTemplate } from '@/core/study/recurrence';
import type { StudyTask } from '@/core/study/types';
import type { StudyDeskData, StudyDeskDerived } from '@/modules/vdesk/study/useStudyDesk';
import type { PlanController } from './controller';
import { ImportanceChip, ZoneIcon } from './PlanBits';

/** 分区页：可用时间与分区管理（ZonePanel）+ 各分区任务配置 + 每周计划。 */
export function PlanZones({ ctrl }: { ctrl: PlanController }) {
  const data = ctrl.desk.data;
  const derived = ctrl.desk.derived;
  if (!data || !derived) return null;
  return <PlanZonesInner ctrl={ctrl} data={data} derived={derived} />;
}

function PlanZonesInner({ ctrl, data, derived }: { ctrl: PlanController; data: StudyDeskData; derived: StudyDeskDerived }) {
  const { desk, openCreateTask, openEditTask } = ctrl;
  const { todayKey } = desk;
  const { capacities, todayDayType } = derived;

  const rootsByZone = useMemo(() => {
    const map = new Map<string, StudyTask[]>();
    const roots = getDirectChildren(data.tasks, null).filter((task) => !isTemplate(task));
    for (const task of roots) {
      const list = map.get(task.zoneId) ?? [];
      list.push(task);
      map.set(task.zoneId, list);
    }
    return map;
  }, [data.tasks]);

  return (
    <div className="space-y-5" data-plan-zones-view>
      <div className="min-w-0">
        <h2 className="font-serif text-xl font-semibold text-ink">分区与时间</h2>
        <p className="mt-1 text-xs leading-relaxed text-muted">
          每个分区有自己的可用时间与待办任务。今天按「{todayDayType === 'holiday' ? '节假日' : '工作日'}」计算固定额度；任务完成情况会汇总到父任务。
        </p>
      </div>

      <ZonePanel
        zones={data.zones}
        capacities={capacities.byZone}
        globalRemaining={capacities.globalRemaining}
        dayType={todayDayType}
      />

      <section className="card-surface p-4 sm:p-5" data-plan-zone-tasks>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-ink">分区里的任务</h3>
          <span className="text-[11px] text-muted">按分区查看和配置要做的事；子任务归在父任务下</span>
        </div>
        <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
          {data.zones.map((zone) => {
            const all = (rootsByZone.get(zone.id) ?? []).filter((task) => task.status !== 'done');
            const visible = all.slice(0, 8);
            const cap = capacities.byZone.get(zone.id);
            const remaining = all.reduce((sum, task) => sum + remainingMinutesOf(task), 0);
            return (
              <div key={zone.id} data-zone-task-card={zone.id} className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-line bg-paper/40">
                <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-3.5 py-3">
                  <ZoneIcon zone={zone} size={16} />
                  <span className="min-w-0 truncate text-sm font-semibold text-ink">{zone.name}</span>
                  <span data-zone-task-count={zone.id} className="rounded-full bg-paper px-2 py-0.5 text-[11px] tabular-nums text-muted">{all.length} 件待办</span>
                  <span className="text-[11px] text-muted">预计还要 {formatCompactDuration(remaining)}</span>
                  <button
                    type="button"
                    data-zone-task-add={zone.id}
                    onClick={() => openCreateTask({ zoneId: zone.id, plannedDate: todayKey })}
                    className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-ctrl border border-line bg-surface px-2.5 py-1 text-[11px] text-ink transition hover:border-accent hover:text-accent focus-ring"
                  >
                    <Plus size={12} /> 添加任务
                  </button>
                </div>
                <div className="px-3.5 py-2 text-[11px] text-muted">
                  当前可用 <span className="font-medium text-ink">{formatCompactDuration(cap?.effectiveMinutes ?? 0)}</span>
                  {' '}· 固定额度剩 {formatCompactDuration(cap?.fixedRemainingMinutes ?? 0)}
                </div>
                {visible.length === 0 ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-6 text-center">
                    <p className="text-xs text-muted">「{zone.name}」里还没有待办任务。</p>
                    <button
                      type="button"
                      data-zone-task-empty-add={zone.id}
                      onClick={() => openCreateTask({ zoneId: zone.id, plannedDate: todayKey })}
                      className="rounded-ctrl bg-accent px-3 py-1.5 text-xs font-medium text-white transition hover:brightness-105 focus-ring"
                    >
                      + 添加第一件任务
                    </button>
                  </div>
                ) : (
                  <ul className="divide-y divide-line/70 border-t border-line/70">
                    {visible.map((task) => {
                      const hasChildren = data.tasks.some((item) => item.parentId === task.id);
                      const progress = summarizeProgress(data.tasks, task.id);
                      return (
                        <li key={task.id} data-zone-task-item={task.id} className="flex items-center gap-2 px-3.5 py-2.5">
                          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accentsoft text-accent">
                            {hasChildren ? <span className="text-[10px] font-semibold tabular-nums">{progress.done}/{progress.total}</span> : <Play size={11} />}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-sm text-ink" title={task.title}>{task.title}</span>
                          <ImportanceChip importance={task.importance} />
                          <span className="hidden shrink-0 text-[11px] tabular-nums text-muted sm:inline">{formatCompactDuration(remainingMinutesOf(task))}</span>
                          <button
                            type="button"
                            data-zone-task-child-add={task.id}
                            title="添加子任务"
                            aria-label={`为 ${task.title} 添加子任务`}
                            onClick={() => openCreateTask({ parentId: task.id, zoneId: task.zoneId })}
                            className="shrink-0 rounded-md p-1.5 text-muted transition hover:bg-accentsoft hover:text-accent focus-ring"
                          >
                            <Plus size={13} />
                          </button>
                          <button
                            type="button"
                            data-zone-task-edit={task.id}
                            title="编辑任务"
                            aria-label={`编辑任务：${task.title}`}
                            onClick={() => openEditTask(task)}
                            className="shrink-0 rounded-md p-1.5 text-muted transition hover:bg-accentsoft hover:text-accent focus-ring"
                          >
                            <Pencil size={13} />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {all.length > visible.length && (
                  <div className="border-t border-line/70 px-3.5 py-2 text-[11px] text-muted">
                    还有 {all.length - visible.length} 项，到「任务」页签查看全部。
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <WeeklyPlan
        tasks={data.tasks}
        zones={data.zones}
        todayKey={todayKey}
        calendar={data.prefs.calendar}
        onEdit={(task) => openEditTask(task)}
        onAddForDay={(dayKey) => openCreateTask({ plannedDate: dayKey, zoneId: null })}
      />
    </div>
  );
}
