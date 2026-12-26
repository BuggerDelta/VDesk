import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowRight, CheckCircle2, Coffee, Info, Play, Plus, Square, Target, Timer, Clock3, ChevronRight } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from '@/core/store/toast';
import { db } from '@/core/db/schema';
import { getDeskStats } from '@/core/db/repos';
import { DEMO_PAPER_ID, hasDemoData, loadDemoData } from '@/core/demo';
import { addSourceToPlan } from '@/core/study/repo';
import { PINNED_GOAL_LIMIT } from '@/core/study/constants';
import { GOAL_CATEGORY_LABEL, type StudyGoal, type StudyLinkKind } from '@/core/study/types';
import { formatElapsed, sessionWorkMs } from '@/core/study/session';
import { formatCompactDuration, formatHHmm } from '@/core/study/time';
import type { StudyTask, StudyZone } from '@/core/study/types';
import { goalDeadlineText } from '@/modules/goals/GoalsPage';
import { MaybePanel } from '@/modules/vdesk/study/StudyPanels';
import { recentRoute, TodayPlanPanel } from '@/modules/vdesk/study/TodayPlanPanel';
import type { PlanController } from './controller';
import { ImportanceChip, ProgressBar, ZoneIcon, logicalDayRange, zonePendingCount } from './PlanBits';

