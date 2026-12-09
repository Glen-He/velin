import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../../../src/renderer/index.css'
import App from '../../../src/renderer/App'
import { verifyPageModel } from './model-verification'
void verifyPageModel()

// 挂载真实 App，覆盖侧栏堆栈、全局标题栏、预览入口及区域间的命中关系。
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

import { KnowledgeReference } from '../../../src/renderer/features/chat/KnowledgeReference'
declare global {
  interface Window {
    mountKnowledgeReference: () => void
    unmountKnowledgeReference: () => void
  }
}
window.mountKnowledgeReference = () => {
  const host = document.createElement('div')
  host.id = 'knowledge-reference-fixture'
  host.style.cssText =
    'position:fixed;right:24px;bottom:24px;z-index:1000;background:var(--color-canvas)'
  document.body.append(host)
  const root = createRoot(host)
  root.render(
    <KnowledgeReference
      accountId="native-fixture"
      index={0}
      source={{
        documentId: '42aa9f43-f61e-49f4-92aa-a87bb566b68b',
        versionId: '42aa9f43-f61e-49f4-92aa-a87bb566b68c',
        chunkId: '42aa9f43-f61e-49f4-92aa-a87bb566b68d',
        name: '公司制度.pdf',
        version: 1,
        page: null,
        extractionStatus: 'complete',
        excerpt: '来源核对',
      }}
    />,
  )
  window.unmountKnowledgeReference = () => {
    root.unmount()
    host.remove()
  }
}
