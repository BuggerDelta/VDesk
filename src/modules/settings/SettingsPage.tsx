// 设置页（D8）：AI 模型配置 + 测试连接；数据与备份（D10）导出 / 导入；外观与主题（D11）。
// 0.3.3 起 AI 区块改为多模型列表管理，具体交互见 ./AiModelsSection.tsx。
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { CalendarDays, Cpu, Database, Download, History, Loader2, PackageOpen, Palette, RotateCcw, ShieldCheck, Upload, type LucideIcon } from 'lucide-react'
import clsx from 'clsx'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { listUndoableOps, undoOpLog, undoOpLogs } from '@/core/ai/undo'
import { kvRepo, oplogRepo } from '@/core/db/repos'
import { clearDemoData, getDemoStatus, loadDemoData } from '@/core/demo'
import {
  exportBackup,
  formatBackupTime,
  formatBytes,
  getBackupStats,
  importBackup,
  parseBackupFile,
  type BackupFormat,
  type BackupStats,
  type ParsedBackup,
} from '@/core/export/backup'
import { toast } from '@/core/store/toast'
import { AiModelsSection } from './AiModelsSection'
import { BuiltinModelsSection } from './BuiltinModelsSection'
import { TaskModelsSection } from './TaskModelsSection'
import { AiPermissionSection } from './AiPermissionSection'
import { AppearanceSection } from './AppearanceSection'
import { StudySettingsSection } from './StudySettingsSection'
import type { OpLog } from '@/core/types'

interface OperationLogSectionProps {
  refreshKey: number
}

