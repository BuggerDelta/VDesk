import { db } from '@/core/db/schema'
import { nodesRepo, rootId } from '@/core/db/repos/nodes'
import { todayStr } from '@/core/utils/date'
import type { Attempt, Note, Paper, PlanItem, Question, VNode, WrongItem } from '@/core/types'

/**
 * 示例数据（D14 交付物）：一键载入一套可演示的资料 / 试卷 / 作答卷 / 错题 / 笔记 / 今日计划。
 * 所有记录使用固定 id（demo-*），重复载入只做幂等覆盖，不会重复插入，也不会删除用户已有数据。
 */

export const DEMO_FLAG_KEY = 'demo.loadedAt'
export const DEMO_PAPER_ID = 'demo-paper-1'
export const DEMO_ATTEMPT_ID = 'demo-attempt-1'

const DEMO_FOLDER_ID = 'demo-folder-ch3'
const DEMO_FILE_ID = 'demo-file-quicknote'
const DEMO_PAPER_NODE_ID = 'demo-node-paperbag'
const DEMO_NOTE1_ID = 'demo-note-1'
const DEMO_NOTE2_ID = 'demo-note-2'
const DEMO_PLAN1_ID = 'demo-plan-1'
const DEMO_PLAN2_ID = 'demo-plan-2'
const DEMO_WRONG_SINGLE_ID = 'demo-wrong-1'
const DEMO_WRONG_CHOICE_ID = 'demo-wrong-2'
const DEMO_QUESTION_IDS = ['demo-q-1', 'demo-q-2', 'demo-q-3', 'demo-q-4', 'demo-q-5']

export interface DemoLoadResult {
  folders: number
  files: number
  papers: number
  questions: number
  attempts: number
  wrongItems: number
  notes: number
  plans: number
}

export interface DemoStatus {
  loaded: boolean
  loadedAt: number | null
}

/** 示例笔记 1：函数与导数复习（含公式 / 表格 / 引用 / 列表） */
const NOTE_FUNCTIONS = [
  '[h1]函数与导数复习[/h1]',
  '[h2]一、定义域[/h2]',
  '求定义域先看分母与偶次根号： [icode]f(x)=1/x[/icode] 要求 [math]x \\neq 0[/math]。',
  '[h2]二、二次函数最值[/h2]',
  '对 [math=block]f(x)=a(x-h)^2+k[/math]，当 [math]a>0[/math] 时最小值为 [math]k[/math]。',
  '[quote]易错点：忘记检查定义域，导致最值取在定义域外。[/quote]',
  '[list]',
  '[*]先写定义域',
  '[*]再配方求顶点',
  '[*]最后回到原题检验',
  '[/list]',
  '[h2]三、常见陷阱[/h2]',
  '[table][tr][td]题型[/td][td]常见陷阱[/td][/tr][tr][td]分式函数[/td][td]分母为零[/td][/tr][tr][td]分段函数[/td][td]端点是否取到[/td][/tr][/table]',
].join('\n')

/** 示例笔记 2：英语作文模板（含有序列表 / 行内代码 / 引用） */
const NOTE_ENGLISH = [
  '[h2]议论文开头模板[/h2]',
  '[list=1]',
  '[*]现象引入：Recently, ... has aroused wide concern.',
  '[*]观点句：From my perspective, ...',
  '[list]',
  '[*]让步句：Admittedly, ...',
  '[*]总结句：In conclusion, ...',
  '[/list]',
  '[quote]练习：用今天背的 20 个高频词改写开头。[/quote]',
  '可复用的连接词：[icode]what is more[/icode]、[icode]in addition[/icode]、[icode]as a result[/icode]。',
].join('\n')

async function findChildFolder(scope: 'resource' | 'paperbag', parentId: string, name: string): Promise<VNode | null> {
  const rows = await db.nodes.where('parentId').equals(parentId).toArray()
  return rows.find((node) => node.kind === 'folder' && !node.deletedAt && node.name === name) ?? null
}

async function ensureFolder(
  scope: 'resource' | 'paperbag',
  parentId: string,
  name: string,
  fixedId: string,
): Promise<VNode> {
  const existing = await db.nodes.get(fixedId)
  if (existing && !existing.deletedAt) return existing
  const byName = await findChildFolder(scope, parentId, name)
  if (byName) return byName
  const now = Date.now()
  const node: VNode = { id: fixedId, scope, parentId, kind: 'folder', name, createdAt: now, updatedAt: now, order: 1 }
  await db.nodes.put(node)
  return node
}

