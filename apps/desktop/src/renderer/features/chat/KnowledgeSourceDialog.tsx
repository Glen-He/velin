import { useEffect, useRef, useState } from 'react'
import { Button, ActionGroup } from '@velin/ui/Button.tsx'
import { CardDialog } from '../../components/CardDialog'
import type {
  KnowledgeChunkPage,
  KnowledgeSource,
} from '@velin/contracts/knowledge'
import { errorMessage } from '@velin/contracts/error-copy'

export function KnowledgeSourceDialog({
  accountId,
  source,
  onOpenKnowledgeDocument,
  onClose,
}: {
  accountId: string
  source: KnowledgeSource
  onOpenKnowledgeDocument?: (documentId: string) => void
  onClose: () => void
}) {
  const [page, setPage] = useState<KnowledgeChunkPage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(true)
  const [cursors, setCursors] = useState<Array<number | null>>([null])
  const [index, setIndex] = useState(0)
  const [targetIndex, setTargetIndex] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const generation = useRef(0)
  useEffect(() => {
    let active = true
    const version = ++generation.current
    void window.velin.knowledge
      .execute(accountId, {
        action: 'readSource',
        versionId: source.versionId,
        page: source.page,
        after: cursors[targetIndex] ?? null,
      })
      .then((result) => {
        if (result.action !== 'readSource')
          throw new Error('来源读取回执无效。')
        if (active && version === generation.current) {
          setIndex(targetIndex)
          setPage(result.source)
          setError(null)
          setPending(false)
        }
      })
      .catch((cause) => {
        if (active && version === generation.current) {
          setError(errorMessage(cause, '读取来源失败，请重试。'))
          setPending(false)
        }
      })
    return () => {
      active = false
    }
  }, [accountId, source.versionId, source.page, cursors, targetIndex, attempt])
  function change(next: number) {
    setPending(true)
    setError(null)
    setTargetIndex(next)
  }
  return (
    <CardDialog title="来源核对" width="list" onClose={onClose}>
      <div className="knowledge-source-reader" aria-busy={pending}>
        <p>
          {page?.name ?? source.name} · 版本 {page?.version ?? source.version}
          {source.page ? ` · 第 ${source.page} 页` : ''}
        </p>
        <p className="knowledge-source-meta">
          以下为已提取的原文文本。
          {(page?.extractionStatus ?? source.extractionStatus) !== 'complete'
            ? '当前版本未完整提取，请结合原始文件核对。'
            : ''}
        </p>
        {error ? (
          <div className="knowledge-feedback is-error" role="alert">
            <span>{error}</span>
            <Button
              variant="secondary"
              onClick={() => {
                setPending(true)
                setError(null)
                setAttempt((value) => value + 1)
              }}
            >
              重新读取
            </Button>
          </div>
        ) : null}
        <div className="knowledge-source-text">
          {!page && pending ? (
            <div className="memory-empty">
              <p role="status">正在读取来源…</p>
            </div>
          ) : null}
          {page?.chunks.map((chunk) => (
            <section key={chunk.position}>
              <p className="knowledge-source-meta">
                {chunk.page ? `第 ${chunk.page} 页 · ` : ''}片段{' '}
                {chunk.position + 1}
              </p>
              <div className="knowledge-source-content">{chunk.content}</div>
            </section>
          ))}
          {page && !pending && page.chunks.length === 0 ? (
            <div className="memory-empty">
              <p>没有对应页的已提取文本</p>
            </div>
          ) : null}
        </div>
        <ActionGroup>
          {index > 0 ? (
            <Button
              variant="secondary"
              disabled={pending || !!error}
              onClick={() => change(index - 1)}
            >
              上一页
            </Button>
          ) : null}
          {page?.next !== null && page ? (
            <Button
              variant="secondary"
              disabled={pending || !!error}
              onClick={() => {
                const next = page.next
                if (next === null) return
                setCursors((previous) => [
                  ...previous.slice(0, index + 1),
                  next,
                ])
                change(index + 1)
              }}
            >
              下一页
            </Button>
          ) : null}
          {onOpenKnowledgeDocument ? (
            <Button
              variant="secondary"
              onClick={() => {
                onClose()
                onOpenKnowledgeDocument(source.documentId)
              }}
            >
              打开原文
            </Button>
          ) : null}
          <Button variant="outline" onClick={onClose}>
            关闭
          </Button>
        </ActionGroup>
      </div>
    </CardDialog>
  )
}
