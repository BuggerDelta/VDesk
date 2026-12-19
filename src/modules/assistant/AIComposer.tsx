import { useEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import {
  BookOpen,
  Check,
  ChevronDown,
  CornerDownLeft,
  FileText,
  Plus,
  ArrowUp,
  ShieldCheck,
  Square,
  TriangleAlert,
  Upload,
  X,
  type LucideIcon,
} from 'lucide-react'
import type { ChatAttachment, PermissionMode, ReasoningEffort } from '@/core/types'
import { modelLabel } from '@/core/ai/models'
import { PERMISSION_MODES, permissionModeMeta } from '@/core/ai/permission'
import { nodesRepo } from '@/core/db/repos/nodes'
import { toast } from '@/core/store/toast'
import { useAssistantStore } from './store'
import { AttachmentKindIcon } from './AttachmentIcon'
import { AttachmentPicker, type AttachmentPickerMode } from './AttachmentPicker'

/** 一次最多附加的上下文数量（资料 / 试卷 / 错题 / 本机文件） */
const MAX_ATTACHMENTS = 8

/** 快捷指令：点「+」插入输入框，快速发起常见任务 */
const QUICK_PROMPTS = [
  '帮我整理资料夹',
  '出一份数学复习卷',
  '安排今天的学习计划',
  '把这周的错题整理成笔记',
]

/** 「思考强度」四档：关闭档请求体不带 reasoning_effort，低 / 高 / 最高随请求下发 */
const THINKING_OPTIONS: Array<{ value: ReasoningEffort; label: string }> = [
  { value: 'off', label: '关闭' },
  { value: 'low', label: '低' },
  { value: 'high', label: '高' },
  { value: 'max', label: '最高' },
]

/** 「添加上下文」的数据来源：资料 / 试卷 / 错题走选择弹窗，本机文件直接唤起文件选择 */
const CONTEXT_ACTIONS: Array<{ mode: AttachmentPickerMode; label: string; icon: LucideIcon }> = [
  { mode: 'resource', label: '资料', icon: BookOpen },
  { mode: 'paper', label: '试卷', icon: FileText },
  { mode: 'wrong', label: '错题', icon: TriangleAlert },
]

/**
 * 输入条（对齐 DeepSeek Harness 的简洁样式）：一个大圆角输入区，上方多行输入；
 * 下排左侧「+ 快捷指令 / 添加上下文」与「权限模式」，右侧圆形发送 / 停止按钮；
 * 最底部一行灰色文字显示「模型名 · 思考强度」+ ChevronDown，点开是模型列表与四档强度面板。
 */
export function AIComposer() {
  const [value, setValue] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const [panelOpen, setPanelOpen] = useState(false)
  const [permissionOpen, setPermissionOpen] = useState(false)
  const [attachments, setAttachments] = useState<ChatAttachment[]>([])
  const [pickerMode, setPickerMode] = useState<AttachmentPickerMode | null>(null)
  const [uploading, setUploading] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const permissionRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const running = useAssistantStore((state) => state.running)
  const permissionMode = useAssistantStore((state) => state.permissionMode)
  const setPermissionMode = useAssistantStore((state) => state.setPermissionMode)
  const reasoningEffort = useAssistantStore((state) => state.reasoningEffort)
  const setThinkingEffort = useAssistantStore((state) => state.setThinkingEffort)
  const models = useAssistantStore((state) => state.models)
  const activeModelId = useAssistantStore((state) => state.activeModelId)
  const setActiveModel = useAssistantStore((state) => state.setActiveModel)
  const send = useAssistantStore((state) => state.send)
  const stop = useAssistantStore((state) => state.stop)

  useEffect(() => {
    const element = textareaRef.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = Math.min(element.scrollHeight, 160) + 'px'
  }, [value])

  // 快捷指令 / 添加上下文菜单：点击外部或 Esc 关闭
  useEffect(() => {
    if (!menuOpen) return
    function handlePointerDown(event: PointerEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false)
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [menuOpen])

  // 模型 / 思考强度面板与权限面板：点击外部或 Esc 关闭
  useEffect(() => {
    if (!panelOpen && !permissionOpen) return
    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Node
      if (panelRef.current && panelRef.current.contains(target)) return
      if (permissionRef.current && permissionRef.current.contains(target)) return
      setPanelOpen(false)
      setPermissionOpen(false)
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setPanelOpen(false)
        setPermissionOpen(false)
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [panelOpen, permissionOpen])

  /** 加入附件：同类同 id 去重，最多 MAX_ATTACHMENTS 个；支持一次加入多个（本机文件多选） */
  function addAttachments(candidates: ChatAttachment[]) {
    if (candidates.length === 0) return
    if (attachments.length >= MAX_ATTACHMENTS) {
      toast.info('最多附加 ' + MAX_ATTACHMENTS + ' 个上下文')
      return
    }
    if (attachments.length + candidates.length > MAX_ATTACHMENTS) {
      toast.info('最多附加 ' + MAX_ATTACHMENTS + ' 个上下文，多余项已忽略')
    }
    setAttachments((current) => {
      const next = [...current]
      for (const candidate of candidates) {
        if (next.length >= MAX_ATTACHMENTS) break
        if (next.some((item) => item.kind === candidate.kind && item.id === candidate.id)) continue
        next.push(candidate)
      }
      return next.length === current.length ? current : next
    })
  }

  function addAttachment(attachment: ChatAttachment) {
    addAttachments([attachment])
  }

  function removeAttachment(target: ChatAttachment) {
    setAttachments((current) =>
      current.filter((item) => !(item.kind === target.kind && item.id === target.id)),
    )
  }

  function submit() {
    const text = value.trim()
    if (!text || running || uploading) return
    const pending = attachments
    setValue('')
    setAttachments([])
    setMenuOpen(false)
    setPanelOpen(false)
    setPermissionOpen(false)
    void send(text, pending.length > 0 ? pending : undefined)
  }

  function pickPrompt(prompt: string) {
    setMenuOpen(false)
    setValue((current) => (current.trim() ? current.replace(/\s+$/, '') + '\n' + prompt : prompt))
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  /** 本机文件：落库到资料夹（blob + 文件节点），并作为「资料」附件加入本轮对话 */
  async function pickLocalFiles(fileList: FileList | null) {
    const files = fileList ? Array.from(fileList) : []
    if (fileInputRef.current) fileInputRef.current.value = ''
    if (files.length === 0) return
    setUploading(true)
    const picked: ChatAttachment[] = []
    try {
      const root = await nodesRepo.ensureRoot('resource')
      for (const file of files) {
        try {
          const mime = file.type || 'application/octet-stream'
          const blobId = await nodesRepo.saveBlob(file, mime)
          const node = await nodesRepo.createFile({
            scope: 'resource',
            parentId: root.id,
            name: file.name,
            mime,
            size: file.size,
            blobId,
          })
          picked.push({
            kind: 'resource',
            id: node.id,
            name: node.name,
            local: true,
            mime,
            size: node.size ?? file.size,
          })
        } catch (error) {
          toast.error('添加本机文件失败：' + (error instanceof Error ? error.message : String(error)))
        }
      }
    } catch (error) {
      toast.error('添加本机文件失败：' + (error instanceof Error ? error.message : String(error)))
    } finally {
      setUploading(false)
    }
    addAttachments(picked)
    if (picked.length > 0) toast.success('已添加 ' + picked.length + ' 个文件到资料夹并附加')
  }

  const modelValue = activeModelId || models[0]?.id || ''
  const currentModelLabel = models.find((model) => model.id === modelValue)
    ? modelLabel(models.find((model) => model.id === modelValue)!)
    : models.length === 0
      ? '加载中…'
      : '选择模型'
  const thinkingLabel = THINKING_OPTIONS.find((option) => option.value === reasoningEffort)?.label ?? '高'
  const permissionMeta = permissionModeMeta(permissionMode)

  return (
    <div data-ai-composer className="shrink-0 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1">
      <div className="mx-auto w-full max-w-[860px]">
        <div className="rounded-2xl border border-line bg-paper px-3 pb-2 pt-2.5 shadow-sm transition focus-within:border-accent/50 focus-within:shadow">
          {attachments.length > 0 && (
            <div data-ai-attachments className="mb-1.5 flex flex-wrap items-center gap-1.5 px-0.5">
              {attachments.map((attachment) => (
                <span
                  key={attachment.kind + ':' + attachment.id}
                  data-ai-attachment-chip
                  data-ai-attachment-kind={attachment.kind}
                  data-ai-attachment-id={attachment.id}
                  title={attachment.name}
                  className="inline-flex max-w-[220px] items-center gap-1 rounded-full border border-line bg-surface py-0.5 pl-2 pr-1 text-[11px] leading-5 text-ink"
                >
                  <AttachmentKindIcon kind={attachment.kind} size={11} className="shrink-0 text-accent" />
                  <span className="truncate">{attachment.name}</span>
                  <button
                    type="button"
                    aria-label="移除附件"
                    title="移除附件"
                    onClick={() => removeAttachment(attachment)}
                    className="shrink-0 rounded-full p-0.5 text-muted transition hover:bg-paper hover:text-danger focus-ring"
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
              <span className="text-[10px] text-muted/60">{attachments.length}/{MAX_ATTACHMENTS}</span>
            </div>
          )}

          <textarea
            ref={textareaRef}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                if (event.nativeEvent.isComposing) return
                event.preventDefault()
                submit()
              }
            }}
            rows={1}
            aria-label="AI 消息输入"
            placeholder="说一句要办的事，例如：把这周的数学错题整理成笔记"
            className="max-h-40 min-h-[44px] w-full resize-none bg-transparent px-1 text-sm leading-relaxed outline-none placeholder:text-muted/60"
          />

          <div className="mt-2 flex items-center gap-1.5">
            <div ref={menuRef} className="relative">
              <button
                type="button"
                data-ai-composer-plus
                aria-label="快捷指令与添加上下文"
                title="快捷指令与添加上下文"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((open) => !open)}
                className={clsx(
                  'flex h-8 w-8 items-center justify-center rounded-full border transition focus-ring',
                  menuOpen
                    ? 'border-accent/50 bg-accentsoft text-accent'
                    : 'border-line bg-surface text-muted hover:border-accent/40 hover:text-accent',
                )}
              >
                <Plus size={16} />
              </button>
              {menuOpen && (
                <div
                  data-ai-quick-menu
                  role="menu"
                  aria-label="快捷指令与添加上下文"
                  className="absolute bottom-full left-0 z-20 mb-2 w-64 overflow-hidden rounded-card border border-line bg-paper p-1 shadow-lg animate-fade-up"
                >
                  <p className="px-2.5 pb-0.5 pt-1 text-[10px] font-medium text-muted/60">快捷指令</p>
                  {QUICK_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      role="menuitem"
                      data-ai-quick-action
                      onClick={() => pickPrompt(prompt)}
                      className="block w-full rounded px-2.5 py-1.5 text-left text-xs text-ink transition hover:bg-accentsoft hover:text-accent focus-ring"
                    >
                      {prompt}
                    </button>
                  ))}
                  <div className="my-1 border-t border-line/70" />
                  <p className="px-2.5 pb-0.5 pt-1 text-[10px] font-medium text-muted/60">添加上下文</p>
                  {CONTEXT_ACTIONS.map((action) => {
                    const Icon = action.icon
                    return (
                      <button
                        key={action.mode}
                        type="button"
                        role="menuitem"
                        data-ai-attach-action={action.mode}
                        data-ai-attachment-kind={action.mode}
                        onClick={() => {
                          setMenuOpen(false)
                          setPickerMode(action.mode)
                        }}
                        className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-ink transition hover:bg-accentsoft hover:text-accent focus-ring"
                      >
                        <Icon size={12} className="shrink-0 text-muted/80" />
                        {action.label}
                      </button>
                    )
                  })}
                  <button
                    type="button"
                    role="menuitem"
                    data-ai-attach-action="local"
                    onClick={() => {
                      setMenuOpen(false)
                      fileInputRef.current?.click()
                    }}
                    className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-ink transition hover:bg-accentsoft hover:text-accent focus-ring"
                  >
                    <Upload size={12} className="shrink-0 text-muted/80" />
                    本机文件
                  </button>
                </div>
              )}
            </div>

            <div className="flex-1" />

            <div ref={permissionRef} className="relative">
              <button
                type="button"
                data-ai-confirm-toggle
                data-ai-confirm-on={permissionMode === 'restricted' ? 'true' : 'false'}
                data-ai-permission-mode={permissionMode}
                aria-label="权限模式"
                aria-expanded={permissionOpen}
                title={permissionMeta.description}
                onClick={() => {
                  setPanelOpen(false)
                  setPermissionOpen((open) => !open)
                }}
                className={clsx(
                  'flex h-8 items-center gap-1 rounded-full px-1.5 text-[11px] transition focus-ring',
                  permissionOpen ? 'bg-accentsoft text-accent' : 'text-muted hover:bg-surface',
                )}
              >
                <ShieldCheck size={12} className="shrink-0" />
                <span className="shrink-0">{permissionMeta.label}</span>
                <ChevronDown size={10} className={clsx('shrink-0 transition', permissionOpen && 'rotate-180')} />
              </button>
              {permissionOpen && (
                <div
                  data-ai-permission-panel
                  role="dialog"
                  aria-label="权限模式"
                  className="absolute bottom-full right-0 z-30 mb-2 w-64 overflow-hidden rounded-card border border-line bg-paper p-1 shadow-lg animate-fade-up"
                >
                  <p className="px-2.5 pb-0.5 pt-1 text-[10px] font-medium text-muted/60">权限模式</p>
                  {PERMISSION_MODES.map((meta) => {
                    const active = meta.value === permissionMode
                    return (
                      <button
                        key={meta.value}
                        type="button"
                        role="menuitemradio"
                        aria-checked={active}
                        data-ai-permission-option
                        data-ai-permission-mode={meta.value}
                        data-ai-permission-active={active ? 'true' : 'false'}
                        onClick={() => {
                          void setPermissionMode(meta.value as PermissionMode)
                          setPermissionOpen(false)
                        }}
                        className={clsx(
                          'flex w-full items-start gap-1.5 rounded px-2.5 py-1.5 text-left transition focus-ring',
                          active ? 'bg-accentsoft text-accent' : 'text-ink hover:bg-surface',
                        )}
                      >
                        <span className="mt-0.5 flex h-3 w-3 shrink-0 items-center justify-center">
                          {active ? <Check size={11} /> : <span className="h-1 w-1 rounded-full bg-current opacity-40" />}
                        </span>
                        <span className="min-w-0">
                          <span className="block text-[11px] font-medium">{meta.label}</span>
                          <span className="mt-0.5 block text-[10px] leading-relaxed text-muted">{meta.description}</span>
                        </span>
                      </button>
                    )
                  })}
                  <p className="border-t border-line/70 px-2.5 py-1 text-[10px] text-muted/70">
                    更多设置见「设置 → 权限与工具包」
                  </p>
                </div>
              )}
            </div>

            {running ? (
              <button
                type="button"
                onClick={stop}
                aria-label="停止生成"
                title="停止生成"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-paper text-danger transition hover:bg-danger/10 focus-ring"
              >
                <Square size={13} fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                onClick={submit}
                disabled={!value.trim() || uploading}
                aria-label="发送消息"
                title="发送消息"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-white transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-40 focus-ring"
              >
                <ArrowUp size={16} strokeWidth={2.4} />
              </button>
            )}
          </div>

          {/* 当前模型 + 思考强度：灰色一行文字，点开面板切换（均持久化到设置表，下轮请求生效） */}
          <div className="mt-1.5 flex items-center justify-between gap-3 border-t border-line/60 pt-1.5">
            <div ref={panelRef} className="relative min-w-0">
              <button
                type="button"
                data-ai-model-select
                data-ai-thinking-select
                data-ai-thinking-value={reasoningEffort}
                data-ai-model-id={modelValue}
                aria-label="选择模型与思考强度"
                aria-expanded={panelOpen}
                title="切换模型与思考强度"
                onClick={() => {
                  setPermissionOpen(false)
                  setPanelOpen((open) => !open)
                }}
                className={clsx(
                  'flex h-7 max-w-[280px] items-center gap-1.5 rounded-full px-2 text-[11px] text-muted transition focus-ring',
                  panelOpen ? 'bg-surface text-ink' : 'hover:bg-surface hover:text-ink',
                )}
              >
                <span className="truncate">{currentModelLabel}</span>
                <span className="shrink-0 text-muted/50">·</span>
                <span className={clsx('shrink-0', reasoningEffort !== 'off' && 'text-accent')}>{thinkingLabel}</span>
                <ChevronDown size={11} className={clsx('shrink-0 transition', panelOpen && 'rotate-180')} />
              </button>

              {panelOpen && (
                <div
                  data-ai-model-panel
                  role="dialog"
                  aria-label="模型与思考强度"
                  className="absolute bottom-full left-0 z-30 mb-2 w-72 overflow-hidden rounded-card border border-line bg-paper p-1 shadow-lg animate-fade-up"
                >
                  <p className="px-2.5 pb-0.5 pt-1 text-[10px] font-medium text-muted/60">模型</p>
                  {models.length === 0 ? (
                    <p className="px-2.5 py-1.5 text-[11px] text-muted">加载中…</p>
                  ) : (
                    models.map((model) => {
                      const active = model.id === modelValue
                      return (
                        <button
                          key={model.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          data-ai-model-option
                          data-ai-model-id={model.id}
                          data-ai-model-active={active ? 'true' : 'false'}
                          title={modelLabel(model)}
                          onClick={() => {
                            void setActiveModel(model.id)
                            setPanelOpen(false)
                          }}
                          className={clsx(
                            'flex w-full items-center gap-1.5 rounded px-2.5 py-1.5 text-left text-xs transition focus-ring',
                            active ? 'bg-accentsoft text-accent' : 'text-ink hover:bg-surface',
                          )}
                        >
                          <span className="min-w-0 flex-1 truncate">{modelLabel(model)}</span>
                          {model.vision && (
                            <span className="shrink-0 rounded-full bg-paper px-1.5 py-0.5 text-[10px] text-muted">
                              可读图
                            </span>
                          )}
                          {active && <Check size={12} className="shrink-0" />}
                        </button>
                      )
                    })
                  )}
                  <div className="my-1 border-t border-line/70" />
                  <p className="px-2.5 pb-0.5 pt-1 text-[10px] font-medium text-muted/60">思考强度</p>
                  <div role="group" aria-label="思考强度" className="grid grid-cols-4 gap-1 px-1.5 pb-1">
                    {THINKING_OPTIONS.map((option) => {
                      const active = option.value === reasoningEffort
                      return (
                        <button
                          key={option.value}
                          type="button"
                          aria-pressed={active}
                          data-ai-thinking-option
                          data-ai-thinking-value={option.value}
                          data-ai-thinking-active={active ? 'true' : 'false'}
                          onClick={() => {
                            void setThinkingEffort(option.value)
                            setPanelOpen(false)
                          }}
                          className={clsx(
                            'rounded-ctrl py-1 text-center text-[11px] transition focus-ring',
                            active ? 'bg-accent text-white' : 'text-muted hover:bg-surface hover:text-ink',
                          )}
                        >
                          {option.label}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}
            </div>

            <span className="hidden shrink-0 items-center gap-1 text-[10px] text-muted/60 sm:flex">
              <CornerDownLeft size={10} /> Enter 发送 · Shift+Enter 换行
            </span>
          </div>
        </div>

        <p className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1 text-[10px] text-muted/70">
          <span data-ai-confirm-hint>{permissionMeta.label}：{permissionMeta.description}</span>
        </p>
      </div>

      <input
        ref={fileInputRef}
        data-ai-file-input
        type="file"
        multiple
        className="hidden"
        onChange={(event) => void pickLocalFiles(event.target.files)}
      />

      <AttachmentPicker
        open={pickerMode !== null}
        mode={pickerMode ?? 'resource'}
        onClose={() => setPickerMode(null)}
        onPick={(attachment) => {
          addAttachment(attachment)
          setPickerMode(null)
        }}
      />
    </div>
  )
}
