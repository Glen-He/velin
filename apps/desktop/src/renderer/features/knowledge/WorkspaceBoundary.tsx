import { Component } from 'react'
import type { ReactNode } from 'react'
import { Button } from '@velin/ui/Button.tsx'

// 工作区渲染故障隔离，避免单个功能异常清空整个桌面。
export class WorkspaceBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (
      <section className="knowledge-load-error" role="alert">
        <h2>知识库未能加载</h2>
        <p>请确认本地服务正常后重新加载窗口。</p>
        <Button onClick={() => window.location.reload()}>重新加载</Button>
      </section>
    ) : (
      this.props.children
    )
  }
}
