import { useEffect, useState } from 'react'
import { Loader2, Search } from 'lucide-react'
import type { ChatAttachment, VNode } from '@/core/types'
import { papersRepo, questionsRepo, wrongRepo } from '@/core/db/repos'
import { nodesRepo } from '@/core/db/repos/nodes'
import { Modal } from '@/components/common/Modal'
import { AttachmentKindIcon } from './AttachmentIcon'

export type AttachmentPickerMode = 'resource' | 'paper' | 'wrong'

interface AttachmentOption {
  key: string
  attachment: ChatAttachment
  /** 次要说明：学科 / 类型 / 掌握度 / 文件大小（资料为所在文件夹路径） */
  meta?: string
}

export interface AttachmentPickerProps {
  open: boolean
  mode: AttachmentPickerMode
  onClose: () => void
  onPick: (attachment: ChatAttachment) => void
}

const TITLES: Record<AttachmentPickerMode, string> = {
  resource: '选择资料',
  paper: '选择试卷',
  wrong: '选择错题',
}

const DESCRIPTIONS: Record<AttachmentPickerMode, string> = {
  resource: '从资料夹中选择文件作为本轮对话的上下文',
  paper: '选择一份试卷，AI 会结合题目与作答情况回答',
  wrong: '选择一道错题，AI 会结合题干和错因回答',
}

const PLACEHOLDERS: Record<AttachmentPickerMode, string> = {
  resource: '搜索资料名称…',
  paper: '搜索试卷标题…',
  wrong: '搜索题干 / 错因 / 学科…',
}

function formatSize(size?: number): string | undefined {
  if (!size || size <= 0) return undefined
  if (size < 1024) return size + ' B'
  if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB'
  return (size / 1024 / 1024).toFixed(1) + ' MB'
}

function nodeToOption(node: VNode, folderPath = ''): AttachmentOption {
  const meta = [folderPath, node.mime, formatSize(node.size)].filter(Boolean).join(' · ')
  return {
    key: node.id,
    attachment: { kind: 'resource', id: node.id, name: node.name },
    meta: meta || undefined,
  }
}

/**
 * 资料只列文件、不列文件夹：把整棵资料树拍平成文件列表（路径作副标题），
 * 点任意一条都是能直接读取的资料文件，避免误选文件夹。
 */
async function loadResourceOptions(keyword: string): Promise<AttachmentOption[]> {
  if (keyword.trim()) {
    const rows = await nodesRepo.search('resource', keyword)
    return rows.filter((node) => node.kind === 'file').map((node) => nodeToOption(node))
  }
  const out: AttachmentOption[] = []
  const MAX_FILES = 300
  const root = await nodesRepo.ensureRoot('resource')
  const walk = async (parentId: string, prefix: string, depth: number): Promise<void> => {
    if (depth > 8 || out.length >= MAX_FILES) return
    const rows = await nodesRepo.list('resource', parentId)
    for (const node of rows) {
      if (out.length >= MAX_FILES) return
      if (node.kind === 'folder') {
        await walk(node.id, prefix ? prefix + ' / ' + node.name : node.name, depth + 1)
      } else {
        out.push(nodeToOption(node, prefix))
      }
    }
  }
  await walk(root.id, '', 0)
  return out
}

async function loadPaperOptions(keyword: string): Promise<AttachmentOption[]> {
  const rows = await papersRepo.list(keyword.trim() ? { keyword: keyword.trim() } : undefined)
  return rows.map((paper) => ({
    key: paper.id,
    attachment: { kind: 'paper', id: paper.id, name: paper.title },
    meta: [paper.subject, paper.kind === 'exam' ? '试卷' : '作业', paper.questionIds.length + ' 题']
      .filter(Boolean)
      .join(' · '),
  }))
}

