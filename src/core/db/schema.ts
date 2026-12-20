import Dexie, { type Table } from 'dexie'
import type {
  VNode, Question, Paper, Attempt, WrongItem, Note, PlanItem,
  ChatSession, ChatMessage, OpLog, BankItem,
} from '@/core/types'
import type {
  StudyZone, StudyTask, StudyTimeWindow, StudyDayUsage, StudyEvent, StudyRecurrenceException, StudyGoal,
} from '@/core/study/types'

export interface BlobRow {
  id: string
  blob: Blob
  mime: string
  size: number
  createdAt: number
}

export interface KVRow {
  key: string
  value: unknown
}

export class VDeskDatabase extends Dexie {
  nodes!: Table<VNode, string>
  blobs!: Table<BlobRow, string>
  papers!: Table<Paper, string>
  questions!: Table<Question, string>
  attempts!: Table<Attempt, string>
  wrongItems!: Table<WrongItem, string>
  notes!: Table<Note, string>
  plans!: Table<PlanItem, string>
  chats!: Table<ChatSession, string>
  messages!: Table<ChatMessage, string>
  opLogs!: Table<OpLog, string>
  settings!: Table<KVRow, string>
  kv!: Table<KVRow, string>
  bankItems!: Table<BankItem, string>
  studyZones!: Table<StudyZone, string>
  studyTasks!: Table<StudyTask, string>
  studyWindows!: Table<StudyTimeWindow, string>
  studyUsage!: Table<StudyDayUsage, string>
  studyEvents!: Table<StudyEvent, string>
  studyExceptions!: Table<StudyRecurrenceException, [string, string]>
  studyGoals!: Table<StudyGoal, string>

  constructor() {
    super('vdesk')
    this.version(1).stores({
      nodes: 'id, scope, parentId, kind, deletedAt, name, [scope+parentId], [scope+kind]',
      blobs: 'id',
      papers: 'id, subject, kind, updatedAt',
      questions: 'id, subject, type, updatedAt, *tags',
      attempts: 'id, paperId, status, submittedAt',
      wrongItems: 'id, questionId, subject, mastery, nextReviewAt, *tags',
      notes: 'id, updatedAt, pinned, *tags',
      plans: 'id, date, done',
      chats: 'id, updatedAt',
      messages: 'id, chatId, ts',
      opLogs: 'id, ts, undoable',
      settings: 'key',
      kv: 'key',
    })
    // v2（0.3.7）：题库表；题目支持大题（children）与题干配图（stemImages）
    this.version(2).stores({
      bankItems: 'id, subject, type, updatedAt, *tags',
    })
    // v3（0.3.8）：时间管理（学习工作台）—— 分区 / 任务 / 额度窗口 / 当日用量 / 记账事件 / 重复任务例外
    this.version(3).stores({
      studyZones: 'id',
      studyTasks: 'id, parentId, zoneId, status, seriesId, linkKind, linkId, plannedDate, order',
      studyWindows: 'id, zoneId',
      studyUsage: 'dayKey',
      studyEvents: 'id, taskId, dayKey, at',
      studyExceptions: '[seriesId+dayKey], seriesId',
    })
    // v4（0.3.9）：目标（可钉选到首页右上角）
    this.version(4).stores({
      studyGoals: 'id, status, category, targetDate',
    })
  }
}

export const db = new VDeskDatabase()
