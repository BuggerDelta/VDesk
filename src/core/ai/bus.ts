// 全局 AI 助手入口：桌面输入条 / 快捷键唤起 AI 页面并带一条待发送消息。
export interface AssistantOpenRequest {
  text?: string
}

type AssistantListener = (request: AssistantOpenRequest) => void

const listeners = new Set<AssistantListener>()
let pendingRequest: AssistantOpenRequest | null = null

export function subscribeAssistant(fn: AssistantListener): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

/** 记录待处理请求并广播（App 负责跳到 /assistant；页面负责实际发送） */
export function requestAssistant(text?: string): void {
  const request: AssistantOpenRequest = { text }
  pendingRequest = request
  for (const listener of Array.from(listeners)) {
    try {
      listener(request)
    } catch {
      // 单个监听器异常不影响其它监听器
    }
  }
}

/** 页面挂载时取走待处理请求（只消费一次，避免重复发送） */
export function consumeAssistantRequest(): AssistantOpenRequest | null {
  const request = pendingRequest
  pendingRequest = null
  return request
}
