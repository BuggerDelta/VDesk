import Dexie, { type Table } from 'dexie'
import type {
  VNode, Question, Paper, Attempt, WrongItem, Note, PlanItem,
  ChatSession, ChatMessage, OpLog, BankItem,
} from '@/core/types'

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
  }
}

export const db = new VDeskDatabase()
