import { useState } from 'react'
import type { KnowledgeSource } from '@velin/contracts/knowledge'
import { KnowledgeSourceDialog } from './KnowledgeSourceDialog'

export function KnowledgeReference({
  source,
  index,
  accountId,
  onOpenKnowledgeDocument,
}: {
  source: KnowledgeSource
  index: number
  accountId: string | null
  onOpenKnowledgeDocument?: (documentId: string) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <p>
        公司{index + 1} · {source.name} · 版本 {source.version}
        {source.page ? ` · 第${source.page}页` : ''}
      </p>
      {source.extractionStatus !== 'complete' ? (
        <p>该版本仅能确认已提取内容，不能视为已核对全文。</p>
      ) : null}
      <blockquote>{source.excerpt}</blockquote>
      <button
        type="button"
        className="message-source-link"
        disabled={!accountId}
        onClick={() => setOpen(true)}
      >
        核对原文
      </button>
      {open && accountId ? (
        <KnowledgeSourceDialog
          key={`${accountId}:${source.versionId}:${source.page}`}
          accountId={accountId}
          source={source}
          onOpenKnowledgeDocument={onOpenKnowledgeDocument}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  )
}
