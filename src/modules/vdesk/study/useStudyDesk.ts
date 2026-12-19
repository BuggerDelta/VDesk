import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '@/core/db/schema'
import { kvRepo, notesRepo, papersRepo } from '@/core/db/repos'
import { createEmptyUsage, computeAllCapacities } from '@/core/study/capacity'
import { findLastUndoable, sumInvestedMinutes, sumClearedMinutes } from '@/core/study/events'
import { readPrefsFromRow, ensureStudyDay } from '@/core/study/repo'
import { buildPlan, timelineItems, pickCurrentItem, taskProgress } from '@/core/study/schedule'
import { dayTypeOfLogicalKey } from '@/core/study/calendar'
import { isTemplate } from '@/core/study/recurrence'
import { logicalDayKey, DAY_MS } from '@/core/study/time'
import type { WrongItem, Question } from '@/core/types'
import type { StudyLinkKind, StudyTask } from '@/core/study/types'

export interface SourceCandidate {
  key: string
  kind: StudyLinkKind
  id: string
  title: string
  meta: string
  sortAt: number
}

function stripBBCode(text: string): string {
  return text
    .replace(/\[\/?[a-zA-Z]+(?:=[^\]]*)?\]/g, '')
    .replace(/\{\{\s*\d+\s*\}\}/g, '（空）')
    .replace(/\s+/g, ' ')
    .trim()
}

export function previewText(text: string, max = 34): string {
  const clean = stripBBCode(text || '')
  return clean.length > max ? clean.slice(0, max) + '…' : clean || '（无题干）'
}

export function useStudyDesk() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000)
    return () => window.clearInterval(timer)
  }, [])
  const todayKey = logicalDayKey(now)
  useEffect(() => {
    void ensureStudyDay().catch(() => {})
  }, [todayKey])

  const data = useLiveQuery(async () => {
    const [zones, tasks, windows, usageRow, events, prefsRow, recent, papers, notes, wrongItems, questions] = await Promise.all([
      db.studyZones.toArray(),
      db.studyTasks.toArray(),
      db.studyWindows.toArray(),
      db.studyUsage.get(todayKey),
      db.studyEvents.toArray(),
      db.kv.get('study.prefs'),
      kvRepo.recent(),
      papersRepo.list(),
      notesRepo.list(),
      db.wrongItems.toArray(),
      db.questions.toArray(),
    ])
    return {
      zones: zones.sort((a, b) => (a.id === 'zone-unassigned' ? 1 : 0) - (b.id === 'zone-unassigned' ? 1 : 0) || a.createdAt - b.createdAt),
      tasks,
      windows,
      usage: usageRow ?? createEmptyUsage(todayKey),
      events,
      prefs: readPrefsFromRow(prefsRow),
      recent,
      papers,
      notes,
      wrongItems,
      questions,
    }
  }, [todayKey])

  const plan = useMemo(() => {
    if (!data) return undefined
    return buildPlan({
      tasks: data.tasks,
      zones: data.zones,
      windows: data.windows,
      usage: data.usage,
      now,
      calendar: data.prefs.calendar,
      mode: data.prefs.planningMode,
    })
  }, [data, now])

  const derived = useMemo(() => {
    if (!data) return undefined
    const capacities = computeAllCapacities(data.zones, data.prefs.calendar, todayKey, data.windows, data.usage)
    const investedToday = sumInvestedMinutes(data.events, todayKey)
    const clearedToday = sumClearedMinutes(data.events, todayKey)
    const sortedEvents = [...data.events].sort((a, b) => a.at - b.at)
    const lastUndoable = findLastUndoable(sortedEvents)
    const linked = new Set(
      data.tasks.filter((t) => t.status !== 'done' && t.linkKind && t.linkId).map((t) => `${t.linkKind}:${t.linkId}`),
    )
    const doneToday = data.tasks.filter((t) => t.status === 'done' && t.doneAt !== null && logicalDayKey(t.doneAt) === todayKey)
    const candidates: SourceCandidate[] = []
    for (const paper of data.papers) {
      candidates.push({
        key: `paper:${paper.id}`,
        kind: 'paper',
        id: paper.id,
        title: paper.title || '未命名试卷',
        meta: `试卷 · ${paper.subject || '未分类'} · ${paper.questionIds?.length ?? 0} 题`,
        sortAt: paper.updatedAt ?? 0,
      })
    }
    for (const note of data.notes) {
      candidates.push({
        key: `note:${note.id}`,
        kind: 'note',
        id: note.id,
        title: note.title || '未命名笔记',
        meta: `笔记${note.tags?.length ? ' · ' + note.tags.slice(0, 2).join('、') : ''}`,
        sortAt: note.updatedAt ?? 0,
      })
    }
    const questionById = new Map<string, Question>(data.questions.map((q) => [q.id, q]))
    const soon = now + 3 * DAY_MS
    for (const item of data.wrongItems as WrongItem[]) {
      if (item.mastery >= 2) continue
      if ((item.nextReviewAt ?? 0) > soon) continue
      const question = questionById.get(item.questionId)
      const due = (item.nextReviewAt ?? 0) <= now
      candidates.push({
        key: `wrong:${item.id}`,
        kind: 'wrong',
        id: item.id,
        title: previewText(question?.stem ?? '', 30),
        meta: `错题 · ${item.subject || '未分类'} · ${due ? '已到复习时间' : '即将到期'}`,
        sortAt: item.nextReviewAt ?? 0,
      })
    }
    candidates.sort((a, b) => {
      const pa = a.kind === 'wrong' ? 0 : 1
      const pb = b.kind === 'wrong' ? 0 : 1
      if (pa !== pb) return pa - pb
      return a.kind === 'wrong' ? a.sortAt - b.sortAt : b.sortAt - a.sortAt
    })
    return {
      capacities,
      investedToday,
      clearedToday,
      lastUndoable,
      linked,
      doneToday,
      candidates,
      todayDayType: dayTypeOfLogicalKey(todayKey, data.prefs.calendar),
    }
  }, [data, now, todayKey])

  const currentItem = plan ? pickCurrentItem(plan) : undefined
  const timeline = plan ? timelineItems(plan) : []
  const currentProgress = currentItem ? taskProgress(currentItem.task) : undefined
  const templates = (data?.tasks ?? []).filter((t) => isTemplate(t))

  return { now, todayKey, data, plan, derived, currentItem, timeline, currentProgress, templates }
}

export type StudyDeskData = NonNullable<ReturnType<typeof useStudyDesk>['data']>
export type StudyDeskDerived = NonNullable<ReturnType<typeof useStudyDesk>['derived']>
export type { StudyTask }