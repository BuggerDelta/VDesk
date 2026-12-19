import { db } from './schema'
import { DEFAULT_SETTINGS, SUBJECTS } from './repos'
import { nodesRepo } from './repos/nodes'
import { purgeExpiredTrash } from '@/core/fs'
import { nanoid } from 'nanoid'
import { plansRepo, notesRepo } from './repos'
import { todayStr } from '@/core/utils/date'

export async function initApp(): Promise<void> {
  const settings = await db.settings.get('app')
  if (!settings) {
    await db.settings.put({ key: 'app', value: DEFAULT_SETTINGS })
  }

  for (const scope of ['resource', 'paperbag'] as const) {
    const root = await nodesRepo.ensureRoot(scope)
    const children = await db.nodes.where('parentId').equals(root.id).count()
    if (children === 0) {
      for (const s of SUBJECTS) {
        await nodesRepo.createFolder(scope, root.id, s)
      }
    }
  }

  const seeded = await db.kv.get('seeded')
  if (!seeded) {
    const now = Date.now()
    await notesRepo.create({
      title: '欢迎来到 V书桌',
      content: '[h1]欢迎[/h1]\n这是你的第一张书桌。用 [b]BBCode[/b] 记录与整理内容。\n[quote]资料、试卷、错题、笔记，都在这张桌子上。[/quote]',
      tags: ['入门'],
    })
    await plansRepo.add({ title: '整理本周的数学资料', date: todayStr(), priority: 'high', source: 'user' })
    await plansRepo.add({ title: '复习错题本里未掌握的题', date: todayStr(), priority: 'normal', source: 'user' })
    await db.kv.put({ key: 'seeded', value: true })
    void now
  }

  await db.kv.put({ key: 'schemaVersion', value: 1 })

  // R13：30 天自动清理回收站，放到后台跑，不拖慢首屏
  void purgeExpiredTrash(30).catch(() => {
    /* 清理失败忽略 */
  })
}

export async function resetDemo(): Promise<void> {
  await db.delete()
  await db.open()
  await initApp()
}

export const _uid = () => nanoid()
