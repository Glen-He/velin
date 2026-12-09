import { useEffect, useRef, useState } from 'react'
import { Button, ActionGroup } from '@velin/ui/Button.tsx'
import { Select } from '@velin/ui/Select.tsx'
import { errorMessage } from '@velin/contracts/error-copy'
import type {
  WorkspaceCommand,
  WorkspaceDocument,
  WorkspaceResult,
} from '@velin/contracts/knowledge-workspace'
import { CardDialog } from '../../components/CardDialog'
import { documentPath } from './tree'
export function MovePageDialog({
  entry,
  execute,
  onMoved,
  onClose,
}: {
  entry: WorkspaceDocument
  execute: (command: WorkspaceCommand) => Promise<WorkspaceResult>
  onMoved: (document: WorkspaceDocument) => void
  onClose: () => void
}) {
  const [documents, setDocuments] = useState<WorkspaceDocument[] | null>(null)
  const [parentId, setParentId] = useState(entry.parentId ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const active = useRef(false),
    occupied = useRef(false)
  const mutation = useRef<{ parentId: string; mutationId: string } | null>(null)
  useEffect(() => {
    let cancelled = false
    active.current = true
    void execute({ action: 'listTree', baseId: entry.baseId })
      .then((result) => {
        if (result.action !== 'listTree') throw new Error('目录读取回执无效。')
        if (!cancelled) {
          setDocuments(result.documents)
          setError(null)
        }
      })
      .catch((cause) => {
        if (!cancelled) setError(errorMessage(cause, '读取目录失败，请重试。'))
      })
    return () => {
      cancelled = true
      active.current = false
    }
  }, [execute, entry.baseId, attempt])
  const excluded = new Set([entry.id])
  for (let depth = 0; depth < 32; depth++)
    for (const row of documents ?? [])
      if (row.parentId && excluded.has(row.parentId)) excluded.add(row.id)
  const options = [
    { value: '', label: '知识库根目录' },
    ...(documents ?? [])
      .filter((row) => row.kind === 'note' && !excluded.has(row.id))
      .map((row) => ({
        value: row.id,
        label: documentPath(documents ?? [], row.id)
          .map((item) => item.title)
          .join(' / '),
      })),
  ]
  const current = documents?.find((row) => row.id === entry.id)
  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (occupied.current || !documents || !current) return
    occupied.current = true
    setBusy(true)
    setError(null)
    const command =
      mutation.current?.parentId === parentId
        ? mutation.current
        : { parentId, mutationId: crypto.randomUUID() }
    mutation.current = command
    try {
      const result = await execute({
        action: 'movePage',
        documentId: entry.id,
        baseId: entry.baseId,
        parentId: parentId || null,
        expectedRevision: current.revision,
        mutationId: command.mutationId,
      })
      if (result.action !== 'movePage') throw new Error('页面移动回执无效。')
      if (active.current) {
        onMoved(result.document)
        onClose()
      }
    } catch (cause) {
      if (active.current)
        setError(
          errorMessage(cause, '未能确认移动结果，请重试或关闭后重新查看。'),
        )
    } finally {
      occupied.current = false
      if (active.current) setBusy(false)
    }
  }
  return (
    <CardDialog
      closeDisabled={busy}
      title="移动页面"
      onClose={() => {
        if (!occupied.current) onClose()
      }}
    >
      <form className="knowledge-form" onSubmit={(event) => void submit(event)}>
        <label>
          目标位置
          <Select
            label="目标父页面"
            value={parentId}
            options={options}
            disabled={busy || documents === null}
            onValueChange={setParentId}
          />
        </label>
        {error ? (
          <div className="knowledge-feedback is-error" role="alert">
            {error}
            {documents === null ? (
              <Button
                variant="secondary"
                onClick={() => setAttempt((value) => value + 1)}
              >
                重新读取
              </Button>
            ) : null}
          </div>
        ) : null}
        <ActionGroup className="knowledge-dialog-actions">
          <Button variant="outline" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            type="submit"
            disabled={busy || !current || parentId === (current.parentId ?? '')}
            sizeLabel="移动页面"
          >
            {busy ? '移动中…' : '移动'}
          </Button>
        </ActionGroup>
      </form>
    </CardDialog>
  )
}
