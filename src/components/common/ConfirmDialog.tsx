import type { ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Modal } from './Modal'

export interface ConfirmDialogProps {
  open: boolean
  title: string
  message?: ReactNode
  /** 影响清单等附加内容 */
  children?: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  onConfirm: () => void | Promise<void>
  onCancel: () => void
}

/** 二次确认：默认焦点在「取消」，危险操作使用红色按钮 */
export function ConfirmDialog(props: ConfirmDialogProps) {
  const {
    open, title, message, children, confirmLabel = '确认', cancelLabel = '取消', danger = false, onConfirm, onCancel,
  } = props

  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      description={message}
      width={460}
      footer={
        <>
          <button
            type="button"
            autoFocus
            onClick={onCancel}
            className="rounded-ctrl border border-line bg-surface px-3.5 py-1.5 text-sm transition hover:bg-paper focus-ring"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            data-confirm-ok
            onClick={() => void onConfirm()}
            className={
              'rounded-ctrl px-3.5 py-1.5 text-sm text-white transition focus-ring ' +
              (danger ? 'bg-danger hover:brightness-105' : 'bg-accent hover:brightness-105')
            }
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      {(message || children) && (
        <div className="px-5 py-4 text-sm leading-relaxed text-ink">
          {danger && (
            <div className="mb-2 flex items-center gap-2 text-danger">
              <AlertTriangle size={16} />
              <span className="text-xs">此操作不可撤销</span>
            </div>
          )}
          {children}
        </div>
      )}
    </Modal>
  )
}