/** 操作日志：AI / 用户的写操作记录，可逐条或批量撤销（docs/04 §5） */
function OperationLogSection({ refreshKey }: OperationLogSectionProps) {
  const [rows, setRows] = useState<OpLog[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    try {
      setRows(await oplogRepo.list(30))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh, refreshKey])

  async function handleUndo(id: string) {
    setBusy(true)
    try {
      const outcome = await undoOpLog(id)
      if (outcome.ok) toast.success(outcome.message)
      else toast.error(outcome.message)
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  async function handleUndoAll() {
    const ids = rows.filter((row) => row.undoable && !row.undone).map((row) => row.id)
    if (ids.length === 0) {
      toast.info('没有可撤销的操作')
      return
    }
    setBusy(true)
    try {
      const outcome = await undoOpLogs(ids)
      if (outcome.ok) toast.success(outcome.message)
      else toast.error(outcome.message)
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const undoableCount = rows.filter((row) => row.undoable && !row.undone).length

  return (
    <section data-oplog-list className="card-surface overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3.5 md:px-5">
        <History size={16} className="text-accent" />
        <h2 className="text-sm font-medium">操作日志</h2>
        <span className="ml-auto text-[11px] text-muted">可撤销 {undoableCount} 项 · 最近 30 条</span>
        <button
          type="button"
          onClick={() => void handleUndoAll()}
          disabled={busy || undoableCount === 0}
          aria-label="撤销全部可撤销操作"
          className="flex items-center gap-1 rounded-ctrl border border-line bg-surface px-2.5 py-1 text-[11px] text-ink transition hover:border-accent hover:text-accent disabled:opacity-40 focus-ring"
        >
          <RotateCcw size={12} />
          全部撤销
        </button>
      </div>
      {loading ? (
        <p className="px-5 py-4 text-xs text-muted">正在读取操作日志…</p>
      ) : rows.length === 0 ? (
        <p className="px-5 py-4 text-xs text-muted">还没有操作记录。助手写入数据后会出现在这里，可随时撤销。</p>
      ) : (
        <ul className="max-h-72 divide-y divide-line overflow-auto">
          {rows.map((row) => (
            <li
              key={row.id}
              data-oplog-item
              data-oplog-id={row.id}
              data-oplog-tool={row.tool}
              data-oplog-undone={row.undone ? '1' : '0'}
              className="flex items-center gap-2 px-4 py-2.5 text-xs md:px-5"
            >
              <span className="w-24 shrink-0 tabular-nums text-muted">
                {new Date(row.ts).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
              </span>
              <span className="min-w-0 flex-1 truncate text-ink">{row.summary || row.tool}</span>
              <span
                className={clsx(
                  'shrink-0 rounded px-1.5 py-0.5 text-[10px]',
                  row.undone ? 'bg-paper text-muted' : 'bg-accentsoft text-accent',
                )}
              >
                {row.undone ? '已撤销' : row.tool}
              </span>
              {row.undoable && !row.undone && (
                <button
                  type="button"
                  onClick={() => void handleUndo(row.id)}
                  disabled={busy}
                  aria-label="撤销"
                  className="shrink-0 rounded-ctrl border border-line bg-surface px-2 py-0.5 text-[11px] text-ink transition hover:border-accent hover:text-accent disabled:opacity-40 focus-ring"
                >
                  撤销
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/* ------------------------------ 数据与备份（D10） ------------------------------ */

/** kv 里记录上次导出时间的 key，与 core/export/backup.ts 保持一致 */
const LAST_EXPORT_KEY = 'backup.lastExportAt'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 数据与备份：全量导出（ZIP / JSON）与导入（覆盖 / 合并）。
 * 具体的序列化、校验与落库逻辑都在 core/export/backup.ts，这里只负责交互与二次确认。
 */
export function BackupSection() {
  const [stats, setStats] = useState<BackupStats | null>(null)
  const [statsLoading, setStatsLoading] = useState(true)
  const [lastExportAt, setLastExportAt] = useState<number | null>(null)
  const [exporting, setExporting] = useState<BackupFormat | null>(null)
  const [parsing, setParsing] = useState(false)
  const [importing, setImporting] = useState(false)
  /** 已解析、等待用户确认的备份（null 表示没有待确认的导入） */
  const [pending, setPending] = useState<ParsedBackup | null>(null)
  /** 导入模式：默认覆盖，勾选后改为合并 */
  const [mergeMode, setMergeMode] = useState(false)
  /** 示例数据（D14）：是否已载入 / 载入中 */
  const [demoLoaded, setDemoLoaded] = useState(false)
  const [demoLoading, setDemoLoading] = useState(false)
  const [demoClearOpen, setDemoClearOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const refreshStats = useCallback(async () => {
    try {
      setStats(await getBackupStats())
    } catch {
      toast.error('读取本机数据统计失败')
    } finally {
      setStatsLoading(false)
    }
  }, [])

  const loadLastExport = useCallback(async () => {
    try {
      const value = await kvRepo.get<unknown>(LAST_EXPORT_KEY, null)
      setLastExportAt(typeof value === 'number' ? value : null)
    } catch {
      // 首次运行 kv 里还没有这个 key，忽略即可
    }
  }, [])

  useEffect(() => {
    void refreshStats()
    void loadLastExport()
    void getDemoStatus()
      .then((status) => setDemoLoaded(status.loaded))
      .catch(() => setDemoLoaded(false))
  }, [refreshStats, loadLastExport])

  const busy = exporting !== null || parsing || importing || pending !== null || demoLoading

  async function handleClearDemo() {
    try {
      await clearDemoData()
      setDemoLoaded(false)
      setDemoClearOpen(false)
      await refreshStats()
      toast.success('示例数据已清除（只删除了示例记录，其他数据未受影响）')
    } catch (error) {
      toast.error('清除示例数据失败：' + errorMessage(error))
    }
  }

  async function handleLoadDemo() {
    if (busy || demoLoaded) return
    setDemoLoading(true)
    try {
      const result = await loadDemoData()
      setDemoLoaded(true)
      await refreshStats()
      toast.success(
        '示例数据已载入：试卷 ' + result.papers + ' 份 · 题目 ' + result.questions +
          ' 道 · 错题 ' + result.wrongItems + ' 道 · 笔记 ' + result.notes + ' 条 · 计划 ' + result.plans + ' 项',
      )
    } catch (error) {
      toast.error('载入示例数据失败：' + errorMessage(error))
    } finally {
      setDemoLoading(false)
    }
  }

  async function handleExport(format: BackupFormat) {
    if (busy) return
    setExporting(format)
    try {
      const result = await exportBackup(format)
      setLastExportAt(Date.now())
      void refreshStats()
      toast.success('备份已导出：' + result.fileName)
    } catch (error) {
      toast.error('导出失败：' + errorMessage(error))
    } finally {
      setExporting(null)
    }
  }

  async function handlePickFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    // 清空 value，允许连续选择同一个文件
    event.target.value = ''
    if (!file) return
    setParsing(true)
    try {
      const parsed = await parseBackupFile(file)
      setMergeMode(false)
      setPending(parsed)
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setParsing(false)
    }
  }

  async function handleImport() {
    if (!pending || importing) return
    setImporting(true)
    try {
      const result = await importBackup(pending, mergeMode ? 'merge' : 'replace')
      const written =
        Object.values(result.counts).reduce((total, value) => total + value, 0) + result.blobs
      const skippedText = result.skipped > 0 ? '，跳过本机已有的 ' + result.skipped + ' 条' : ''
      toast.success(
        (result.mode === 'merge' ? '合并导入完成' : '覆盖导入完成') +
          '：写入 ' + written + ' 条数据' + skippedText,
      )
      setPending(null)
      // 先让 toast 展示，再刷新页面让各模块重新读取 IndexedDB
      window.setTimeout(() => window.location.reload(), 800)
    } catch (error) {
      setImporting(false)
      toast.error('导入失败：' + errorMessage(error))
    }
  }

  return (
    <section className="card-surface mb-5 px-5 py-4" data-backup-section="main">
      <div className="flex items-center gap-1.5">
        <Database size={15} className="text-muted" />
        <h2 className="text-sm font-medium">数据与备份</h2>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-muted">
        全部数据保存在本机浏览器 IndexedDB 中（清理浏览器数据会一并删除），建议定期导出备份。
      </p>

      <p
        className="mt-3 text-xs leading-relaxed text-muted"
        data-backup-stats={statsLoading ? 'loading' : 'ready'}
      >
        {statsLoading || !stats
          ? '统计中…'
          : '资料文件 ' + stats.fileCount +
            ' · 试卷 ' + stats.counts.papers +
            ' · 题目 ' + stats.counts.questions +
            ' · 错题 ' + stats.counts.wrongItems +
            ' · 笔记 ' + stats.counts.notes +
            ' · 附件 ' + stats.counts.blobs + ' 个（占用 ' + formatBytes(stats.blobBytes) + '）'}
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void handleExport('zip')}
          disabled={busy}
          aria-label="导出 ZIP 备份"
          className="flex items-center gap-1.5 rounded-ctrl bg-accent px-3.5 py-1.5 text-sm text-white transition hover:brightness-105 disabled:opacity-50 focus-ring"
        >
          {exporting === 'zip' ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
          导出 ZIP（推荐）
        </button>
        <button
          type="button"
          onClick={() => void handleExport('json')}
          disabled={busy}
          aria-label="导出 JSON 备份"
          className="flex items-center gap-1.5 rounded-ctrl border border-line bg-surface px-3.5 py-1.5 text-sm text-ink transition hover:bg-paper disabled:opacity-50 focus-ring"
        >
          {exporting === 'json' ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
          导出 JSON
        </button>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={busy}
          aria-label="导入备份"
          className="flex items-center gap-1.5 rounded-ctrl border border-line bg-surface px-3.5 py-1.5 text-sm text-ink transition hover:bg-paper disabled:opacity-50 focus-ring"
        >
          {parsing ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}
          {parsing ? '解析中…' : '导入备份…'}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          className="hidden"
          accept=".json,.zip,.vdesk.json,application/json,application/zip"
          onChange={(event) => void handlePickFile(event)}
          data-backup-file-input="hidden"
        />
      </div>

      <p className="mt-2 text-[11px] text-muted" data-backup-last-export={lastExportAt ? 'set' : 'none'}>
        {lastExportAt ? '上次备份：' + formatBackupTime(lastExportAt) : '尚未备份'}
      </p>

      <div className="mt-3 border-t border-line pt-3" data-demo-section="settings">
        <p className="text-xs leading-relaxed text-muted">
          想先看看效果？可以载入一套示例数据（数学资料 / 5 题试卷与作答 / 2 道错题 / 2 条 BBCode 笔记 / 今日计划）。
          只新增示例记录，不会覆盖你已有的内容。
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleLoadDemo()}
            disabled={busy || demoLoaded}
            aria-label="载入示例数据"
            data-demo-load="settings"
            className="flex items-center gap-1.5 rounded-ctrl border border-accent/40 bg-accentsoft px-3.5 py-1.5 text-sm text-accent transition hover:brightness-105 disabled:opacity-50 focus-ring"
          >
            {demoLoading ? <Loader2 size={15} className="animate-spin" /> : <PackageOpen size={15} />}
            {demoLoading ? '载入中…' : demoLoaded ? '示例数据已载入' : '载入示例数据'}
          </button>
          {demoLoaded && (
            <button
              type="button"
              onClick={() => setDemoClearOpen(true)}
              data-demo-clear="settings"
              aria-label="清除示例数据"
              className="rounded-ctrl border border-line bg-surface px-3 py-1.5 text-xs text-muted transition hover:text-danger focus-ring"
            >
              清除示例数据
            </button>
          )}
          <span className="text-[11px] text-muted" data-demo-state={demoLoaded ? 'loaded' : 'none'}>
            {demoLoaded ? '已载入，可到桌面或各模块查看' : '尚未载入示例数据'}
          </span>
        </div>
      </div>

      <ConfirmDialog
        open={demoClearOpen}
        title="清除示例数据"
        confirmLabel="清除示例数据"
        onCancel={() => setDemoClearOpen(false)}
        onConfirm={() => void handleClearDemo()}
      >
        <p className="text-xs leading-relaxed text-muted">
          将删除示例资料夹、示例试卷与作答记录、示例错题、示例笔记和示例计划。
          <br />
          你自己创建的记录不会被删除。
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={pending !== null}
        title="导入备份"
        danger={!mergeMode}
        confirmLabel={mergeMode ? '合并导入' : '覆盖导入'}
        onCancel={() => {
          if (!importing) setPending(null)
        }}
        onConfirm={() => void handleImport()}
      >
        {pending && (
          <div className="space-y-3 text-xs leading-relaxed">
            <p
              className="rounded-ctrl border border-line bg-paper px-3 py-2 text-muted"
              data-backup-import-summary="on"
            >
              备份文件：{pending.fileName}
              <br />
              导出于 {formatBackupTime(pending.exportedAt)} · v{pending.version} · {pending.format.toUpperCase()}
              <br />
              资料文件 {pending.fileCount} · 试卷 {pending.counts.papers} · 题目 {pending.counts.questions} · 错题{' '}
              {pending.counts.wrongItems} · 笔记 {pending.counts.notes} · 附件 {pending.counts.blobs} 个
            </p>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={mergeMode}
                disabled={importing}
                onChange={(event) => setMergeMode(event.target.checked)}
                aria-label="合并模式"
                data-backup-merge-mode={mergeMode ? 'on' : 'off'}
                className="mt-0.5 h-4 w-4 accent-[color:var(--accent)]"
              />
              <span className="text-muted">
                <span className="font-medium text-ink">合并模式</span>
                ：只补充本机不存在的记录，保留现有数据与 API Key；不勾选则覆盖本机全部数据。
              </span>
            </label>
            {!mergeMode && (
              <div
                className="rounded-ctrl border border-line bg-paper px-3 py-2 text-muted"
                data-backup-replace-compare="on"
              >
                <span className="text-danger">覆盖后本机现有数据将被删除。</span>
                <br />
                本机现有：资料文件 {stats?.fileCount ?? 0} · 试卷 {stats?.counts.papers ?? 0} · 题目{' '}
                {stats?.counts.questions ?? 0} · 错题 {stats?.counts.wrongItems ?? 0} · 笔记{' '}
                {stats?.counts.notes ?? 0} · 附件 {stats?.counts.blobs ?? 0} 个
                <br />
                备份文件：资料文件 {pending.fileCount} · 试卷 {pending.counts.papers} · 题目{' '}
                {pending.counts.questions} · 错题 {pending.counts.wrongItems} · 笔记 {pending.counts.notes} · 附件{' '}
                {pending.counts.blobs} 个
              </div>
            )}
          </div>
        )}
      </ConfirmDialog>
    </section>
  )
}

type SettingsTab = 'model' | 'permission' | 'study' | 'logs' | 'backup' | 'appearance'

const SETTINGS_TABS: Array<{ tab: SettingsTab; label: string; icon: LucideIcon }> = [
  { tab: 'model', label: 'AI 模型', icon: Cpu },
  { tab: 'permission', label: '权限与工具包', icon: ShieldCheck },
  { tab: 'study', label: '学习规划', icon: CalendarDays },
  { tab: 'logs', label: '操作日志', icon: History },
  { tab: 'backup', label: '数据与备份', icon: Database },
  { tab: 'appearance', label: '外观与偏好', icon: Palette },
]

export function SettingsPage() {
  // 操作日志刷新 key：模型 / 设置保存后让日志区块重新读取（保持原行为）
  const [logRefreshKey, setLogRefreshKey] = useState(0)
  const [searchParams, setSearchParams] = useSearchParams()
  const tabParam = searchParams.get('tab')
  const sectionParam = searchParams.get('section') ?? ''
  const urlTab: SettingsTab | null = SETTINGS_TABS.some((item) => item.tab === tabParam) ? (tabParam as SettingsTab) : null
  const [tab, setTab] = useState<SettingsTab>(urlTab ?? 'model')

  // 外部链接 / 计划页跳转：/settings?tab=study&section=study-fixed 同步页签
  useEffect(() => {
    if (urlTab && urlTab !== tab) {
      setTab(urlTab)
      setLogRefreshKey((key) => key + 1)
    } else if (!urlTab && tab !== 'model') {
      setTab('model')
      setLogRefreshKey((key) => key + 1)
    }
  }, [urlTab, tab])

  // 跳转到对应设置区块（等待目标页签渲染完成后滚动）
  useEffect(() => {
    if (!sectionParam) return
    const timer = window.setTimeout(() => {
      const el = document.getElementById('settings-' + sectionParam) ?? document.getElementById(sectionParam)
      el?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    }, 140)
    return () => window.clearTimeout(timer)
  }, [tab, sectionParam])

  const selectTab = useCallback((next: SettingsTab) => {
    setTab(next)
    setSearchParams({ tab: next }, { replace: true })
  }, [setSearchParams])

  return (
    <div data-ai-settings className="mx-auto max-w-[860px] px-4 py-5 md:px-8 md:py-8">
      <header className="mb-6">
        <h1 className="text-[22px] font-semibold serif">设置</h1>
        <p className="mt-1 text-sm text-muted">按分类整理：AI 模型、权限、学习规划、操作日志、数据备份与外观。API Key 只保存在本机浏览器中。</p>
      </header>

      <div role="tablist" aria-label="设置分类" data-settings-tabs className="mb-5 flex flex-wrap gap-1.5 rounded-card border border-line bg-surface p-1.5 shadow-sm">
        {SETTINGS_TABS.map((item) => {
          const Icon = item.icon
          const active = tab === item.tab
          return (
            <button
              key={item.tab}
              type="button"
              role="tab"
              id={'settings-tab-' + item.tab}
              aria-selected={active}
              aria-controls={'settings-panel-' + item.tab}
              data-settings-tab={item.tab}
              onClick={() => selectTab(item.tab)}
              className={clsx(
                'inline-flex items-center gap-1.5 rounded-ctrl px-3 py-1.5 text-sm transition focus-ring',
                active ? 'bg-accentsoft font-medium text-accent' : 'text-muted hover:bg-paper hover:text-ink',
              )}
            >
              <Icon size={15} /> {item.label}
            </button>
          )
        })}
      </div>

      <div role="tabpanel" id={'settings-panel-' + tab} aria-labelledby={'settings-tab-' + tab} data-settings-panel={tab} className="min-w-0">
        {tab === 'model' && (
          <>
            <AiModelsSection onSaved={() => setLogRefreshKey((key) => key + 1)} />
            <TaskModelsSection onSaved={() => setLogRefreshKey((key) => key + 1)} />
            <BuiltinModelsSection />
          </>
        )}
        {tab === 'permission' && <AiPermissionSection />}
        {tab === 'study' && <StudySettingsSection />}
        {tab === 'logs' && <OperationLogSection refreshKey={logRefreshKey} />}
        {tab === 'backup' && <BackupSection />}
        {tab === 'appearance' && <AppearanceSection />}
      </div>
    </div>
  )
}
