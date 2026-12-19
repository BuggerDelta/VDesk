import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { FilePlus2, FileText, FileUp } from 'lucide-react'
import { FileExplorer } from '@/components/file/FileExplorer'
import { toast } from '@/core/store/toast'
import { paperService } from '@/core/papers'
import { papersRepo, settingsRepo } from '@/core/db/repos'
import { ImportPaperDialog } from '@/components/paper/ImportPaperDialog'
import { NewPaperDialog, type NewPaperInput } from './NewPaperDialog'

/** M2 试卷袋：复用资料夹文件树，试卷节点双击进入编辑页 */
export function PaperPage() {
  const navigate = useNavigate()
  const [dialog, setDialog] = useState<{
    open: boolean
    folderId: string | null
    folderName: string
  }>({ open: false, folderId: null, folderName: '' })
  const [importOpen, setImportOpen] = useState(false)

  const subjects = useLiveQuery(async () => (await settingsRepo.get()).subjects, []) ?? []
  const paperCount = useLiveQuery(async () => (await papersRepo.list()).length, []) ?? 0

  async function handleCreate(input: NewPaperInput) {
    try {
      const { paper } = await paperService.createPaper({ ...input, folderId: dialog.folderId })
      setDialog((current) => ({ ...current, open: false }))
      toast.success(`已创建「${paper.title}」`)
      navigate(`/paper/${paper.id}`)
    } catch (error) {
      toast.error('创建试卷失败：' + (error instanceof Error ? error.message : String(error)))
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-[52px] shrink-0 items-center gap-2 border-b border-line bg-paper px-4 md:gap-3 md:px-6">
        <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-accentsoft text-accent">
          <FileText size={16} strokeWidth={1.8} />
        </div>
        <div className="flex min-w-0 items-baseline gap-2">
          <h1 className="text-[15px] font-semibold leading-none serif">试卷袋</h1>
          <span className="truncate text-xs text-muted">
            全科试卷与作业 · 共 {paperCount} 份 · 双击试卷进入编辑
          </span>
        </div>
        <div className="flex-1" />
        <button
          type="button"
          onClick={() => setImportOpen(true)}
          aria-label="导入试卷"
          title="从 .vdesk-paper.json 导入试卷"
          className="flex items-center gap-1.5 rounded-ctrl border border-line bg-surface px-3 py-1.5 text-[13px] text-ink transition hover:border-accent hover:text-accent focus-ring"
        >
          <FileUp size={15} />
          导入试卷
        </button>
        <span className="hidden text-[11px] text-muted/70 xl:inline">
          在工具栏「新建试卷」中创建；双击试卷进入编辑
        </span>
      </header>

      <FileExplorer
        scope="paperbag"
        can={{ newText: false, upload: false, paste: false }}
        actions={[
          {
            label: '新建试卷',
            icon: FilePlus2,
            onClick: ({ folderId, folderName }) => {
              setDialog({ open: true, folderId, folderName })
            },
          },
        ]}
        onOpenFile={(node) => {
          if (node.paperId) {
            navigate(`/paper/${node.paperId}`)
            return true
          }
          return false
        }}
        className="min-h-0 flex-1"
      />

      <NewPaperDialog
        open={dialog.open}
        subjects={subjects.length > 0 ? subjects : ['语文', '数学', '英语']}
        folderName={dialog.folderName}
        onClose={() => setDialog((current) => ({ ...current, open: false }))}
        onCreate={handleCreate}
      />

      <ImportPaperDialog
        open={importOpen}
        folderId={null}
        onClose={() => setImportOpen(false)}
        onImported={(paperId) => navigate(`/paper/${paperId}`)}
      />
    </div>
  )
}