/** 工作台：Clockie 式 hero（开干/休息/完成当前任务/结束本轮/暂时跳过）+ 分区时间概览 + 今日排程 + 快速开始。 */
export function PlanWorkbench({ ctrl }: { ctrl: PlanController }) {
  const navigate = useNavigate();
  const { desk, session, sessionNow, executableTasks, handleStartFlow, handleBreak, handleResume, handleComplete, handleEndFocus, handleSkipTask } = ctrl;
  const { data, derived, plan, todayKey, now, timeline } = desk;
  if (!data || !derived || !plan) return null;
  const { capacities, investedToday, doneToday, lastUndoable } = derived;
  const stats = useLiveQuery(() => getDeskStats(), []);
  const demoLoaded = useLiveQuery(() => hasDemoData(), []);
  const [demoLoading, setDemoLoading] = useState(false);
  const showDemoBanner = !!stats && demoLoaded === false && stats.papers === 0 && stats.wrongTotal === 0 && stats.notes <= 1;
  const goals = useLiveQuery(() => db.studyGoals.where('status').equals('active').toArray(), []);
  const pinnedGoals = useMemo(
    () => (goals ?? []).filter((goal) => goal.pinned).sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0)).slice(0, PINNED_GOAL_LIMIT),
    [goals],
  );
  const globalRemaining = capacities.globalRemaining;
  const currentTask = session ? ctrl.taskById.get(session.taskId) : undefined;
  const working = session?.phase === 'working';
  const breaking = session?.phase === 'break';
  const phaseLabel = working ? '专注中' : breaking ? '休息中' : '待开始';
  const heroTitle = working ? (currentTask?.title ?? session?.title ?? '专注中') : breaking ? '休息一下，马上回来' : '准备开始专注';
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
      if (session.taskId !== task.id) toast.info('当前正在专注另一项，可用「暂时跳过该任务」或「结束本轮专注」后再切换');
      return;
    }
    ctrl.openAddTimeDialog({ zoneId: task.zoneId, startAfter: true, taskId: task.id });
  }

  const endFocus = () => {
    if (!session) return;
    void handleEndFocus();
  };
  const skipTask = () => {
    if (!session) return;
    void handleSkipTask();
  };
  async function handleLoadDemo() {
    if (demoLoading) return;
    setDemoLoading(true);
    try {
      const result = await loadDemoData();
      toast.success(
        '示例数据已载入：试卷 ' + result.papers + ' 份 · 题目 ' + result.questions +
          ' 道 · 错题 ' + result.wrongItems + ' 道 · 笔记 ' + result.notes + ' 条',
        { action: { label: '打开示例试卷', onClick: () => navigate('/paper/' + DEMO_PAPER_ID) } },
      );
    } catch (error) {
      toast.error('载入示例数据失败：' + (error instanceof Error ? error.message : String(error)));
    } finally {
      setDemoLoading(false);
    }
  }
  async function handleAddSource(kind: StudyLinkKind, id: string, title: string) {
    try {
      const result = await addSourceToPlan(kind, id, title);
      if (result.added) toast.success(`已把「${title}」加入今日计划`);
      else toast.info('这项已经在计划中了');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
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
                <button
                  type="button"
                  data-workbench-end-focus
                  onClick={endFocus}
                  className="inline-flex items-center gap-1.5 rounded-ctrl border border-line bg-surface px-4 py-2.5 text-sm text-ink transition hover:border-danger hover:text-danger focus-ring"
                >
                  <Square size={14} />
                  结束本轮专注
                </button>
                <button
                  type="button"
                  data-workbench-skip
                  onClick={skipTask}
                  className="inline-flex items-center gap-1.5 rounded-ctrl border border-line bg-surface px-4 py-2.5 text-sm text-ink transition hover:border-accent hover:text-accent focus-ring"
                >
                  暂时跳过该任务
                </button>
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
                <button
                  type="button"
                  data-workbench-end-focus
                  onClick={endFocus}
                  className="inline-flex items-center gap-1.5 rounded-ctrl border border-line bg-surface px-4 py-2.5 text-sm font-medium text-ink transition hover:border-danger hover:text-danger focus-ring"
                >
                  <Square size={14} />
                  结束本轮专注
                </button>
                <button
                  type="button"
                  data-workbench-skip
                  onClick={skipTask}
                  className="inline-flex items-center gap-1.5 rounded-ctrl border border-line bg-surface px-4 py-2.5 text-sm text-ink transition hover:border-accent hover:text-accent focus-ring"
                >
                  暂时跳过该任务
                </button>
              </>
            )}
            {session && (
              <span className="min-w-0 truncate text-xs text-muted">当前任务：{session.title}</span>
            )}
          </div>
          <p className="mt-3 text-xs leading-relaxed text-muted">
            {working
              ? '专注计时进行中；「休息一下」会记下当前整分钟进度并暂停。可用时间用完或点「结束本轮专注」才会结束本轮，完成当前任务后会继续下一项。'
              : breaking
                ? '休息 5 分钟，倒计时结束后点「继续开干」接着做；也可以结束本轮专注或暂时跳过当前任务。'
                : '点「开干！」先选择可用时间（分区或公共池），再进入专注；可用时间用完或点「结束本轮专注」才会结束本轮。'}
          </p>
        </div>
      </section>

      {showDemoBanner && (
        <section className="flex min-w-0 flex-wrap items-center gap-3 rounded-card border border-dashed border-accent/40 bg-accentsoft/60 px-4 py-3" data-demo-banner="on">
          <Info size={18} className="shrink-0 text-accent" />
          <div className="min-w-0 flex-1 basis-[200px]">
            <p className="text-sm font-medium">第一次使用？先载入一套示例数据</p>
            <p className="mt-0.5 text-xs leading-relaxed text-muted">
              含数学资料、5 题试卷与作答记录、2 道错题、2 条 BBCode 笔记和今日计划；只新增示例记录，不会影响你的数据。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleLoadDemo()}
            disabled={demoLoading}
            aria-label="载入示例数据"
            data-demo-desktop-load="on"
            className="flex shrink-0 items-center gap-1.5 rounded-ctrl bg-accent px-3.5 py-1.5 text-sm text-white transition hover:brightness-105 disabled:opacity-50 focus-ring"
          >
            {demoLoading ? '载入中…' : '一键载入'}
          </button>
        </section>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,340px)]">
        <div className="min-w-0 space-y-5">
          {/* 分区概览 */}
          <section className="card-surface p-4 sm:p-5" data-workbench-zones>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-ink">分区与时间</h3>
              <span className="text-[11px] text-muted">{formatCompactDuration(globalRemaining)} 公共时间可用</span>
              <button type="button" onClick={() => navigate('/settings?tab=study&section=study-fixed')} className="ml-auto inline-flex items-center gap-0.5 text-[11px] text-muted transition hover:text-accent focus-ring">
                调整固定可用时间 <ChevronRight size={12} />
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
                      title={session ? (session.taskId === item.task.id ? '正在专注这件任务' : '当前有进行中的专注，请用「暂时跳过该任务」或「结束本轮专注」切换') : '开始这件任务（先选择可用时间）'}
                      className="inline-flex shrink-0 items-center gap-1 rounded-ctrl border border-line bg-surface px-2 py-1 text-[11px] text-ink transition hover:border-accent hover:text-accent disabled:cursor-not-allowed disabled:opacity-40 focus-ring"
                    >
                      <Play size={11} /> 开始
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <TodayPlanPanel className="min-w-0" />
        </div>

        <div className="min-w-0 space-y-5">
          <section className="card-surface min-w-0 rounded-card p-4 sm:p-5" data-study-goals>
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                <Target size={14} className="text-accent" /> 钉选目标
                <span data-workbench-goal-count className="text-[11px] font-normal text-muted">（{pinnedGoals.length} / {PINNED_GOAL_LIMIT}）</span>
              </span>
              <button
                type="button"
                onClick={() => navigate('/goals')}
                className="inline-flex shrink-0 items-center gap-0.5 rounded-ctrl px-1.5 py-0.5 text-[11px] text-accent transition hover:bg-accentsoft focus-ring"
              >
                管理目标 <ArrowRight size={12} />
              </button>
            </div>
            {pinnedGoals.length === 0 ? (
              <p data-workbench-goal-empty className="mt-2 rounded-ctrl bg-paper px-3 py-2.5 text-[11px] leading-relaxed text-muted">
                还没有钉选目标。到「目标」页写下想实现的事，最多钉选 {PINNED_GOAL_LIMIT} 个固定在这里。
              </p>
            ) : (
              <ul className="mt-2 flex flex-col gap-1.5">
                {pinnedGoals.map((goal) => (
                  <PinnedGoalRow key={goal.id} goal={goal} now={now} onOpen={() => navigate('/goals')} />
                ))}
              </ul>
            )}
          </section>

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
                        disabled={session?.taskId === task.id}
                        title={session ? (session.taskId === task.id ? '正在专注这件任务' : '当前有进行中的专注，可用「暂时跳过该任务」切换') : '开始这件任务（先选择可用时间）'}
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

          <MaybePanel candidates={derived.candidates ?? []} linked={derived.linked ?? new Set<string>()} onAdd={(kind, id, title) => void handleAddSource(kind, id, title)} />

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
            </div>
          </section>

          <section className="card-surface min-w-0 rounded-card p-4 sm:p-5" data-workbench-recent>
            <h3 className="mb-2.5 text-sm font-semibold text-ink">最近打开</h3>
            {(data.recent ?? []).length === 0 ? (
              <p className="rounded-ctl bg-paper px-3 py-4 text-center text-xs text-muted">还没有打开过任何内容</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {(data.recent ?? []).map((r: { type: string; id: string; title: string }) => (
                  <li key={r.type + r.id}>
                    <button onClick={() => navigate(recentRoute(r as never))} className="flex w-full items-center justify-between gap-2 rounded-ctl px-2 py-1.5 text-left transition hover:bg-paper focus-ring">
                      <span className="truncate text-xs">{r.title}</span>
                      <ArrowRight size={12} className="shrink-0 text-muted/50" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-card border border-line bg-paper/50 px-4 py-3.5">
            <div className="flex items-center gap-2 text-xs font-medium text-ink">
              <Clock3 size={13} className="text-success" />
              本机安全保存
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
              每次改动立即写入本机浏览器。执行中按整分钟把进度记到当前任务上；「结束本轮专注」只结束计时，不会清空已添加的可用时间。换设备前请到「设置 → 数据与备份」导出一次。
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}

function PinnedGoalRow({ goal, now, onOpen }: { goal: StudyGoal; now: number; onOpen: () => void }) {
  const progress = Math.max(0, Math.min(100, Math.round(goal.progress)));
  return (
    <li>
      <button
        type="button"
        data-pinned-goal={goal.id}
        onClick={onOpen}
        className="block w-full min-w-0 rounded-ctl border border-transparent bg-paper px-3 py-2 text-left transition hover:border-accent hover:bg-accentsoft/40 focus-ring"
      >
        <div className="flex items-center gap-2">
          <span className="shrink-0 rounded-full bg-accentsoft px-1.5 py-0.5 text-[10px] font-medium text-accent">{GOAL_CATEGORY_LABEL[goal.category]}</span>
          <span data-pinned-goal-title className="min-w-0 flex-1 truncate text-xs font-medium text-ink">{goal.title}</span>
          <span className="shrink-0 text-[11px] tabular-nums text-muted">{progress}%</span>
        </div>
        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-line/60">
          <div className="h-full rounded-full bg-accent" style={{ width: `${progress}%` }} />
        </div>
        <div className="mt-1 text-[10px] text-muted">{goalDeadlineText(goal, now)}</div>
      </button>
    </li>
  );
}

function zoneOf(zones: StudyZone[], zoneId: string) {
  return zones.find((zone) => zone.id === zoneId);
}
