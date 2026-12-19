// 复习模式开关的轻量共享状态：全屏复习打开时，右侧详情被覆盖层遮住，
// 这里让详情临时不可见/不可访问，避免同名 aria-label（掌握度按钮等）在页面上重复命中。
type Listener = () => void

let openCount = 0
const listeners = new Set<Listener>()

export function subscribeReviewMode(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function isReviewModeOpen(): boolean {
  return openCount > 0
}

/** 仅供 WrongReviewMode 在打开/关闭时调用 */
export function setReviewModeOpen(open: boolean): void {
  openCount = Math.max(0, openCount + (open ? 1 : -1))
  for (const listener of listeners) listener()
}
