// 界面与交互工具（docs/04 §2.7）：ui_navigate / ui_open / ui_toast。
// risk 均为 read，不记录 OpLog；导航类工具只返回跳转链接（data.link），
// 由界面在回复下方渲染按钮、用户点击后才跳转，工具本身不修改 location.hash。
import { db } from '@/core/db/schema'
import { notesRepo, papersRepo, questionsRepo } from '@/core/db/repos'
import { toast } from '@/core/store/toast'
import type { ToolContext, ToolDef, ToolLink, ToolResult } from '../types'
import { fail, internal, ok, readBool, readObject, readString, readStringArray } from './shared'

/* ------------------------------- 失败与包装 ------------------------------- */

class ToolFailure extends Error {
  readonly result: ToolResult

  constructor(result: ToolResult) {
    super(result.ok ? '工具执行失败' : result.message)
    this.name = 'ToolFailure'
    this.result = result
  }
}

function reject(code: string, message: string, hint?: string): never {
  throw new ToolFailure(fail(code, message, hint))
}

function rejectInvalid(message: string, hint?: string): never {
  reject('INVALID_ARGS', message, hint)
}

function wrap(run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>): ToolDef['run'] {
  return async (args, ctx) => {
    try {
      return await run(args, ctx)
    } catch (error) {
      if (error instanceof ToolFailure) return error.result
      return internal(error)
    }
  }
}

/* --------------------------------- 路由 ---------------------------------- */

const MODULE_ROUTE = {
  vdesk: '/',
  resource: '/resource',
  paper: '/paper',
  wrong: '/wrong',
  note: '/note',
  settings: '/settings',
} as const

type UiModule = keyof typeof MODULE_ROUTE

const MODULES = Object.keys(MODULE_ROUTE) as UiModule[]

function parseModule(args: Record<string, unknown>): UiModule {
  const raw = readString(args, 'module')
  if (!raw) rejectInvalid('缺少 module 参数', `module 取 ${MODULES.join(' / ')}`)
  if (!(raw in MODULE_ROUTE)) rejectInvalid(`未知 module：${raw}`, `module 取 ${MODULES.join(' / ')}`)
  return raw as UiModule
}

const MODULE_LABELS: Record<UiModule, string> = {
  vdesk: '桌面',
  resource: '资料夹',
  paper: '试卷袋',
  wrong: '错题本',
  note: '笔记本',
  settings: '设置',
}

/** 只构造跳转链接（不改 location.hash）：由用户点击界面上的链接按钮决定是否跳转 */
function linkTo(label: string, path: string, kind: ToolLink['kind'], id?: string): ToolLink {
  return { label, to: path, kind, ...(id ? { id } : {}) }
}

/* --------------------------------- 工具 ---------------------------------- */

