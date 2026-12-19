import { useLiveQuery } from 'dexie-react-hooks'
import clsx from 'clsx'
import { CalendarPlus, Check } from 'lucide-react'
import { db } from '@/core/db/schema'
import { addSourceToPlan } from '@/core/study/repo'
import type { StudyLinkKind } from '@/core/study/types'
import { toast } from '@/core/store/toast'

export interface AddToPlanButtonProps {
  kind: StudyLinkKind
  sourceId: string
  title: string
  className?: string
}

/** 把试卷 / 笔记 / 错题一键加入今日计划；已在计划中时置灰。 */
export function AddToPlanButton({ kind, sourceId, title, className }: AddToPlanButtonProps) {
  const added = useLiveQuery(async () => {
    const rows = await db.studyTasks.where('linkKind').equals(kind).toArray()
    return rows.some((task) => task.linkId === sourceId && task.status !== 'done')
  }, [kind, sourceId])

  async function handleClick() {
    if (added) {
      toast.info('这项已经在计划中了')
      return
    }
    try {
      const result = await addSourceToPlan(kind, sourceId, title || '未命名')
      if (result.added) toast.success(`已把「${title || '未命名'}」加入今日计划`)
      else toast.info('这项已经在计划中了')
    } catch (error) {
      toast.error('加入计划失败：' + (error instanceof Error ? error.message : String(error)))
    }
  }

  return (
    <button
      type="button"
      onClick={() => void handleClick()}
      aria-label={added ? '已在今日计划中' : '加入今日计划'}
      title={added ? '已在今日计划中' : '加入今日计划'}
      data-add-to-plan={kind}
      data-added={added ? 'on' : 'off'}
      className={clsx(
        'flex h-8 shrink-0 items-center gap-1.5 rounded-ctrl border px-2.5 text-[13px] transition-colors focus-ring',
        added
          ? 'cursor-default border-success/40 bg-success/10 text-success'
          : 'border-line bg-surface text-ink hover:border-accent hover:text-accent',
        className,
      )}
    >
      {added ? <Check size={14} /> : <CalendarPlus size={14} />}
      <span>{added ? '已在计划中' : '加入计划'}</span>
    </button>
  )
}
