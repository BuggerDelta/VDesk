import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { ArrowLeft, ClipboardList, FileQuestion, Layers, Library, Loader2, Plus } from 'lucide-react'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { EmptyState } from '@/components/common/EmptyState'
import { PaperHeader } from '@/components/paper/PaperHeader'
import { PaperMetaDialog, type PaperMetaDraft } from '@/components/paper/PaperMetaDialog'
import { QuestionEditor } from '@/components/paper/QuestionEditor'
import { QuestionList } from '@/components/paper/QuestionList'
import {
  paperService,
  type PaperItem,
  type PaperStats,
  type QuestionDraft,
  type QuestionScoring,
} from '@/core/papers'
import { questionsRepo, settingsRepo } from '@/core/db/repos'
import { vfs } from '@/core/fs'
import { attemptService } from '@/core/attempts'
import { paperJsonService } from '@/core/export/paperJson'
import { addPaperToBank } from '@/core/bank'
import { toast } from '@/core/store/toast'
import type { Question, QuestionType } from '@/core/types'
import {
  isGroupType,
  isMaterialType,
  isObjectiveType,
  questionTypeLabel,
  stemPreview,
} from '@/core/utils/questions'

interface EditorState {
  initial: Question | null
  item: PaperItem | null
  /** 新增小题时所属大题 id（addQuestion 的 parentGroupId） */
  parentGroupId?: string | null
  /** 新增时的默认题型（新增大题时传 group） */
  defaultType?: QuestionType
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** 列表项的可读标识：题目用「第 N 题」，非题目内容用「第 M 段材料」 */
function itemLabel(item: PaperItem | null, list: PaperItem[]): string {
  if (!item) return ''
  if (isGroupType(item.question.type)) return `第 ${item.groupNumber ?? ''} 大题`
  if (isMaterialType(item.question.type)) {
    const materials = list.filter((entry) => isMaterialType(entry.question.type))
    const ordinal = materials.findIndex((entry) => entry.question.id === item.question.id) + 1
    return `第 ${ordinal} 段材料`
  }
  return `第 ${item.index} 题`
}

/** 试卷编辑页（/paper/:id）：试卷头 + 题目/非题目内容列表 + 题目编辑器接线 */
export function PaperEditorPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()

  /* ---------------------------------- 数据 ---------------------------------- */

  const paperQuery = useLiveQuery(async () => {
    if (!id) return { id: null, paper: null, notFound: true }
    const paper = await paperService.getPaper(id)
    return { id, paper: paper ?? null, notFound: !paper }
  }, [id])
  const current = paperQuery && paperQuery.id === id ? paperQuery : undefined
  const paper = current?.paper ?? null
  const loading = current === undefined
  const notFound = current?.notFound === true

  const itemsQuery = useLiveQuery(async () => {
    if (!id) return [] as PaperItem[]
    try {
      return await paperService.getPaperItems(id)
    } catch {
      return [] as PaperItem[]
    }
  }, [id])
  const items = useMemo<PaperItem[]>(() => itemsQuery ?? [], [itemsQuery])

  const statsQuery = useLiveQuery(async () => {
    if (!id) return null
    try {
      return await paperService.paperStats(id)
    } catch {
      return null
    }
  }, [id])

  // 统计兜底（与 paperStats 一致）：只统计有题号的题目；大题题干项 / 非题目内容不计入
  const fallbackStats = useMemo<PaperStats>(() => {
    const numbered = items.filter((item) => item.index !== null)
    const totalScore = numbered.reduce((sum, item) => sum + item.score, 0)
    const objectiveCount = numbered.filter((item) => isObjectiveType(item.question.type)).length
    return {
      questionCount: numbered.length,
      materialCount: items.filter((item) => isMaterialType(item.question.type)).length,
      totalScore: Math.round(totalScore * 10) / 10,
      objectiveCount,
      subjectiveCount: numbered.length - objectiveCount,
    }
  }, [items])
  const stats = statsQuery ?? fallbackStats

  const subjectsQuery = useLiveQuery(async () => (await settingsRepo.get()).subjects, [])
  const subjects = subjectsQuery ?? []

  // 是否已有未交卷的作答（决定「开始作答 / 继续作答」文案）
  const inProgressQuery = useLiveQuery(async () => {
    if (!id) return undefined
    try {
      return await attemptService.getInProgressAttempt(id)
    } catch {
      return undefined
    }
  }, [id])
  const hasInProgress = !!inProgressQuery

  /* ---------------------------------- 状态 ---------------------------------- */

