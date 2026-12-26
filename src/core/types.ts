// 全量数据模型（对应 docs/02-数据模型.md）
export type Scope = 'resource' | 'paperbag'
export type NodeKind = 'folder' | 'file'

export interface VNode {
  id: string
  scope: Scope
  parentId: string | null
  kind: NodeKind
  name: string
  createdAt: number
  updatedAt: number
  order: number
  deletedAt?: number
  mime?: string
  size?: number
  blobId?: string
  text?: string
  paperId?: string
  tags?: string[]
  note?: string
  lastOpenedAt?: number
}

export type QuestionType =
  | 'single' // 单选
  | 'multiple' // 多选（≥2 个正确答案，可配置漏选分）
  | 'variant' // 不定项选择（1 个或多个正确答案，可配置漏选分）
  | 'judge' // 判断
  | 'fill' // 填空
  | 'answer' // 解答
  | 'subjective' // 主观题（简答 / 论述）
  | 'essay' // 作文题（长文本，可设字数要求）
  | 'material' // 非题目内容（共享材料 / 说明，不参与题号与计分）
  | 'group' // 大题（题干 + 多个小题 / 非题目内容；小题连续编号，自身不计分）

export interface Option {
  id: string
  content: string
}

/** 填空题内联空的大小预设：短 / 默认 / 中 / 长 / 多行（n 行书写区） */
export type BlankShape = 'short' | 'default' | 'medium' | 'long' | 'lines'

export interface Question {
  id: string
  type: QuestionType
  subject: string
  stem: string
  stemImages: string[]
  options?: Option[]
  blankCount?: number
  /** 填空题：题干中可用 {{1}}、{{2}}… 指定空的位置；不写则空统一排在题干下方 */
  blankWidth?: number
  /** 填空题：空大小预设（旧题没有该字段时按 blankWidth 推断） */
  blankShape?: BlankShape
  /** 填空题：blankShape 为 lines 时的行数（1–10） */
  blankLines?: number
  answer: string
  analysis?: string
  /** 题目默认分值；试卷可单独配置每题分值（Paper.questionSettings） */
  score: number
  difficulty: 1 | 2 | 3 | 4 | 5
  tags: string[]
  source?: string
  /** 主观题（解答 / 主观题 / 作文）：是否启用 AI 判题（交卷后按评分标准判分） */
  aiGrading?: boolean
  /** 作文题字数要求（作答区按「字数 + 200 字」预留空间） */
  wordLimit?: number
  /** AI 判题的评分标准 / 给分点 */
  rubric?: string
  /** 大题：有序的小题 / 非题目内容 id（子项保存在 questions 表，parentId 指向大题） */
  children?: string[]
  /** 小题 / 大题内非题目内容所属的大题 id */
  parentId?: string
  createdAt: number
  updatedAt: number
}

/** 试卷级每题配置：正确分值 + 多选题/不定项的漏选分值 */
export interface PaperQuestionSetting {
  /** 该题在本试卷中的分值（全对得分） */
  score: number
  /** 漏选分值：选对部分且没有错选时得分（< score） */
  partialScore?: number
}

/** 题库条目：题目快照（大题连同小题一起保存），可重复导出到任意试卷 */
export interface BankItem {
  id: string
  subject: string
  /** 根题目题型（大题 / 单选 / 材料 …） */
  type: QuestionType
  /** 根题目 + 大题内子项快照；questions[0] 为根题目 */
  questions: Question[]
  /** 题干摘要（列表展示用，避免每次解析 BBCode） */
  stemPreview: string
  tags: string[]
  /** 入库来源说明，如「试卷《期中卷》第 3 题」 */
  source?: string
  /** 入库时对应的原始题目 id（同题重复入库时用于判重） */
  originQuestionId?: string
  createdAt: number
  updatedAt: number
}

export interface Paper {
  id: string
  title: string
  subject: string
  kind: 'exam' | 'homework'
  questionIds: string[]
  /** 每题在本试卷的分值配置；缺失时回退到 Question.score */
  questionSettings?: Record<string, PaperQuestionSetting>
  durationMin?: number
  description?: string
  tags?: string[]
  createdAt: number
  updatedAt: number
}