/** 是否已经载入过示例数据（以示例试卷是否存在为准） */
export async function hasDemoData(): Promise<boolean> {
  const paper = await db.papers.get(DEMO_PAPER_ID)
  return !!paper
}

export async function getDemoStatus(): Promise<DemoStatus> {
  const loaded = await hasDemoData()
  const flag = await db.kv.get(DEMO_FLAG_KEY)
  return { loaded, loadedAt: loaded && typeof flag?.value === 'number' ? flag.value : null }
}

/**
 * 载入示例数据：幂等。只写 demo-* 固定 id 的记录，不触碰用户已有数据。
 */
export async function loadDemoData(): Promise<DemoLoadResult> {
  const now = Date.now()
  const rootResource = await nodesRepo.ensureRoot('resource')
  const rootPaperbag = await nodesRepo.ensureRoot('paperbag')

  const mathResource = await ensureFolder('resource', rootResource.id, '数学', 'demo-folder-math-resource')
  const ch3 = await ensureFolder('resource', mathResource.id, '第三章 函数', DEMO_FOLDER_ID)
  const mathPaperbag = await ensureFolder('paperbag', rootPaperbag.id, '数学', 'demo-folder-math-paperbag')

  const questions: Question[] = [
    {
      id: DEMO_QUESTION_IDS[0],
      type: 'single',
      subject: '数学',
      stem: '函数 [math]f(x)=\\frac{1}{x}[/math] 的定义域是？',
      stemImages: [],
      options: [
        { id: 'A', content: 'x ≠ 0 的一切实数' },
        { id: 'B', content: 'x > 0' },
        { id: 'C', content: 'x ≥ 0' },
        { id: 'D', content: '全体实数' },
      ],
      answer: 'A',
      analysis: '分母不能为 0，因此 x ≠ 0。',
      score: 5,
      difficulty: 2,
      tags: ['函数', '定义域'],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: DEMO_QUESTION_IDS[1],
      type: 'judge',
      subject: '数学',
      stem: '函数 [math]y=x^2[/math] 在 [math](0,+\\infty)[/math] 上单调递增。',
      stemImages: [],
      answer: 'T',
      analysis: '由二次函数图像可知，在对称轴右侧单调递增。',
      score: 5,
      difficulty: 2,
      tags: ['函数', '单调性'],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: DEMO_QUESTION_IDS[2],
      type: 'fill',
      subject: '数学',
      stem: '若 [math]f(x)=2x+1[/math]，则 [math]f(3)=[/math] ______。',
      stemImages: [],
      blankCount: 1,
      answer: '7',
      analysis: 'f(3)=2×3+1=7。',
      score: 5,
      difficulty: 1,
      tags: ['函数', '函数值'],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: DEMO_QUESTION_IDS[3],
      type: 'multiple',
      subject: '数学',
      stem: '下列函数中，在 [math]\\mathbb{R}[/math] 上为奇函数的有？',
      stemImages: [],
      options: [
        { id: 'A', content: 'y = x³' },
        { id: 'B', content: 'y = x²' },
        { id: 'C', content: 'y = x' },
        { id: 'D', content: 'y = |x|' },
      ],
      answer: 'A,C',
      analysis: 'y=x³ 与 y=x 都满足 f(-x)=-f(x)；y=x² 与 y=|x| 是偶函数。',
      score: 5,
      difficulty: 3,
      tags: ['函数', '奇偶性'],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: DEMO_QUESTION_IDS[4],
      type: 'answer',
      subject: '数学',
      stem: '求函数 [math]f(x)=x^2-4x+3[/math] 的最小值，并说明取到最小值时 x 的值。',
      stemImages: [],
      answer: '配方得 [math]f(x)=(x-2)^2-1[/math]，当 x=2 时取最小值 -1。',
      analysis: '二次函数开口向上，顶点即最小值点。',
      score: 10,
      difficulty: 3,
      tags: ['函数', '二次函数'],
      createdAt: now,
      updatedAt: now,
    },
  ]

  const paper: Paper = {
    id: DEMO_PAPER_ID,
    title: '第三章 函数单元测验（示例）',
    subject: '数学',
    kind: 'exam',
    questionIds: [...DEMO_QUESTION_IDS],
    questionSettings: Object.fromEntries(
      DEMO_QUESTION_IDS.map((id) => [id, { score: id === DEMO_QUESTION_IDS[4] ? 10 : 5 }]),
    ),
    durationMin: 45,
    description: '示例试卷：涵盖定义域、单调性、函数值、奇偶性与二次函数最值。',
    tags: ['示例', '函数'],
    createdAt: now,
    updatedAt: now,
  }

  const attempt: Attempt = {
    id: DEMO_ATTEMPT_ID,
    paperId: DEMO_PAPER_ID,
    questionIds: [...DEMO_QUESTION_IDS],
    answers: {
      [DEMO_QUESTION_IDS[0]]: { questionId: DEMO_QUESTION_IDS[0], raw: 'B', score: 0, correct: false, gradedBy: 'auto' },
      [DEMO_QUESTION_IDS[1]]: { questionId: DEMO_QUESTION_IDS[1], raw: 'T', score: 5, correct: true, gradedBy: 'auto' },
      [DEMO_QUESTION_IDS[2]]: { questionId: DEMO_QUESTION_IDS[2], raw: '7', score: 5, correct: true, gradedBy: 'auto' },
      [DEMO_QUESTION_IDS[3]]: { questionId: DEMO_QUESTION_IDS[3], raw: 'A', score: 0, correct: false, gradedBy: 'auto' },
      [DEMO_QUESTION_IDS[4]]: {
        questionId: DEMO_QUESTION_IDS[4],
        raw: '配方得 (x-2)^2-1，所以 x=2 时最小值为 -1。',
        score: 10,
        correct: true,
        gradedBy: 'manual',
        aiFeedback: '思路正确，配方过程完整。',
      },
    },
    startedAt: now - 2 * 3600 * 1000,
    submittedAt: now - 3600 * 1000,
    durationSec: 1500,
    status: 'graded',
    totalScore: 20,
    maxScore: 35,
    objectiveScore: 10,
    objectiveMaxScore: 20,
    objectiveCorrect: 2,
    objectiveTotal: 4,
    partialCount: 0,
    flaggedQuestionIds: [DEMO_QUESTION_IDS[3]],
  }

  const wrongItems: WrongItem[] = [
    {
      id: DEMO_WRONG_SINGLE_ID,
      questionId: DEMO_QUESTION_IDS[0],
      subject: '数学',
      myAnswer: 'B',
      reason: 'concept',
      note: '先看分母，不要凭图像猜定义域。',
      tags: ['定义域'],
      mastery: 0,
      reviewCount: 0,
      nextReviewAt: now,
      attemptId: DEMO_ATTEMPT_ID,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: DEMO_WRONG_CHOICE_ID,
      questionId: DEMO_QUESTION_IDS[3],
      subject: '数学',
      myAnswer: 'A',
      reason: 'careless',
      note: '多选题漏选 C：y=x 也是奇函数。',
      tags: ['奇偶性'],
      mastery: 1,
      reviewCount: 1,
      lastReviewedAt: now - 86400000,
      nextReviewAt: now + 2 * 86400000,
      attemptId: DEMO_ATTEMPT_ID,
      createdAt: now,
      updatedAt: now,
    },
  ]

  const notes: Note[] = [
    { id: DEMO_NOTE1_ID, title: '函数与导数复习（示例）', content: NOTE_FUNCTIONS, tags: ['数学', '函数'], pinned: true, wordCount: 180, createdAt: now, updatedAt: now },
    { id: DEMO_NOTE2_ID, title: '英语作文模板（示例）', content: NOTE_ENGLISH, tags: ['英语', '作文'], pinned: false, wordCount: 120, createdAt: now, updatedAt: now },
  ]

  const plans: PlanItem[] = [
    {
      id: DEMO_PLAN1_ID,
      title: '订正函数测验的 2 道错题',
      date: todayStr(),
      done: false,
      priority: 'high',
      subject: '数学',
      note: '先看解析，再自己重做一遍。',
      source: 'ai',
      createdAt: now,
      updatedAt: now,
    },
    {
      id: DEMO_PLAN2_ID,
      title: '背 20 个英语高频词',
      date: todayStr(),
      done: false,
      priority: 'normal',
      subject: '英语',
      source: 'user',
      createdAt: now,
      updatedAt: now,
    },
  ]

  const paperNode: VNode = {
    id: DEMO_PAPER_NODE_ID,
    scope: 'paperbag',
    parentId: mathPaperbag.id,
    kind: 'file',
    name: paper.title,
    mime: 'application/vnd.vdesk.paper+json',
    paperId: DEMO_PAPER_ID,
    createdAt: now,
    updatedAt: now,
    order: 1,
  }

  const quickNote: VNode = {
    id: DEMO_FILE_ID,
    scope: 'resource',
    parentId: ch3.id,
    kind: 'file',
    name: '函数速记.txt',
    mime: 'text/plain',
    size: 240,
    text: '函数速记\n1. 分式函数先看分母。\n2. 二次函数先配方再求顶点。\n3. 多选题漏选也有分，但错选不得分。\n',
    createdAt: now,
    updatedAt: now,
    order: 1,
  }

  await db.transaction(
    'rw',
    [db.nodes, db.papers, db.questions, db.attempts, db.wrongItems, db.notes, db.plans, db.kv],
    async () => {
      await db.nodes.put(quickNote)
      await db.nodes.put(paperNode)
      await db.questions.bulkPut(questions)
      await db.papers.put(paper)
      await db.attempts.put(attempt)
      await db.wrongItems.bulkPut(wrongItems)
      await db.notes.bulkPut(notes)
      await db.plans.bulkPut(plans)
      await db.kv.put({ key: DEMO_FLAG_KEY, value: now })
    },
  )

  const result: DemoLoadResult = {
    folders: 3,
    files: 2,
    papers: 1,
    questions: questions.length,
    attempts: 1,
    wrongItems: wrongItems.length,
    notes: notes.length,
    plans: plans.length,
  }

  // 示例数据写入后放进「最近打开」，桌面可直接跳转体验
  const { kvRepo } = await import('@/core/db/repos')
  try {
    await kvRepo.pushRecent({ type: 'paper', id: DEMO_PAPER_ID, title: paper.title })
    await kvRepo.pushRecent({ type: 'note', id: DEMO_NOTE1_ID, title: notes[0].title })
    await kvRepo.pushRecent({ type: 'resource', id: ch3.id, title: ch3.name })
  } catch {
    /* 最近打开失败不影响示例数据 */
  }

  return result
}