/** 错题没有题干，需要按 questionId 逐条取题目拿摘要；搜索在本地做 */
async function loadWrongOptions(keyword: string): Promise<AttachmentOption[]> {
  const rows = await wrongRepo.list()
  const pairs = await Promise.all(
    rows.slice(0, 300).map(async (item) => {
      const question = await questionsRepo.get(item.questionId).catch(() => undefined)
      return { item, question }
    }),
  )
  const q = keyword.trim()
  const filtered = q
    ? pairs.filter(({ item, question }) => {
        const haystack = [question?.stem ?? '', item.note ?? '', item.subject, item.tags.join(' ')].join(' ')
        return haystack.includes(q)
      })
    : pairs
  return filtered.map(({ item, question }) => {
    const stem = (question?.stem ?? '').replace(/\s+/g, ' ').trim() || '（题干缺失）'
    const name = stem.length > 80 ? stem.slice(0, 80) + '…' : stem
    return {
      key: item.id,
      attachment: { kind: 'wrong', id: item.id, name, questionId: item.questionId },
      meta: [item.subject, '掌握度 ' + item.mastery + '/2', item.note ? '错因：' + item.note.slice(0, 24) : '']
        .filter(Boolean)
        .join(' · '),
    }
  })
}

/**
 * 添加上下文选择弹窗：资料（整棵资料树拍平的文件列表 + 搜索）/ 试卷 / 错题。
 * 点击任意条目即选中并关闭。
 */
export function AttachmentPicker({ open, mode, onClose, onPick }: AttachmentPickerProps) {
  const [keyword, setKeyword] = useState('')
  const [options, setOptions] = useState<AttachmentOption[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // 打开或切换分类时重置搜索与浏览位置
  useEffect(() => {
    if (!open) return
    setKeyword('')
    setOptions([])
    setError(null)
  }, [open, mode])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      setLoading(true)
      setError(null)
      const task = mode === 'resource'
        ? loadResourceOptions(keyword)
        : mode === 'paper'
          ? loadPaperOptions(keyword)
          : loadWrongOptions(keyword)
      void task
        .then((rows) => {
          if (!cancelled) setOptions(rows)
        })
        .catch((err: unknown) => {
          if (cancelled) return
          setOptions([])
          setError('加载失败：' + (err instanceof Error ? err.message : String(err)))
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }, keyword.trim() ? 220 : 0)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, mode, keyword])

  const searching = keyword.trim().length > 0

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={TITLES[mode]}
      description={DESCRIPTIONS[mode]}
      width={560}
      footer={
        <button
          type="button"
          onClick={onClose}
          className="rounded-ctrl border border-line bg-paper px-3 py-1.5 text-xs text-ink transition hover:border-accent/40 focus-ring"
        >
          取消
        </button>
      }
    >
      <div className="px-5 pb-4 pt-3">
        <label className="relative block">
          <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted/70" />
          <input
            data-ai-attachment-search
            aria-label="搜索上下文"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder={PLACEHOLDERS[mode]}
            className="w-full rounded-ctrl border border-line bg-paper py-1.5 pl-8 pr-3 text-xs text-ink outline-none transition focus:border-accent/50"
          />
        </label>

        <div className="mt-2 max-h-[46vh] min-h-[160px] overflow-y-auto rounded-ctrl border border-line/70 bg-paper/40 p-1">
          {loading ? (
            <p className="flex items-center justify-center gap-1.5 py-10 text-xs text-muted">
              <Loader2 size={13} className="animate-spin" /> 正在加载…
            </p>
          ) : error ? (
            <p className="px-2 py-8 text-center text-xs text-danger">{error}</p>
          ) : options.length === 0 ? (
            <p data-ai-attachment-empty className="px-2 py-8 text-center text-xs text-muted">
              {searching ? '没有匹配的内容' : '这里还没有可选内容'}
            </p>
          ) : (
            options.map((option) => (
              <button
                key={option.key}
                type="button"
                data-ai-attachment-option
                data-ai-attachment-kind={mode}
                onClick={() => onPick(option.attachment)}
                className="flex w-full items-center gap-2 rounded-ctrl border border-transparent px-2 py-1.5 text-left transition hover:border-line hover:bg-paper focus-ring"
              >
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-surface text-muted">
                  <AttachmentKindIcon kind={option.attachment.kind} size={13} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs text-ink">{option.attachment.name}</span>
                  {option.meta && <span className="mt-0.5 block truncate text-[10px] text-muted/70">{option.meta}</span>}
                </span>
                <span className="shrink-0 text-[10px] text-muted/50">添加</span>
              </button>
            ))
          )}
        </div>
      </div>
    </Modal>
  )
}