export interface AttemptAnswer {
  questionId: string
  raw: string
  images?: string[]
  score?: number
  correct?: boolean
  /** 部分正确（多选 / 不定项漏选，得分 > 0 但未全对） */
  partial?: boolean
  aiFeedback?: string
  gradedBy?: 'auto' | 'ai' | 'manual'
}

export interface Attempt {
  id: string
  paperId?: string
  questionIds: string[]
  answers: Record<string, AttemptAnswer>
  startedAt: number
  submittedAt?: number
  durationSec?: number
  status: 'in_progress' | 'submitted' | 'graded'
  /** 当前总分（客观题已判分；主观题待 AI/人工判分后累加） */
  totalScore?: number
  /** 试卷满分 */
  maxScore?: number
  /** 客观题得分 / 满分 */
  objectiveScore?: number
  objectiveMaxScore?: number
  /** 客观题全对题数 / 客观题总数 */
  objectiveCorrect?: number
  objectiveTotal?: number
  /** 部分正确（漏选）题数 */
  partialCount?: number
  /** 作答时「标记」的题目 id（答题卡角标，D5 增强） */
  flaggedQuestionIds?: string[]
}

export type WrongReason = 'concept' | 'calc' | 'reading' | 'method' | 'careless' | 'other'

export interface WrongItem {
  id: string
  questionId: string
  subject: string
  myAnswer?: string
  reason?: WrongReason
  note?: string
  tags: string[]
  mastery: 0 | 1 | 2
  reviewCount: number
  lastReviewedAt?: number
  nextReviewAt?: number
  attemptId?: string
  createdAt: number
  updatedAt: number
}

export interface Note {
  id: string
  title: string
  content: string
  tags: string[]
  pinned: boolean
  wordCount?: number
  createdAt: number
  updatedAt: number
}

export interface PlanItem {
  id: string
  title: string
  date: string
  done: boolean
  priority: 'high' | 'normal' | 'low'
  subject?: string
  note?: string
  source: 'user' | 'ai'
  createdAt: number
  updatedAt: number
}

export interface ToolCallRecord {
  id: string
  name: string
  args: Record<string, unknown>
  status: 'pending' | 'running' | 'awaiting_confirm' | 'awaiting_answer' | 'done' | 'failed' | 'rejected'
  result?: unknown
  error?: string
  opLogId?: string
  /** 工具内部的模型调用过程（如 question_generate 正在生成题目）：界面实时展示 */
  live?: {
    stage?: string
    text?: string
    reasoning?: string
  }
}

/** 输入条附加到对话的上下文（资料 / 试卷 / 错题 / 本机文件） */
export interface ChatAttachment {
  kind: 'resource' | 'paper' | 'wrong' | 'question'
  /** 资料节点 id / 试卷 id / 错题 id / 题目 id */
  id: string
  /** 展示名称（文件名 / 试卷标题 / 题干摘要） */
  name: string
  /** 错题条目引用的题目 id，便于 AI 直接 question_get */
  questionId?: string
  /** 本机文件上传后落库的资料节点 */
  local?: boolean
  mime?: string
  size?: number
}

export interface ChatMessage {
  id: string
  chatId: string
  role: 'user' | 'assistant' | 'tool'
  content: string
  toolCalls?: ToolCallRecord[]
  /** 用户消息附加的资料 / 试卷 / 错题 / 本机文件 */
  attachments?: ChatAttachment[]
  /** 本轮思考内容（仅 assistant 消息；来自模型推理流，用于「过程」面板） */
  reasoning?: string
  toolResult?: unknown
  /** role = tool 时对应 assistant 的 tool_call id */
  toolCallId?: string
  /** role = tool 时的工具名 */
  toolName?: string
  ts: number
}

export interface ChatSession {
  id: string
  title: string
  createdAt: number
  updatedAt: number
}

export interface OpLog {
  id: string
  ts: number
  tool: string
  args: Record<string, unknown>
  before?: unknown
  after?: unknown
  affectedIds: string[]
  risk: 'read' | 'write' | 'danger'
  undoable: boolean
  undone?: boolean
  chatId?: string
  /** 面向用户的一句话摘要（AI 面板「本次操作」/ 设置页日志展示用） */
  summary?: string
}

