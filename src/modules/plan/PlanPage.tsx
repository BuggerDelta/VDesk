import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Clock, Download, Hourglass, LayoutDashboard, ListTodo, Plus, Settings,
} from 'lucide-react';
import { toast } from '@/core/store/toast';
import { exportBackup } from '@/core/export/backup';
import { DEFAULT_ZONE_ID } from '@/core/study/constants';
import { formatCompactDuration, formatHHmm } from '@/core/study/time';
import { sumClearedMinutes } from '@/core/study/events';
import { TaskDialog } from '@/modules/vdesk/study/TaskDialog';
import { usePlanController, type PlanView } from './controller';
import { AddTimeDialog } from './AddTimeDialog';
import { logicalDayRange, ZoneIcon, zonePendingCount } from './PlanBits';
import { PlanWorkbench } from './PlanWorkbench';
import { PlanTasks } from './PlanTasks';
import { PlanZones } from './PlanZones';

const NAV_ITEMS: { key: PlanView; label: string; sidebarLabel: string; icon: typeof LayoutDashboard }[] = [
  { key: 'workbench', label: '工作台', sidebarLabel: '今日总览', icon: LayoutDashboard },
  { key: 'tasks', label: '任务', sidebarLabel: '任务清单', icon: ListTodo },
  { key: 'zones', label: '分区', sidebarLabel: '分区与时间', icon: Hourglass },
];

