import type { WorkspaceNote } from '@velin/contracts/knowledge-workspace'
export function FilePreview({
  note,
}: {
  note: Extract<WorkspaceNote, { format: 'text' }>
}) {
  return (
    <section className="knowledge-note" aria-label="文件文本预览">
      <p className="knowledge-feedback">
        提取文本预览，最多显示 10 万字，不包含原文件版式。
      </p>
      <article className="knowledge-paper knowledge-file-preview">
        <h1>{note.document.title}</h1>
        {note.content ? (
          <div>{note.content}</div>
        ) : (
          <p>此文件没有可预览的文本。</p>
        )}
      </article>
    </section>
  )
}
