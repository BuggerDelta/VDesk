// 演示模式规则引擎（docs/03 §6.4）：未配置 API Key 时接管模型调用。
// 按用户意图 + 当前轮已执行的工具，逐轮产出「回复文本 + 工具调用」；工具仍走真实 registry，
// 所以资料 / 试卷 / 笔记 / 计划都会真的落库，UI 与真实模型完全一致。
import { todayStr } from '@/core/utils/date'
import type { ChatMessage, ToolCallRecord } from '@/core/types'

export interface DemoReply {
  content: string
  /** 本轮「思考」摘要：演示模式下用于展示与真实模型一致的推理过程 */
  reasoning?: string
  toolCalls: Array<{ id: string; name: string; arguments: string }>
}

interface ExecutedTool {
  name: string
  args: Record<string, unknown>
  status: ToolCallRecord['status']
  result: unknown
}

type ToolCall = [string, Record<string, unknown>]

function detectIntent(text: string): string {
  if (/问我|提问|确认一下|澄清/.test(text)) return 'ask'
  if (/阅卷|批改|判分|评分|改作业/.test(text)) return 'grade'
  if (/出卷|组卷|试卷|复习卷|考题/.test(text)) return 'paper'
  if (/计划|安排|日程|待办|规划/.test(text)) return 'plan'
  if (/笔记|总结|整理成笔记|记录/.test(text)) return 'note'
  if (/错题|复习|薄弱/.test(text)) return 'wrong'
  if (/整理|归类|分类|收拾|归档|资料/.test(text)) return 'organize'
  return 'help'
}

/** 当前用户消息之后的消息（本次任务的一轮，包含本轮已执行的工具） */
function currentTurn(messages: ChatMessage[]): ChatMessage[] {
  let start = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i] && messages[i]!.role === 'user') {
      start = i + 1
      break
    }
  }
  return messages.slice(start)
}

function executedTools(messages: ChatMessage[]): ExecutedTool[] {
  const out: ExecutedTool[] = []
  for (const message of messages) {
    if (!message.toolCalls) continue
    for (const call of message.toolCalls) {
      if (
        call.status === 'pending' ||
        call.status === 'running' ||
        call.status === 'awaiting_confirm' ||
        call.status === 'awaiting_answer'
      ) {
        continue
      }
      out.push({ name: call.name, args: call.args ?? {}, status: call.status, result: call.result })
    }
  }
  return out
}

function findExecuted(rows: ExecutedTool[], name: string): ExecutedTool | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i]!.name === name) return rows[i]!
  }
  return null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function itemsOf(value: unknown): Array<Record<string, unknown>> {
  const data = asRecord(value)
  if (!data) return []
  const candidates = [data.items, data.nodes, data.list, data.rows]
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate.filter((item): item is Record<string, unknown> => !!asRecord(item))
  }
  if (Array.isArray(value)) return value.filter((item): item is Record<string, unknown> => !!asRecord(item))
  return []
}

function idOf(value: unknown): string | null {
  const data = asRecord(value)
  if (!data) return null
  if (typeof data.id === 'string') return data.id
  for (const key of ['node', 'paper', 'note', 'plan', 'item']) {
    const nested = asRecord(data[key])
    if (nested && typeof nested.id === 'string') return nested.id
  }
  return null
}

function numberAt(value: unknown, keys: string[]): number {
  const data = asRecord(value)
  if (!data) return 0
  for (const key of keys) {
    if (typeof data[key] === 'number') return data[key] as number
  }
  return 0
}

function reply(round: number, content: string, calls: ToolCall[], reasoning?: string): DemoReply {
  const names = calls.map((call) => call[0])
  const fallback =
    names.length > 0
      ? '先调用 ' + names.join('、') + '，拿到结果后再继续。'
      : round === 0
        ? '先理解需求，看看有哪些工具能帮上忙。'
        : '上一步已完成，整理结果并给出下一步建议。'
  return {
    reasoning: reasoning ?? fallback,
    content,
    toolCalls: calls.map((call, index) => ({
      id: 'demo_' + round + '_' + index,
      name: call[0],
      arguments: JSON.stringify(call[1]),
    })),
  }
}

