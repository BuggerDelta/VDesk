import { useNavigate } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { useStudyDesk } from '@/modules/vdesk/study/useStudyDesk'
import { TodayPlanPanel } from '@/modules/vdesk/study/TodayPlanPanel'
import { ZonePanel, WeeklyPlan } from '@/modules/vdesk/study/StudyPanels'
import { TaskDialog } from '@/modules/vdesk/study/TaskDialog'
import { StudySettingsSection } from '@/modules/settings/StudySettingsSection'
import { DEFAULT_ZONE_ID } from '@/core/study/constants'
import { useState } from 'react'
import type { StudyTask } from '@/core/study/types'

/** 「计划」界面：今日计划（升级版）+ 每周计划 + 可用时间与分区 + 规划模式/工作日节假日配置。 */
export function PlanPage() {
  const navigate = useNavigate()
  const { todayKey, data, derived, plan } = useStudyDesk()
  const zones = data?.zones ?? []
  const tasks = data?.tasks ?? []
  const [editingTask, setEditingTask] = useState<StudyTask | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [dialogDay, setDialogDay] = useState<string | undefined>(undefined)
  const activeGroups = plan?.groups.filter((g) => g.key !== 'deferred').reduce((sum, g) => sum + g.items.length, 0) ?? 0

  return (
    <div data-plan-page className="mx-auto w-full min-w-0 max-w-[1120px] px-3 py-4 sm:px-4 md:px-8 md:py-8">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-serif text-[24px] font-semibold leading-tight text-ink md:text-[28px]">计划</h1>
          <p className="mt-1 text-sm text-muted">
            今日要做 {activeGroups} 项 · 今天{derived?.todayDayType === 'holiday' ? '是节假日' : '是工作日'}。在这里配置分区额度、每周安排与规划模式。
          </p>
        </div>
        <button
          type="button"
          onClick={() => navigate('/')}
          className="inline-flex items-center gap-1.5 rounded-ctrl border border-line bg-surface px-3 py-2 text-xs text-muted transition hover:border-accent hover:text-accent focus-ring"
        >
          <ArrowLeft size={13} /> 回首页开干
        </button>
      </header>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <TodayPlanPanel />
        </div>
        <div className="flex flex-col gap-4">
          {derived && zones.length > 0 && (
            <ZonePanel zones={zones} capacities={derived.capacities.byZone} globalRemaining={derived.capacities.globalRemaining} dayType={derived.todayDayType} />
          )}
          <StudySettingsSection embedded />
        </div>
      </div>

      <div className="mt-4">
        <WeeklyPlan
          tasks={tasks}
          zones={zones}
          todayKey={todayKey}
          calendar={data?.prefs.calendar ?? { holidayWeekdays: [0, 6], dayOverrides: {} }}
          onEdit={(task) => {
            setEditingTask(task)
            setDialogDay(undefined)
            setDialogOpen(true)
          }}
          onAddForDay={(dayKey) => {
            setEditingTask(null)
            setDialogDay(dayKey)
            setDialogOpen(true)
          }}
        />
      </div>

      <TaskDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        task={editingTask}
        zones={zones.length > 0 ? zones : [{ id: DEFAULT_ZONE_ID, name: '学习', color: '#4f6ef7', workdayMinutes: 120, holidayMinutes: 180, createdAt: 0 }]}
        todayKey={todayKey}
        defaultZoneId={zones.find((z) => z.id === DEFAULT_ZONE_ID)?.id ?? zones[0]?.id ?? DEFAULT_ZONE_ID}
        defaultPlannedDate={dialogDay}
        hasChildren={editingTask ? tasks.some((t) => t.parentId === editingTask.id) : false}
      />
    </div>
  )
}