/** 移除示例数据（只删 demo-* 固定 id，用户数据不受影响） */
export async function clearDemoData(): Promise<void> {
  const nodeIds = [DEMO_FOLDER_ID, DEMO_FILE_ID, DEMO_PAPER_NODE_ID, 'demo-folder-math-paperbag', 'demo-folder-math-resource']
  await db.transaction(
    'rw',
    [db.nodes, db.papers, db.questions, db.attempts, db.wrongItems, db.notes, db.plans, db.kv],
    async () => {
      await db.nodes.bulkDelete(nodeIds)
      await db.papers.delete(DEMO_PAPER_ID)
      await db.questions.bulkDelete(DEMO_QUESTION_IDS)
      await db.attempts.delete(DEMO_ATTEMPT_ID)
      await db.wrongItems.bulkDelete([DEMO_WRONG_SINGLE_ID, DEMO_WRONG_CHOICE_ID])
      await db.notes.bulkDelete([DEMO_NOTE1_ID, DEMO_NOTE2_ID])
      await db.plans.bulkDelete([DEMO_PLAN1_ID, DEMO_PLAN2_ID])
      await db.kv.delete(DEMO_FLAG_KEY)
    },
  )

  // 清理「最近打开」里的示例条目，避免指向已删除的记录
  try {
    const { kvRepo } = await import('@/core/db/repos')
    const demoIds = new Set<string>([DEMO_PAPER_ID, DEMO_NOTE1_ID, DEMO_NOTE2_ID, DEMO_FOLDER_ID, 'demo-folder-math-resource'])
    const recents = await kvRepo.recent()
    await kvRepo.set(
      'recentOpened',
      recents.filter((item) => !demoIds.has(item.id)),
    )
  } catch {
    /* 最近打开清理失败不影响示例数据删除 */
  }
}
