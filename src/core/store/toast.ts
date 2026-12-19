import { create } from 'zustand'
import { nanoid } from 'nanoid'

export type ToastKind = 'info' | 'success' | 'error'

export interface ToastAction {
  label: string
  onClick: () => void | Promise<void>
  /** 点击后是否自动关闭，默认 true */
  closeOnClick?: boolean
}

export interface ToastItem {
  id: string
  message: string
  kind: ToastKind
  duration: number
  action?: ToastAction
}

interface ToastState {
  items: ToastItem[]
  push: (message: string, opts?: Partial<Omit<ToastItem, 'id' | 'message'>>) => string
  dismiss: (id: string) => void
}

export const useToastStore = create<ToastState>((set, get) => ({
  items: [],
  push(message, opts) {
    const id = nanoid()
    const item: ToastItem = {
      id,
      message,
      kind: opts?.kind ?? 'info',
      duration: opts?.duration ?? 3200,
      action: opts?.action,
    }
    set((s) => ({ items: [...s.items.slice(-3), item] }))
    if (item.duration > 0) {
      window.setTimeout(() => get().dismiss(id), item.duration)
    }
    return id
  },
  dismiss(id) {
    set((s) => ({ items: s.items.filter((t) => t.id !== id) }))
  },
}))

function show(kind: ToastKind, message: string, opts?: Partial<Omit<ToastItem, 'id' | 'message'>>) {
  const duration = opts?.duration ?? (opts?.action ? 6000 : 3200)
  return useToastStore.getState().push(message, { ...opts, kind, duration })
}

/** 轻提示快捷键；`action` 用于「删除后可撤销」这类操作 */
export const toast = {
  info: (message: string, opts?: Partial<Omit<ToastItem, 'id' | 'message'>>) => show('info', message, opts),
  success: (message: string, opts?: Partial<Omit<ToastItem, 'id' | 'message'>>) => show('success', message, opts),
  error: (message: string, opts?: Partial<Omit<ToastItem, 'id' | 'message'>>) => show('error', message, opts),
  dismiss: (id: string) => useToastStore.getState().dismiss(id),
}
