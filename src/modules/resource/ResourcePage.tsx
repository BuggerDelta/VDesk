import { FolderOpen } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { FileExplorer } from '@/components/file/FileExplorer'

/**
 * M1 资料夹（D2 / D3）
 * 顶部为模块标题栏，主体复用 FileExplorer（与试卷袋共用）。
 */
export function ResourcePage() {
  // 全局搜索跳转：?folder=<目录 id>&focus=<文件 id> 用于定位到目标节点
  const [searchParams] = useSearchParams()
  const folderId = searchParams.get('folder')
  const focusId = searchParams.get('focus')

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-[52px] shrink-0 items-center gap-2 border-b border-line bg-paper px-4 md:gap-3 md:px-6">
        <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-accentsoft text-accent">
          <FolderOpen size={16} strokeWidth={1.8} />
        </div>
        <div className="flex min-w-0 items-baseline gap-2">
          <h1 className="text-[15px] font-semibold leading-none serif">资料夹</h1>
          <span className="truncate text-xs text-muted">全科资料 · 图片与文本 · 双击打开 / 右键更多</span>
        </div>
        <div className="flex-1" />
        <span className="hidden text-[11px] text-muted/70 lg:inline">
          支持拖拽上传、粘贴图片；删除后可撤销
        </span>
      </header>

      <FileExplorer
        scope="resource"
        initialFolderId={folderId}
        focusNodeId={focusId}
        className="min-h-0 flex-1"
      />
    </div>
  )
}