function organizeReply(round: number, executed: ExecutedTool[]): DemoReply {
  const list = findExecuted(executed, 'fs_list')
  const mkdir = findExecuted(executed, 'fs_mkdir')
  const move = findExecuted(executed, 'fs_move')
  if (!list) {
    return reply(round, '我先看看资料夹里有什么，再按学科整理归类。', [['fs_list', { scope: 'resource' }]], '用户想整理资料夹：先列出资源目录，确认有哪些文件可以归类。')
  }
  const files = itemsOf(list.result)
    .filter((item) => item.kind === 'file' && typeof item.id === 'string')
    .map((item) => String(item.id))
    .slice(0, 10)
  if (!mkdir) {
    return reply(round, '资料夹已经看过了。我先建一个「AI 整理」文件夹，再把文件移进去。', [
      ['fs_mkdir', { scope: 'resource', parentId: null, name: 'AI 整理' }],
    ], '文件列表已拿到，先建一个「AI 整理」文件夹作为目标位置。')
  }
  const folderId = idOf(mkdir.result)
  if (!move && folderId && files.length > 0) {
    return reply(round, '文件夹建好了，正在把 ' + files.length + ' 个文件移动进去…', [
      ['fs_move', { ids: files, targetParentId: folderId }],
    ])
  }
  if (files.length === 0) {
    return reply(
      round,
      '已完成：资料夹里暂时没有可整理的独立文件，我先建好了「AI 整理」文件夹备用。下一步建议：上传资料后再说一次「帮我整理资料」，我会自动按学科归类。',
      [],
    )
  }
  const movedCount = move ? itemsOf(move.result).length : files.length
  return reply(
    round,
    '已完成：创建「AI 整理」文件夹，并把 ' + movedCount + ' 个文件移动进去。下一步建议：告诉我学科关键词，我可以按「数学 / 英语」等目录继续细分。',
    [],
  )
}

function paperReply(round: number, executed: ExecutedTool[]): DemoReply {
  const list = findExecuted(executed, 'question_list')
  const create = findExecuted(executed, 'paper_create')
  const navigate = findExecuted(executed, 'ui_navigate')
  if (!list) {
    return reply(round, '我先从题库里找几道适合的题，再组一份复习卷。', [['question_list', { limit: 8 }]], '用户要一份复习卷：先从题库筛几道合适的题。')
  }
  const questionIds = itemsOf(list.result)
    .map((item) => (typeof item.id === 'string' ? String(item.id) : ''))
    .filter(Boolean)
    .slice(0, 8)
  if (!create) {
    if (questionIds.length === 0) {
      return reply(round, '题库里暂时没有可用题目。我先建一份空白复习卷，稍后可以手动录题或让我生成新题。', [
        ['paper_create', { title: 'AI 复习卷', subject: '数学', kind: 'homework' }],
      ])
    }
    return reply(round, '找到 ' + questionIds.length + ' 道题，正在组成一份复习卷…', [
      ['paper_create', { title: 'AI 复习卷', subject: '数学', kind: 'homework', questionIds }],
    ])
  }
  const paperId = idOf(create.result)
  if (!navigate && paperId) {
    return reply(round, '复习卷已生成，可点下方链接打开试卷袋查看…', [['ui_navigate', { module: 'paper', params: { id: paperId } }]])
  }
  return reply(
    round,
    '已完成：生成《AI 复习卷》' + (questionIds.length > 0 ? '（' + questionIds.length + ' 道题）' : '（空白卷）') + '，可点下方链接打开试卷袋。下一步建议：检查分值与题序，或让我根据错题补充题目。',
    [],
  )
}

function planReply(round: number, executed: ExecutedTool[]): DemoReply {
  const adds = executed.filter((item) => item.name === 'plan_add')
  const today = todayStr()
  if (adds.length === 0) {
    return reply(round, '我按今天的节奏排了 3 条学习计划，正在加入今日待办…', [
      ['plan_add', { title: '复习数学错题 30 分钟', date: today, priority: 'high', subject: '数学' }],
      ['plan_add', { title: '整理本周笔记', date: today, priority: 'normal', subject: '其他' }],
      ['plan_add', { title: '英语阅读练习 2 篇', date: today, priority: 'normal', subject: '英语' }],
    ], '用户要学习计划：按今天的节奏排 3 条今日待办。')
  }
  return reply(
    round,
    '已完成：新增 3 条今日计划（数学错题复习 / 整理笔记 / 英语阅读）。下一步建议：在桌面勾选完成情况，明天我会根据错题量继续排计划。',
    [],
  )
}

function wrongReply(round: number, executed: ExecutedTool[]): DemoReply {
  const stats = findExecuted(executed, 'wrong_stats')
  const list = findExecuted(executed, 'wrong_list')
  if (!stats || !list) {
    return reply(round, '我先看看错题本的统计和最近几道错题。', [
      ['wrong_stats', {}],
      ['wrong_list', { limit: 5 }],
    ], '用户想复习错题：先统计总量与今日待复习数量，再决定建议。')
  }
  const total = numberAt(stats.result, ['total', 'count'])
  const unmastered = numberAt(stats.result, ['unmastered', 'notMastered'])
  const due = numberAt(stats.result, ['reviewToday', 'dueToday'])
  return reply(
    round,
    '已完成：错题本共 ' + total + ' 道，其中未掌握 ' + unmastered + ' 道，今日待复习 ' + due + ' 道。下一步建议：优先复习未掌握且到期的错题，或让我把这些错题整理成一篇笔记。',
    [],
  )
}