  const [editor, setEditor] = useState<EditorState | null>(null)
  const [saving, setSaving] = useState(false)
  const [metaOpen, setMetaOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<PaperItem | null>(null)
  const [deletePaperOpen, setDeletePaperOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [banking, setBanking] = useState(false)

  // 最近打开：每份试卷只记录一次
  const openedRef = useRef<string | null>(null)
  useEffect(() => {
    if (!paper) return
    if (openedRef.current === paper.id) return
    openedRef.current = paper.id
    void paperService.markOpened(paper).catch(() => {
      /* 最近打开失败不影响编辑 */
    })
  }, [paper])

  /* -------------------------------- 题目操作 -------------------------------- */

  const editorItem = editor?.item ?? null
  const editorInitialScoring = useMemo<QuestionScoring>(
    () =>
      editorItem
        ? { score: editorItem.score, partialScore: editorItem.partialScore }
        : { score: 5 },
    [editorItem],
  )

  const handleSaveQuestion = useCallback(
    async (draft: QuestionDraft, scoring: QuestionScoring) => {
      if (!id) return
      setSaving(true)
      const material = isMaterialType(draft.type)
      const groupDraft = isGroupType(draft.type)
      const parentGroupId = editor?.parentGroupId ?? null
      try {
        if (editor?.item) {
          const questionId = editor.item.question.id
          await paperService.updateQuestion(id, questionId, draft, scoring)
          // core 在归一化「非题目内容」时会清空 stemImages（该约束不在本任务修改范围），
          // 这里把编辑器里的配图补写回题目行，保证材料配图可持久化、可显示。
          if (material) await questionsRepo.update(questionId, { stemImages: draft.stemImages ?? [] })
          toast.success('已更新题目')
        } else {
          const created = await paperService.addQuestion(id, draft, scoring, parentGroupId ?? undefined)
          if (material) await questionsRepo.update(created.id, { stemImages: draft.stemImages ?? [] })
          toast.success(
            groupDraft
              ? '已添加大题'
              : parentGroupId
                ? '已添加小题'
                : material
                  ? '已添加非题目内容'
                  : '已添加题目',
          )
        }
        setEditor(null)
      } catch (err) {
        toast.error('保存失败：' + errorMessage(err))
        throw err
      } finally {
        setSaving(false)
      }
    },
    [editor, id],
  )

  const handleDeleteQuestion = useCallback(async () => {
    if (!id || !deleteTarget || deleting) return
    setDeleting(true)
    try {
      await paperService.removeQuestion(id, deleteTarget.question.id)
      toast.success(isMaterialType(deleteTarget.question.type) ? '已删除非题目内容' : '已移除题目')
      setDeleteTarget(null)
    } catch (err) {
      toast.error('移除失败：' + errorMessage(err))
    } finally {
      setDeleting(false)
    }
  }, [deleting, deleteTarget, id])

  const handleMove = useCallback(
    async (item: PaperItem, direction: -1 | 1) => {
      if (!id) return
      try {
        await paperService.moveQuestion(id, item.question.id, direction)
      } catch (err) {
        toast.error('移动失败：' + errorMessage(err))
      }
    },
    [id],
  )

  const handleReorder = useCallback(
    async (orderedIds: string[]) => {
      if (!id) return
      try {
        await paperService.reorderQuestions(id, orderedIds)
        toast.success('题目顺序已更新')
      } catch (err) {
        toast.error('调整顺序失败：' + errorMessage(err))
      }
    },
    [id],
  )

  /** 大题内小题上移 / 下移（只影响组内顺序，不影响全卷题号） */
  const handleMoveChild = useCallback(
    async (item: PaperItem, direction: -1 | 1) => {
      if (!id || !item.parentGroupId) return
      try {
        await paperService.moveGroupChild(id, item.parentGroupId, item.question.id, direction)
      } catch (err) {
        toast.error('移动小题失败：' + errorMessage(err))
      }
    },
    [id],
  )

  /** 整卷入库：所有题目（含大题子项）写入题库，已入库的自动跳过 */
  const handleWholePaperToBank = useCallback(async () => {
    if (!id || banking) return
    setBanking(true)
    try {
      const { added, duplicates } = await addPaperToBank(id, { source: '试卷入库' })
      if (added === 0) {
        if (duplicates > 0) toast.info(`题目均已在题库中（${duplicates} 道重复）`)
        else toast.info('试卷中暂无可入库的题目')
      } else {
        toast.success(duplicates > 0 ? `已入库 ${added} 道（${duplicates} 道已存在）` : `已整卷入库 ${added} 道题目`)
      }
    } catch (err) {
      toast.error('整卷入库失败：' + errorMessage(err))
    } finally {
      setBanking(false)
    }
  }, [banking, id])

  /* -------------------------------- 试卷操作 -------------------------------- */

  const handleSaveTitle = useCallback(
    async (title: string) => {
      if (!id) return
      try {
        await paperService.updatePaper(id, { title })
        toast.success('标题已更新')
      } catch (err) {
        toast.error('修改标题失败：' + errorMessage(err))
        throw err
      }
    },
    [id],
  )

  const handleSaveMeta = useCallback(
    async (draft: PaperMetaDraft) => {
      if (!id) return
      await paperService.updatePaper(id, draft)
      setMetaOpen(false)
      toast.success('试卷属性已更新')
    },
    [id],
  )

  const handleDeletePaper = useCallback(async () => {
    if (!id || !paper || deleting) return
    setDeleting(true)
    try {
      const { affectedIds } = await paperService.deletePaper(id)
      setDeletePaperOpen(false)
      toast.success(
        '已删除试卷',
        affectedIds.length > 0
          ? {
              action: {
                label: '撤销',
                onClick: async () => {
                  try {
                    await vfs.restore(affectedIds)
                    toast.success('已撤销删除')
                  } catch (err) {
                    toast.error('撤销失败：' + errorMessage(err))
                  }
                },
              },
            }
          : undefined,
      )
      navigate('/paper')
    } catch (err) {
      toast.error('删除试卷失败：' + errorMessage(err))
    } finally {
      setDeleting(false)
    }
  }, [deleting, id, navigate, paper])

  /* ------------------------------ 弹层 / 导航回调 ------------------------------ */
  // 稳定引用：Modal 的 onClose 若每次 render 新建会在输入时抢焦点

  const closeEditor = useCallback(() => setEditor(null), [])
  const openAddEditor = useCallback(() => setEditor({ initial: null, item: null }), [])
  const openAddGroup = useCallback(() => setEditor({ initial: null, item: null, defaultType: 'group' }), [])
  const openAddChild = useCallback(
    (item: PaperItem) => setEditor({ initial: null, item: null, parentGroupId: item.question.id }),
    [],
  )
  const openEditEditor = useCallback(
    (item: PaperItem) => setEditor({ initial: item.question, item }),
    [],
  )
  const openMetaDialog = useCallback(() => setMetaOpen(true), [])
  const closeMetaDialog = useCallback(() => setMetaOpen(false), [])
  const openDeletePaper = useCallback(() => setDeletePaperOpen(true), [])
  const closeDeletePaper = useCallback(() => setDeletePaperOpen(false), [])
  const openDeleteQuestion = useCallback((item: PaperItem) => setDeleteTarget(item), [])
  const closeDeleteQuestion = useCallback(() => setDeleteTarget(null), [])
  const handleBack = useCallback(() => navigate('/paper'), [navigate])

  const handleStartAnswer = useCallback(() => {
    if (!id) return
    navigate(`/paper/${id}/answer`)
  }, [id, navigate])

  const handleExportJson = useCallback(async () => {
    if (!id) return
    try {
      await paperJsonService.downloadPaperJson(id)
      toast.success('已导出 JSON')
    } catch (err) {
      toast.error('导出失败：' + errorMessage(err))
    }
  }, [id])

  const handlePrintPaper = useCallback(() => {
    if (!id) return
    navigate(`/paper/${id}/print`)
  }, [id, navigate])

  /* ----------------------------------- 渲染 --------------------------------- */

  if (loading) {
    return (
      <div
        data-paper-editor
        role="status"
        className="flex h-full items-center justify-center gap-2 text-sm text-muted"
      >
        <Loader2 size={16} className="animate-spin" />
        加载中…
      </div>
    )
  }

  if (notFound || !paper) {
    return (
      <div data-paper-editor className="flex h-full items-center justify-center bg-paper px-6">
        <EmptyState
          icon={FileQuestion}
          title="试卷不存在或已被删除"
          description="它可能已经被删除，或链接已失效。"
          action={{
            label: '返回试卷袋',
            icon: ArrowLeft,
            primary: true,
            onClick: handleBack,
          }}
        />
      </div>
    )
  }

  const deleteLabel = itemLabel(deleteTarget, items)
  const deletePreview = deleteTarget
    ? stemPreview(deleteTarget.question.stem, 40) || questionTypeLabel(deleteTarget.question.type)
    : ''

  return (
    <div data-paper-editor className="flex h-full min-h-0 flex-col bg-paper">
      <PaperHeader
        paper={paper}
        stats={stats}
        onSaveTitle={handleSaveTitle}
        onBack={handleBack}
        onEditMeta={openMetaDialog}
        onDeletePaper={openDeletePaper}
        onStartAnswer={handleStartAnswer}
        onExportJson={handleExportJson}
        onPrintPaper={handlePrintPaper}
        hasInProgress={hasInProgress}
      />

      <main className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto w-full max-w-[960px] px-4 py-5 sm:px-6">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-sm font-medium text-ink">题目列表</h2>
              <p className="mt-0.5 text-[11px] text-muted">
                拖拽左侧把手可排序；「大题」自身不计分、不占题号，展开后的小题全卷连续编号；「非题目内容」不占题号、不计分
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleWholePaperToBank()}
                disabled={banking || items.length === 0}
                aria-label="整卷入库"
                title="把整份试卷（含大题子项）加入题库"
                data-whole-paper-to-bank
                className="flex h-8 items-center gap-1.5 rounded-ctrl border border-line bg-surface px-3 text-[13px] text-ink transition-colors hover:border-accent hover:text-accent focus-ring disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Library size={15} />
                <span>{banking ? '入库中…' : '整卷入库'}</span>
              </button>
              <button
                type="button"
                onClick={openAddGroup}
                aria-label="新增大题"
                title="新增大题（可继续添加小题）"
                data-add-group
                className="flex h-8 items-center gap-1.5 rounded-ctrl border border-line bg-surface px-3 text-[13px] text-ink transition-colors hover:border-accent hover:text-accent focus-ring"
              >
                <Layers size={15} />
                <span>新增大题</span>
              </button>
              <button
                type="button"
                onClick={openAddEditor}
                aria-label="添加题目"
                title="添加题目"
                className="flex h-8 items-center gap-1.5 rounded-ctrl bg-accent px-3 text-[13px] text-white transition hover:brightness-105 focus-ring"
              >
                <Plus size={15} />
                <span>添加题目</span>
              </button>
            </div>
          </div>

          {items.length === 0 ? (
            <EmptyState
              icon={ClipboardList}
              title="还没有题目"
              description="添加第一道题，开始组一份试卷；也可以先建一个大题，再往大题里添加小题。"
              action={{
                label: '添加第一题',
                icon: Plus,
                primary: true,
                onClick: openAddEditor,
              }}
              secondaryAction={{
                label: '新增大题',
                icon: Layers,
                onClick: openAddGroup,
              }}
            />
          ) : (
            <QuestionList
              items={items}
              onEdit={openEditEditor}
              onDelete={openDeleteQuestion}
              onMove={(item, direction) => void handleMove(item, direction)}
              onReorder={handleReorder}
              onAddChild={openAddChild}
              onMoveChild={(item, direction) => void handleMoveChild(item, direction)}
            />
          )}
        </div>
      </main>

      <QuestionEditor
        open={editor !== null}
        initial={editor?.initial ?? null}
        defaultSubject={paper.subject}
        defaultType={editor?.defaultType}
        initialScoring={editorInitialScoring}
        titleOverride={editor?.parentGroupId ? '添加小题' : undefined}
        saving={saving}
        onCancel={closeEditor}
        onSave={handleSaveQuestion}
      />

      <PaperMetaDialog
        open={metaOpen}
        paper={paper}
        subjects={subjects}
        onClose={closeMetaDialog}
        onSave={handleSaveMeta}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title={
          deleteTarget
            ? isGroupType(deleteTarget.question.type)
              ? '删除这个大题？'
              : isMaterialType(deleteTarget.question.type)
                ? '删除这段材料？'
                : '从试卷移除这道题？'
            : '从试卷移除这道题？'
        }
        message={deleteTarget ? `${deleteLabel}：${deletePreview}` : undefined}
        danger
        confirmLabel="确认移除"
        onConfirm={() => void handleDeleteQuestion()}
        onCancel={closeDeleteQuestion}
      >
        <p className="text-xs leading-relaxed text-muted">
          {deleteTarget && isGroupType(deleteTarget.question.type)
            ? '大题内的小题与非题目内容会一并从试卷移除。'
            : '未被其它试卷引用时，内容会一并从题库中删除。'}
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={deletePaperOpen}
        title="删除这份试卷？"
        message={`「${paper.title}」会移入试卷袋回收站，可以撤销。`}
        danger
        confirmLabel="确认删除"
        onConfirm={() => void handleDeletePaper()}
        onCancel={closeDeletePaper}
      />
    </div>
  )
}