export interface RecentOpened {
  type: 'resource' | 'paper' | 'wrong' | 'note'
  id: string
  title: string
  ts: number
}

/* ------------------------- D3：资料夹搜索 / 排序 / 筛选 ------------------------- */

export type FileSortField = 'name' | 'updatedAt' | 'size' | 'type'
export type FileSortDir = 'asc' | 'desc'

export interface FileSort {
  field: FileSortField
  dir: FileSortDir
}

/** 文件类型筛选（按扩展名 / MIME 归类） */
export type FileTypeFilter = 'folder' | 'image' | 'text' | 'pdf' | 'other'
export type FileTimeRange = 'all' | 'today' | '7d' | '30d'

export interface FileFilter {
  query: string
  types: FileTypeFilter[]
  timeRange: FileTimeRange
}

/** 带位置信息的节点（搜索结果 / 回收站条目用） */
export interface FileHit {
  node: VNode
  /** 从根到父目录的路径（不含节点自身） */
  path: VNode[]
}

/** 思考强度：关闭（请求体不传 reasoning_effort）/ 低 / 高 / 最高 */
export type ReasoningEffort = 'off' | 'low' | 'high' | 'max'

/** 一组可切换的模型配置；vision 控制该模型的 fs_read 是否能读取图片 */
export interface AiModelConfig {
  id: string
  /** 展示名称，如「DeepSeek Chat」 */
  name: string
  baseUrl: string
  apiKey: string
  model: string
  temperature: number
  /** fs_read 读取图片时是否把图片作为附件交给模型（需要多模态模型） */
  vision: boolean
  /** 内置本地小模型 id（对应 src/core/local-models/catalog.ts）；存在时请求走本机推理，不走远程 API */
  builtinId?: string
}

/** 权限四档：readonly 仅读取 / restricted 所有修改需审批 / default 小改自动 + 大改审批 / full 完全放行 */
export type PermissionMode = 'readonly' | 'restricted' | 'default' | 'full'

/** 工具包：工具按功能分类，设置页可按包开关 */
export type ToolPackId = 'fs' | 'paper' | 'bank' | 'wrong' | 'study' | 'attempt' | 'ui'

export interface AppSettings {
  ai: {
    /** 兼容旧版单模型字段：始终镜像当前模型，便于旧代码 / 旧备份继续读取 */
    baseUrl: string
    apiKey: string
    model: string
    temperature: number
    demoMode: boolean
    /** 权限四档：仅读取 / 受限权限 / 默认权限 / 完全权限（详见 PermissionMode） */
    permissionMode?: PermissionMode
    /** 兼容旧版「变更手动确认」字段：读取时由 permissionMode 推导（true ↔ restricted） */
    confirmWrites?: boolean
    /** 关闭的工具包 id 列表；缺省表示全部工具包开启 */
    disabledPacks?: ToolPackId[]
    /** 兼容旧版单模型开关：镜像当前模型的 vision */
    vision?: boolean
    /** 「思考强度」：关闭档不下发 reasoning_effort；低 / 高 / 最高随模型请求体下发 */
    reasoningEffort?: ReasoningEffort
    /** 兼容旧版「单轮工具调用上限」字段：0.3.3 起不再限制调用次数，仅保留读写兼容 */
    maxToolSteps?: number
    /** 多模型列表；旧版数据只有单组字段时由 normalizeAiSettings 自动补齐 */
    models?: AiModelConfig[]
    /** 对话界面当前选择的模型 id */
    activeModelId?: string
    /** 出题 / 判题单独指定的模型 id（0.5.0）；缺省或找不到时跟随当前模型 */
    taskModels?: {
      question?: string
      grading?: string
    }
  }
  ui: {
    theme: 'paper' | 'plain' | 'dark'
    viewMode: Record<string, 'list' | 'grid'>
    fontSize: number
    /** D3：资料夹排序偏好（按 scope 记忆，目前资料夹共用一份） */
    fileSort?: FileSort
  }
  subjects: string[]
}

export interface KVShape {
  recentOpened: RecentOpened[]
  lastModule: string
  schemaVersion: number
}
