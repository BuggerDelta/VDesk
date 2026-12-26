import { CheckCircle2, Coffee, Play, Plus, Square, Timer, Clock3, ChevronRight } from 'lucide-react';
import { toast } from '@/core/store/toast';
import { formatElapsed, sessionWorkMs } from '@/core/study/session';
import { formatCompactDuration, formatHHmm } from '@/core/study/time';
import type { StudyTask, StudyZone } from '@/core/study/types';
import type { PlanController } from './controller';
import { ImportanceChip, ProgressBar, ZoneIcon, logicalDayRange, zonePendingCount } from './PlanBits';

/** 工作台：Clockie 式 hero（开干/休息/继续/离开）+ 分区时间概览 + 今日排程 + 快速开始。 */
export function PlanWorkbench({ ctrl }: { ctrl: PlanController }) {
  const { desk, session, sessionNow, executableTasks, handleStartFlow, handleStart, handleBreak, handleResume, handleComplete } = ctrl;
  const { data, derived, plan, todayKey, now, timeline } = desk;
  if (!data || !derived || !plan) return null;
  const { capacities, investedToday, doneToday, lastUndoable } = derived;
  const globalRemaining = capacities.globalRemaining;
  const currentTask = session ? ctrl.taskById.get(session.taskId) : undefined;
  const working = session?.phase === 'working';
  const breaking = session?.phase === 'break';
  const phaseLabel = working ? '专注中' : breaking ? '休息中' : '离开时间';
  const heroTitle = working ? (currentTask?.title ?? session?.title ?? '专注中') : breaking ? '休息一下，马上回来' : '现在没在干活';
  const pendingCount = executableTasks.length;
  const groupCounts = [
    { key: 'mustDo', label: '现在 / 今天尽量', tone: 'text-danger' },
    { key: 'canDo', label: '可以完成', tone: 'text-accent' },
    { key: 'deferred', label: '时间充裕后延', tone: 'text-muted' },
    { key: 'atRisk', label: '可能做不完', tone: 'text-warning' },
  ].map((group) => ({ ...group, count: plan.groups.find((g) => g.key === group.key)?.items.length ?? 0 }));
  const upcoming = timeline.slice(0, 5);

  function startFromList(task: StudyTask) {
    if (session) {
      if (session.taskId !== task.id) toast.info('当前正在专注另一项，先「休息一下」或「离开」后再切换');
      return;
    }
    void handleStart(task);
  }

  return (
    <div className="space-y-5" data-workbench>
      {/* Hero */}
      <section data-workbench-hero className="relative overflow-hidden rounded-card border border-line bg-surface p-5 shadow-sm sm:p-7">
        <div aria-hidden className="pointer-events-none absolute right-0 -top-24 h-72 w-72 rounded-full bg-accent/10 blur-2xl" />
        <div aria-hidden className="pointer-events-none absolute right-10 top-10 hidden h-24 w-24 rounded-full border border-accent/20 sm:block" />
        <div aria-hidden className="pointer-events-none absolute right-20 top-16 hidden h-3 w-3 rounded-full bg-accent/50 sm:block" />
        <div className="relative min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span data-workbench-phase className="rounded-full bg-accentsoft px-2.5 py-1 text-[11px] font-medium text-accent">{phaseLabel}</span>
            {working && session && (
              <span className="inline-flex items-center gap-1.5 text-xs text-muted">
                <Timer size={13} />
                已专注 <span data-workbench-timer className="font-semibold tabular-nums text-ink">{formatElapsed(sessionWorkMs(session, sessionNow))}</span>
              </span>
            )}
            {breaking && session && (
              <span className="inline-flex items-center gap-1.5 text-xs text-muted">
                <Coffee size={13} />
                休息倒计时 <span data-workbench-timer className="font-semibold tabular-nums text-ink">{formatElapsed(Math.max(0, (session.breakEndsAt ?? 0) - sessionNow))}</span>
              </span>
            )}
          </div>
          <h2 data-workbench-title className="mt-3 break-words font-serif text-2xl font-semibold leading-snug text-ink sm:text-3xl">{heroTitle}</h2>
          <p className="mt-2 text-xs leading-relaxed text-muted">现在 {formatHHmm(now)} · 逻辑日 {logicalDayRange(now)}</p>

          <dl className="mt-5 grid max-w-xl grid-cols-3 gap-3">
            <div data-workbench-stat="available">
              <dt className="text-[11px] text-muted">今日可投入</dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums text-ink sm:text-xl">{formatCompactDuration(Array.from(capacities.byZone.values()).reduce((sum, cap) => sum + cap.effectiveMinutes, 0))}</dd>
            </div>
            <div data-workbench-stat="invested">
              <dt className="text-[11px] text-muted">今日已投入</dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums text-ink sm:text-xl">{formatCompactDuration(investedToday)}</dd>
            </div>
            <div data-workbench-stat="pending">
              <dt className="text-[11px] text-muted">待办</dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums text-ink sm:text-xl">{pendingCount} 件</dd>
            </div>
          </dl>

          <div className="mt-5 flex flex-wrap items-center gap-2.5">
            {!session && (
              <button
                type="button"
                data-workbench-start
                onClick={handleStartFlow}
                className="inline-flex items-center gap-2 rounded-ctrl bg-accent px-6 py-2.5 text-sm font-medium text-white shadow-sm transition hover:brightness-105 focus-ring"
              >
                <Play size={15} fill="currentColor" />
                开干！
              </button>
            )}
            {working && session && (
              <>
                <button
                  type="button"
                  data-workbench-break
                  onClick={() => void handleBreak()}
                  className="inline-flex items-center gap-1.5 rounded-ctrl border border-line bg-surface px-4 py-2.5 text-sm text-ink transition hover:border-accent hover:text-accent focus-ring"
                >
                  <Coffee size={15} />
                  休息一下
                </button>
                {currentTask && (
                  <button
                    type="button"
                    data-workbench-complete
                    onClick={() => void handleComplete(currentTask)}
                    className="inline-flex items-center gap-1.5 rounded-ctrl bg-accent px-4 py-2.5 text-sm font-medium text-white transition hover:brightness-105 focus-ring"
                  >
                    <CheckCircle2 size={15} />
                    完成当前任务
                  </button>
                )}
              </>
            )}
            {breaking && session && (
              <>
                <button
                  type="button"
                  data-workbench-resume
                  onClick={() => void handleResume()}
                  className="inline-flex items-center gap-1.5 rounded-ctrl bg-accent px-5 py-2.5 text-sm font-medium text-white transition hover:brightness-105 focus-ring"
                >
                  <Play size={15} fill="currentColor" />
                  继续开干
                </button>
                {currentTask && (
                  <button
                    type="button"
                    data-workbench-complete
                    onClick={() => void handleComplete(currentTask)}
                    className="inline-flex items-center gap-1.5 rounded-ctrl border border-line bg-surface px-4 py-2.5 text-sm text-ink transition hover:border-accent hover:text-accent focus-ring"
                  >
                    <Square size={14} />
                    完成当前任务
                  </button>
                )}
              </>
            )}
            {session && (
              <span className="min-w-0 truncate text-xs text-muted">当前任务：{session.title}</span>
            )}
          </div>
          <p className="mt-3 text-xs leading-relaxed text-muted">
            {working
              ? '专注计时进行中；「休息一下」或「离开」会把累计的整分钟记到当前任务上。'
              : breaking
                ? '休息 5 分钟，倒计时结束后点「继续开干」接着做。'
                : '点「开干！」先声明你现在有多少时间，再进入干活时间；没排任务时会先带你添加一件要做的事。'}
          </p>
        </div>
      </section>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,340px)]">
        <div className="min-w-0 space-y-5">
          {/* 分区概览 */}
          <section className="card-surface p-4 sm:p-5" data-workbench-zones>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-ink">分区与时间</h3>
              <span className="text-[11px] text-muted">{formatCompactDuration(globalRemaining)} 公共时间可用</span>
              <button type="button" onClick={ctrl.handleOpenSettings} className="ml-auto inline-flex items-center gap-0.5 text-[11px] text-muted transition hover:text-accent focus-ring">
                设置与备份 <ChevronRight size={12} />
              </button>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted">点「加时间」给分区补充可用时间；点「添加任务」把要做的事放进分区。</p>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              {data.zones.map((zone) => {
                const cap = capacities.byZone.get(zone.id);
                const count = zonePendingCount(data.tasks, zone.id);
                const fixedPercent = cap && cap.dailyFixedMinutes > 0 ? (cap.fixedRemainingMinutes / cap.dailyFixedMinutes) * 100 : 0;
                return (
                  <div key={zone.id} data-workbench-zone={zone.id} className="flex min-w-0 flex-col rounded-2xl border border-line bg-paper/60 p-3.5">
                    <div className="flex items-center gap-2">
                      <ZoneIcon zone={zone} />
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{zone.name}</span>
                      <span className="shrink-0 text-[11px] text-muted">{count} 件待办</span>
                    </div>
                    <div className="mt-2 flex items-baseline gap-1.5">
                      <span className="text-lg font-semibold tabular-nums text-ink">{formatCompactDuration(cap?.effectiveMinutes ?? 0)}</span>
                      <span className="text-[11px] text-muted">现在可用</span>
                      <span className="ml-auto text-[11px] text-muted">固定额度剩 {formatCompactDuration(cap?.fixedRemainingMinutes ?? 0)}</span>
                    </div>
                    <ProgressBar percent={fixedPercent} className="mt-2" />
                    <div className="mt-3 flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        data-workbench-zone-addtime={zone.id}
                        onClick={() => ctrl.openAddTimeDialog({ zoneId: zone.id, startAfter: false })}
                        className="rounded-ctrl border border-line bg-surface px-2.5 py-1 text-[11px] text-ink transition hover:border-accent hover:text-accent focus-ring"
                      >
                        + 加时间
                      </button>
                      <button
                        type="button"
                        data-workbench-zone-addtask={zone.id}
                        onClick={() => ctrl.openCreateTask({ zoneId: zone.id, plannedDate: todayKey })}
                        className="rounded-ctrl border border-line bg-surface px-2.5 py-1 text-[11px] text-ink transition hover:border-accent hover:text-accent focus-ring"
                      >
                        <Plus size={11} className="mr-0.5 inline" /> 添加任务
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 今日排程 */}
          <section className="card-surface p-4 sm:p-5" data-workbench-timeline>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-ink">今日排程</h3>
              <span className="text-[11px] text-muted">按重要程度和截止时间排出先后</span>
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {groupCounts.map((group) => (
                <span key={group.key} data-workbench-group={group.key} className="inline-flex items-center gap-1 rounded-full border border-line bg-paper px-2.5 py-1 text-[11px] text-muted">
                  <span className={group.tone}>{group.label}</span>
                  <span className="font-medium tabular-nums text-ink">{group.count}</span>
                </span>
              ))}
            </div>
            {upcoming.length === 0 ? (
              <p className="mt-4 rounded-xl border border-dashed border-line px-4 py-5 text-center text-xs text-muted">
                暂无排程。添加任务并给一点可用时间，这里就会排出今天先做什么。
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-line">
                {upcoming.map((item) => (
                  <li key={item.task.id} data-workbench-timeline-item={item.task.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5">
                    <span className="w-[92px] shrink-0 text-[11px] tabular-nums text-muted">{formatHHmm(item.startAt)}–{formatHHmm(item.endAt)}</span>
                    <span className="min-w-0 flex-1 truncate text-sm text-ink">{item.task.title}</span>
                    <span className="shrink-0 text-[11px] text-muted">{formatCompactDuration(item.scheduledMinutes)}</span>
                    <ImportanceChip importance={item.task.importance} />
                    <button
                      type="button"
                      onClick={() => startFromList(item.task)}
                      disabled={working || breaking}
                      title={session ? '当前有进行中的会话，先休息或离开后再切换' : '开始这件任务'}
                      className="inline-flex shrink-0 items-center gap-1 rounded-ctrl border border-line bg-surface px-2 py-1 text-[11px] text-ink transition hover:border-accent hover:text-accent disabled:cursor-not-allowed disabled:opacity-40 focus-ring"
                    >
                      <Play size={11} /> 开始
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <div className="min-w-0 space-y-5">
          {/* 快速开始 */}
          <section className="card-surface p-4 sm:p-5" data-workbench-quick>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-ink">快速开始</h3>
              <span className="ml-auto text-[11px] text-muted">开干时再声明时间</span>
            </div>
            <button
              type="button"
              data-workbench-new-task
              onClick={() => ctrl.openCreateTask({ plannedDate: todayKey })}
              className="mt-3 flex w-full items-center gap-2 rounded-2xl border border-dashed border-line bg-paper/60 px-3.5 py-3 text-left text-sm text-muted transition hover:border-accent hover:text-accent focus-ring"
            >
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accentsoft text-accent"><Plus size={15} /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-ink">新任务</span>
                <span className="block truncate text-[11px] text-muted">先把要做的事加进来</span>
              </span>
            </button>
            {executableTasks.length > 0 && (
              <ul className="mt-3 space-y-1.5">
                {executableTasks.slice(0, 4).map((task) => {
                  const zone = zoneOf(data.zones, task.zoneId);
                  return (
                    <li key={task.id} data-workbench-quick-item={task.id} className="flex min-w-0 items-center gap-2 rounded-xl bg-paper/70 px-2.5 py-2">
                      {zone && <ZoneIcon zone={zone} size={13} />}
                      <span className="min-w-0 flex-1 truncate text-xs text-ink">{task.title}</span>
                      <span className="shrink-0 text-[11px] tabular-nums text-muted">{formatCompactDuration(Math.max(1, task.estimateMinutes - task.spentMinutes))}</span>
                      <button
                        type="button"
                        onClick={() => startFromList(task)}
                        disabled={!!session}
                        title={session ? '当前有进行中的会话' : '开始这件任务'}
                        className="shrink-0 rounded-full border border-line bg-surface p-1.5 text-accent transition hover:border-accent disabled:cursor-not-allowed disabled:opacity-40 focus-ring"
                        aria-label={`开始 ${task.title}`}
                      >
                        <Play size={11} fill="currentColor" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {executableTasks.length === 0 && (
              <p className="mt-3 text-[11px] leading-relaxed text-muted">还没有待办任务，点上面的「新任务」写下第一件要做的事。</p>
            )}
          </section>

          {/* 今日已完成 */}
          <section className="card-surface p-4 sm:p-5" data-workbench-done>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-ink">今天已完成</h3>
              <span className="ml-auto text-[11px] text-muted">{doneToday.length} 项</span>
            </div>
            {doneToday.length === 0 ? (
              <p className="mt-2 text-[11px] leading-relaxed text-muted">还没有任何推进或完成记录。做完一段就来这里看到它。</p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {doneToday.slice(0, 5).map((task) => (
                  <li key={task.id} className="flex items-center gap-2 text-xs text-muted">
                    <CheckCircle2 size={13} className="shrink-0 text-success" />
                    <span className="min-w-0 flex-1 truncate line-through">{task.title}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {lastUndoable && (
                <button
                  type="button"
                  data-workbench-undo
                  onClick={() => void ctrl.handleUndo()}
                  className="inline-flex items-center gap-1 rounded-ctrl border border-line bg-surface px-2.5 py-1 text-[11px] text-ink transition hover:border-accent hover:text-accent focus-ring"
                >
                  撤销最近一条
                </button>
              )}
              <button type="button" onClick={() => ctrl.setView('review')} className="ml-auto text-[11px] text-muted transition hover:text-accent focus-ring">
                查看回顾 →
              </button>
            </div>
          </section>

          <section className="rounded-card border border-line bg-paper/50 px-4 py-3.5">
            <div className="flex items-center gap-2 text-xs font-medium text-ink">
              <Clock3 size={13} className="text-success" />
              本机安全保存
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
              每次改动立即写入本机浏览器。离开会结算整分钟进度并清空当前可用时间，可以撤销；换设备前到「设置与备份」导出一次。
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}

function zoneOf(zones: StudyZone[], zoneId: string) {
  return zones.find((zone) => zone.id === zoneId);
}