/** 「计划」界面：统一工作台（顶栏状态与页签 + 左侧分区导航 + 工作台/任务/分区），设置统一跳转到设置页。 */
export function PlanPage() {
  const ctrl = usePlanController();
  const navigate = useNavigate();
  const { desk, session, view, setView, taskDialog, addTimeDialog } = ctrl;
  const now = desk.now;
  const data = desk.data;
  const derived = desk.derived;

  const handleExport = useCallback(async () => {
    try {
      const result = await exportBackup('zip');
      toast.success(`已导出备份：${result.fileName}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }, []);

  if (!data || !derived) {
    return (
      <div data-plan-page className="flex min-h-[50vh] w-full items-center justify-center p-6 text-sm text-muted">
        正在加载计划…
      </div>
    );
  }

  const { zones, tasks } = data;
  const { capacities } = derived;
  const { todayKey } = desk;
  const clearedToday = sumClearedMinutes(data.events, todayKey);
  const phase = session ? (session.phase === 'working' ? '专注中' : '休息中') : '未开始';
  const phaseTone = session
    ? session.phase === 'working'
      ? 'bg-success'
      : 'bg-blue'
    : 'bg-muted';
  const workingTask = session ? ctrl.taskById.get(session.taskId) : undefined;
  const editingTask = taskDialog.task;
  const hasChildren = editingTask ? tasks.some((item) => item.parentId === editingTask.id) : false;
  const zoneOptions = zones.length > 0
    ? zones
    : [{ id: DEFAULT_ZONE_ID, name: '学习', color: '#4f6ef7', workdayMinutes: 120, holidayMinutes: 180, createdAt: 0 }];
  const pendingByZone = new Map(zones.map((zone) => [zone.id, zonePendingCount(tasks, zone.id)]));
  const totalPending = ctrl.executableTasks.length;

  const openSettings = (section: string) => navigate(`/settings?tab=study&section=${section}`);

  const tabButton = (item: (typeof NAV_ITEMS)[number], wide: boolean) => {
    const Icon = item.icon;
    const active = view === item.key;
    return (
      <button
        key={`${wide ? 'side' : 'top'}-${item.key}`}
        type="button"
        {...(wide ? { 'data-plan-nav': item.key } : { 'data-plan-tab': item.key })}
        aria-current={active ? 'page' : undefined}
        onClick={() => setView(item.key)}
        className={wide
          ? `flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] transition focus-ring ${active ? 'bg-accentsoft font-semibold text-accent' : 'text-ink hover:bg-accentsoft/60'}`
          : `inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs transition focus-ring ${active ? 'bg-accent font-medium text-white' : 'text-muted hover:bg-accentsoft hover:text-accent'}`}
      >
        <Icon size={wide ? 16 : 13} /> {wide ? item.sidebarLabel : item.label}
      </button>
    );
  };

  return (
    <div data-plan-page className="flex min-h-full w-full min-w-0 flex-col">
      <header
        className="sticky top-0 z-30 flex min-h-[52px] shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-paper px-4 py-2 md:px-6 xl:flex-nowrap xl:py-0"
        data-plan-topbar
      >
        <div className="flex min-w-0 shrink-0 items-baseline gap-2">
          <span className="hidden h-7 w-7 shrink-0 items-center justify-center self-center rounded-lg bg-accentsoft text-accent sm:flex">
            <Clock size={16} strokeWidth={1.8} />
          </span>
          <h1 className="shrink-0 text-[15px] font-semibold leading-none serif">计划</h1>
          <span className="hidden truncate text-xs text-muted md:inline">现在该干什么</span>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-muted" data-plan-status>
          <span data-plan-status-phase={session?.phase ?? 'off'} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2 py-0.5 text-ink">
            <span className={`h-1.5 w-1.5 rounded-full ${phaseTone}`} /> {phase}
            {session?.phase === 'working' && workingTask && (
              <span className="hidden max-w-[150px] truncate text-muted lg:inline">· {workingTask.title}</span>
            )}
          </span>
          <span data-plan-clock className="hidden sm:inline">现在 {formatHHmm(now)} · 逻辑日 {logicalDayRange(now)}</span>
          <span data-plan-top-invested>今日已投入 {formatCompactDuration(derived.investedToday)}</span>
          <span data-plan-top-cleared className="hidden lg:inline">已清空 {formatCompactDuration(clearedToday)}</span>
        </div>

        <div className="ml-auto flex shrink-0 flex-wrap items-center gap-1.5">
          <nav className="hidden items-center gap-0.5 rounded-full border border-line bg-surface p-0.5 xl:flex" aria-label="计划页签">
            {NAV_ITEMS.map((item) => tabButton(item, false))}
          </nav>
          <button
            type="button"
            data-plan-new-task
            onClick={() => ctrl.openCreateTask({ plannedDate: todayKey })}
            className="inline-flex items-center gap-1.5 rounded-ctrl bg-accent px-3 py-1.5 text-xs font-medium text-white transition hover:brightness-105 focus-ring"
          >
            <Plus size={13} /> 新建任务
          </button>
          <button
            type="button"
            data-plan-export
            onClick={() => void handleExport()}
            className="inline-flex items-center gap-1.5 rounded-ctrl border border-line bg-surface px-3 py-1.5 text-xs text-ink transition hover:border-accent hover:text-accent focus-ring"
          >
            <Download size={13} /> 导出备份
          </button>
          <button
            type="button"
            data-plan-settings-link
            onClick={() => openSettings('study')}
            className="inline-flex items-center gap-1.5 rounded-ctrl border border-line bg-surface px-3 py-1.5 text-xs text-ink transition hover:border-accent hover:text-accent focus-ring"
          >
            <Settings size={13} /> 设置
          </button>
        </div>

        <nav className="flex w-full items-center gap-1 overflow-x-auto border-t border-line/70 pt-2 sm:px-0 xl:hidden" aria-label="计划页签（移动）">
          {NAV_ITEMS.map((item) => tabButton(item, false))}
        </nav>
      </header>

      <div className="mx-auto flex w-full max-w-[1440px] min-w-0 flex-1 items-start gap-0">
        <aside className="sticky top-[52px] hidden w-[236px] shrink-0 flex-col gap-4 self-start p-4 sm:p-5 xl:flex" data-plan-sidebar>
          <div className="card-surface p-2.5">
            <div className="px-2 pb-1.5 pt-1 text-[10px] font-medium uppercase tracking-wider text-muted">工作台</div>
            <nav className="space-y-1" aria-label="计划导航">
              {NAV_ITEMS.map((item) => tabButton(item, true))}
              <button
                type="button"
                data-plan-nav="settings"
                onClick={() => openSettings('study')}
                className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] text-ink transition hover:bg-accentsoft/60 focus-ring"
              >
                <Settings size={16} /> 学习设置
              </button>
            </nav>
          </div>

          <div className="card-surface p-3.5" data-plan-sidebar-zones>
            <div className="flex items-center gap-2 text-xs font-semibold text-ink">
              <span>分区</span>
              <span className="text-[11px] font-normal text-muted">· {totalPending} 件待办</span>
            </div>
            <div className="mt-2.5 space-y-1">
              {zones.map((zone) => (
                <button
                  key={zone.id}
                  type="button"
                  data-plan-sidebar-zone={zone.id}
                  onClick={() => setView('zones')}
                  className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-left text-xs text-ink transition hover:bg-accentsoft/60 focus-ring"
                >
                  <ZoneIcon zone={zone} size={13} />
                  <span className="min-w-0 flex-1 truncate">{zone.name}</span>
                  <span className="shrink-0 tabular-nums text-[11px] text-muted">{pendingByZone.get(zone.id) ?? 0} 件</span>
                </button>
              ))}
            </div>
          </div>

          <div className="card-surface p-3.5" data-plan-sidebar-safe>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
              <span className="h-1.5 w-1.5 rounded-full bg-success" /> 本机安全保存
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
              每次改动立即写入浏览器本地。换设备前请到「设置 → 数据与备份」里导出一次。
            </p>
            <div className="mt-2.5 h-1 w-full overflow-hidden rounded-full bg-line/60">
              <div className="h-full w-[72%] rounded-full bg-success" />
            </div>
            <div className="mt-1.5 text-[10px] text-muted">数据只存在这台设备的浏览器里</div>
          </div>
        </aside>

        <main className="min-w-0 flex-1 p-4 sm:p-6 lg:p-8" data-plan-content>
          <div className="mx-auto w-full min-w-0 max-w-[1180px]">
            {view === 'workbench' && <PlanWorkbench ctrl={ctrl} />}
            {view === 'tasks' && <PlanTasks ctrl={ctrl} />}
            {view === 'zones' && <PlanZones ctrl={ctrl} />}
          </div>
        </main>
      </div>

      <TaskDialog
        open={taskDialog.open}
        onClose={ctrl.closeTaskDialog}
        task={taskDialog.task}
        zones={zoneOptions}
        todayKey={todayKey}
        defaultZoneId={taskDialog.zoneId ?? undefined}
        defaultPlannedDate={taskDialog.plannedDate ?? undefined}
        defaultParentId={taskDialog.parentId}
        hasChildren={hasChildren}
      />
      <AddTimeDialog
        open={addTimeDialog.open}
        initialZoneId={addTimeDialog.zoneId}
        startAfter={addTimeDialog.startAfter}
        zones={zones}
        capacities={capacities.byZone}
        globalRemaining={capacities.globalRemaining}
        onClose={ctrl.closeAddTimeDialog}
        onConfirm={ctrl.confirmAddTime}
      />
    </div>
  );
}