export const uiTools: ToolDef[] = [
  {
    name: 'ui_navigate',
    description:
      '在回复下方生成跳转到指定模块页面的链接按钮（不会自动跳转，由用户点击打开）：vdesk 桌面 / resource 资料夹 / paper 试卷袋 / wrong 错题本 / note 笔记本 / settings 设置。可通过 params.id 指向具体对象（paper / note）。完成任务后用它给用户一个「去看结果」的入口。',
    parameters: {
      type: 'object',
      properties: {
        module: {
          type: 'string',
          enum: ['vdesk', 'resource', 'paper', 'wrong', 'note', 'settings'],
          description: '目标模块',
        },
        params: {
          type: 'object',
          description: '可选参数：{ id } 直接打开 paper / note 详情',
        },
      },
      required: ['module'],
    },
    risk: 'read',
    run: wrap(async (args) => {
      const module = parseModule(args)
      const params = readObject(args, 'params')
      const id = params
        ? readString(params, 'id') ?? readString(params, 'paperId') ?? readString(params, 'noteId')
        : undefined
      let path: string = MODULE_ROUTE[module]
      let title: string | undefined
      if (id) {
        if (module === 'paper') {
          path = `/paper/${encodeURIComponent(id)}`
          title = (await papersRepo.get(id))?.title
        } else if (module === 'note') {
          path = `/note/${encodeURIComponent(id)}`
          title = (await notesRepo.get(id))?.title
        }
      }
      const kind: ToolLink['kind'] = id && module === 'paper' ? 'paper' : id && module === 'note' ? 'note' : 'module'
      const label = title
        ? `打开${module === 'paper' ? '试卷' : '笔记'}《${title}》`
        : `打开${MODULE_LABELS[module]}`
      return ok({ to: path, module, ...(id ? { id } : {}), link: linkTo(label, path, kind, id) })
    }),
  },
  {
    name: 'ui_open',
    description:
      '生成打开对象详情页的链接按钮（不会自动跳转，由用户点击打开）：paper → 试卷，note → 笔记，resource → 资料夹，question → 包含该题的试卷。对象不存在返回 NOT_FOUND。',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['paper', 'note', 'resource', 'question'], description: '对象类型' },
        id: { type: 'string', description: '对象 id（试卷 / 笔记 / 文件节点 / 题目）' },
      },
      required: ['type', 'id'],
    },
    risk: 'read',
    run: wrap(async (args) => {
      const type = readString(args, 'type')
      if (!type) rejectInvalid('缺少 type 参数', 'type 取 paper / note / resource / question')
      const id = readString(args, 'id')
      if (!id) rejectInvalid('缺少 id 参数', '先用 paper_list / note_list / fs_search / question_list 获取有效 id')
      switch (type) {
        case 'paper': {
          const paper = await papersRepo.get(id)
          if (!paper) reject('NOT_FOUND', `试卷 ${id} 不存在`, '先调用 paper_list 获取有效 id')
          const to = `/paper/${encodeURIComponent(id)}`
          return ok({ to, type, id, title: paper.title, link: linkTo(`打开试卷《${paper.title}》`, to, 'paper', id) })
        }
        case 'note': {
          const note = await notesRepo.get(id)
          if (!note) reject('NOT_FOUND', `笔记 ${id} 不存在`, '先调用 note_list 获取有效 id')
          const to = `/note/${encodeURIComponent(id)}`
          return ok({ to, type, id, title: note.title, link: linkTo(`打开笔记《${note.title}》`, to, 'note', id) })
        }
        case 'resource': {
          const node = await db.nodes.get(id)
          if (!node || node.deletedAt) reject('NOT_FOUND', `文件 ${id} 不存在`, '先调用 fs_search / fs_list 获取有效 id')
          const to = '/resource'
          return ok({ to, type, id, name: node.name, link: linkTo(`查看资料《${node.name}》`, to, 'resource', id) })
        }
        case 'question': {
          const question = await questionsRepo.get(id)
          if (!question) reject('NOT_FOUND', `题目 ${id} 不存在`, '先调用 question_list 获取有效 id')
          const papers = await papersRepo.list()
          const paper = papers.find((row) => row.questionIds.includes(id))
          const to = paper ? `/paper/${encodeURIComponent(paper.id)}` : '/paper'
          const link = paper
            ? linkTo(`打开试卷《${paper.title}》`, to, 'paper', paper.id)
            : linkTo('打开试卷袋', to, 'module')
          return ok({
            to,
            type,
            id,
            ...(paper
              ? { paperId: paper.id, paperTitle: paper.title }
              : { warning: '该题目还没有被任何试卷引用，可点链接前往试卷袋' }),
            link,
          })
        }
        default:
          rejectInvalid(`未知 type：${type}`, 'type 取 paper / note / resource / question')
      }
    }),
  },
  {
    name: 'ui_toast',
    description:
      '给用户弹出一条轻提示（右下角 Toast），适合汇报简短结果；只用于提示，不改变数据。level 取 info / success / error。',
    parameters: {
      type: 'object',
      properties: {
        message: { type: 'string', description: '提示文案（一句话，≤ 200 字）' },
        level: { type: 'string', enum: ['info', 'success', 'error'], description: '提示级别，默认 info' },
      },
      required: ['message'],
    },
    risk: 'read',
    run: wrap(async (args) => {
      const message = readString(args, 'message')
      if (!message) rejectInvalid('缺少 message（提示内容）', '用一句简短中文说明结果')
      const levelRaw = readString(args, 'level')
      if (levelRaw && levelRaw !== 'info' && levelRaw !== 'success' && levelRaw !== 'error') {
        rejectInvalid('level 只能是 info / success / error', '省略时默认 info')
      }
      const level: 'info' | 'success' | 'error' = levelRaw === 'success' || levelRaw === 'error' ? levelRaw : 'info'
      const text = message.length > 200 ? `${message.slice(0, 200)}…` : message
      toast[level](text)
      return ok({ shown: true, level, message: text })
    }),
  },
  {
    name: 'ui_ask_user',
    description:
      '向用户提问并等待回复（阻塞式）：需求不明确时使用，例如不确定范围 / 科目 / 选哪一项 / 是否覆盖现有数据。用户可以点选选项，也可以自己输入。一次只问一个问题，选项 2–4 个；不要用它问寒暄、常识或能从数据摘要查到的事。',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '要问用户的问题（一句话，≤ 80 字）' },
        header: { type: 'string', description: '可选短标题，如「选择科目」「确认范围」' },
        options: {
          type: 'array',
          items: { type: 'string' },
          description: '可选选项（2–4 个纯文本；用户也可以自由输入）',
        },
        multiSelect: { type: 'boolean', description: '是否允许多选，默认 false' },
        allowText: { type: 'boolean', description: '是否允许用户自由输入，默认 true' },
      },
      required: ['question'],
    },
    risk: 'read',
    run: wrap(async (args, ctx) => {
      const question = readString(args, 'question')
      if (!question) rejectInvalid('缺少 question（要问用户的问题）', '用一句简短中文提问，可附 2–4 个 options')
      if (!ctx.ask) reject('NO_UI', '当前环境无法向用户提问', '改为向用户说明需要补充哪些信息，等用户下一条消息')
      const header = readString(args, 'header')
      const options = (readStringArray(args, 'options') ?? []).slice(0, 4)
      const multiSelect = readBool(args, 'multiSelect') === true
      const allowText = readBool(args, 'allowText') !== false
      const answer = await ctx.ask({
        question,
        header,
        options,
        multiSelect,
        allowText,
      })
      if (answer.skipped) {
        return fail('CANCELLED', '用户跳过了这个问题', '不要重复追问；可按合理默认继续，并在回复中说明你采用的假设')
      }
      const selected = answer.selected
      const text = answer.text
      return ok({ question, selected, text, answer: text || selected.join('、') })
    }),
  },
]
