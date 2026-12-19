import { Component, type ErrorInfo, type ReactNode } from 'react'
import { CrashFallback } from './CrashFallback'

interface Props {
  children: ReactNode
}

interface State {
  error: unknown
}

/** 应用级错误边界：任意未捕获渲染错误都落到兜底页，而不是白屏 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: unknown): State {
    return { error }
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('未捕获的应用错误', error, info)
  }

  render() {
    if (this.state.error) return <CrashFallback error={this.state.error} />
    return this.props.children
  }
}