function noteReply(round: number, executed: ExecutedTool[], userText: string): DemoReply {
  const create = findExecuted(executed, 'note_create')
  if (!create) {
    const title = userText.length > 18 ? userText.slice(0, 18) : userText || 'AI 整理笔记'
    const content = [
      '[h2]' + (title || 'AI 整理笔记') + '[/h2]',
      '这篇笔记由 AI 助手根据你的要求整理，可在右侧代码区继续编辑。',
      '',
      '[h3]要点[/h3]',
      '[list][*]梳理本周错题与失分原因[*]标记仍未掌握的知识点[*]安排下一次复习时间[/list]',
      '',
      '[h3]下一步[/h3]',
      '根据笔记中的薄弱点制定复习计划，或让 AI 生成对应练习卷。',
    ].join('\n')
    return reply(round, '我把这次的内容整理成了一篇结构化笔记。', [
      ['note_create', { title, content, tags: ['AI 整理'] }],
    ], '用户想把内容整理成笔记：先规划结构，再一次性写入标题、正文与标签。')
  }
  const noteId = idOf(create.result)
  return reply(
    round,
    '已完成：新建笔记并写入结构化内容' + (noteId ? '（笔记 id：' + noteId.slice(0, 8) + '…）' : '') + '。下一步建议：在笔记本里补充细节，或让我基于笔记生成复习卷。',
    [],
  )
}

function gradeReply(round: number, executed: ExecutedTool[]): DemoReply {
  const list = findExecuted(executed, 'attempt_list')
  if (!list) {
    return reply(round, '我先看看最近的作答记录。', [['attempt_list', {}]], '用户要查作答记录：先取最近的记录再汇总。')
  }
  const count = itemsOf(list.result).length
  return reply(
    round,
    '已完成：查到最近的 ' + count + ' 条作答记录。下一步建议：打开结果页查看逐题得分；主观题可以在结果页使用「AI 阅卷」，我会按评分标准给出分数与评语。',
    [],
  )
}

function askReply(round: number, executed: ExecutedTool[]): DemoReply {
  const asked = findExecuted(executed, 'ui_ask_user')
  if (!asked) {
    return reply(
      round,
      '整理方式还有点不确定，我先问你一个问题，确认后再继续。',
      [
        [
          'ui_ask_user',
          {
            question: '这次整理希望按哪种方式归类？',
            header: '选择整理方式',
            options: ['按学科归类', '按时间归档', '只整理未分类文件'],
            multiSelect: false,
            allowText: true,
          },
        ],
      ],
      '整理需求有歧义：先问用户希望按什么方式归类，再按回答执行。',
    )
  }
  const data = asRecord(asked.result)
  if (!data || data.ok === false) {
    return reply(
      round,
      '好的，这个问题先跳过。我会按默认方式继续整理；如果有更具体的范围，随时告诉我。',
      [],
    )
  }
  const answer = typeof data.answer === 'string' ? data.answer : ''
  return reply(
    round,
    '收到，已按「' + (answer || '你选择的选项') + '」执行。下一步建议：把文件拖进对应学科文件夹，或让我继续按学科批量归类。',
    [],
  )
}

function helpReply(): DemoReply {
  return reply(
    0,
    '我是 VDesk 学习助手（当前为演示模式：未配置 API Key，模型回复由本地规则引擎模拟，但工具操作会真实执行）。\n你可以试试：\n- 帮我整理资料夹\n- 出一份数学复习卷\n- 安排今天的学习计划\n- 把这周的错题整理成笔记\n- 看看我的错题统计\n在「设置 → AI 模型」填入 API Key 后即可切换为真实模型。',
    [],
  )
}

/** 演示模式：根据最近一条用户消息与本轮已执行的工具，决定下一轮回复 */
export async function demoReply(userText: string, messages: ChatMessage[]): Promise<DemoReply> {
  const turn = currentTurn(messages)
  const executed = executedTools(turn)
  const round = executed.length
  const intent = detectIntent(userText)
  switch (intent) {
    case 'organize':
      return organizeReply(round, executed)
    case 'paper':
      return paperReply(round, executed)
    case 'plan':
      return planReply(round, executed)
    case 'wrong':
      return wrongReply(round, executed)
    case 'note':
      return noteReply(round, executed, userText)
    case 'grade':
      return gradeReply(round, executed)
    case 'ask':
      return askReply(round, executed)
    default:
      return helpReply()
  }
}
