import { useEffect, useRef, useState } from 'react'
import { ActionGroup, Button } from '@velin/ui/Button.tsx'
import { Select } from '@velin/ui/Select.tsx'
import { errorMessage } from '@velin/contracts/error-copy'
import type {
  WorkspaceCommand,
  WorkspaceDocument,
  WorkspacePublication,
  WorkspaceResult,
} from '@velin/contracts/knowledge-workspace'
import { CardDialog } from '../../components/CardDialog'

export function PublicationDialog({
  entry,
  execute,
  onUpdated,
  onClose,
}: {
  entry: WorkspaceDocument
  execute: (command: WorkspaceCommand) => Promise<WorkspaceResult>
  onUpdated: (document: WorkspaceDocument) => void
  onClose: () => void
}) {
  const [data, setData] = useState<WorkspacePublication | null>(null)
  const [selection, setSelection] = useState('draft')
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const active = useRef(false),
    occupied = useRef(false)
  const mutation = useRef<{
    selection: string
    command: WorkspaceCommand
  } | null>(null)
  useEffect(() => {
    let cancelled = false
    active.current = true
    void execute({
      action: 'readPublication',
      baseId: entry.baseId,
      documentId: entry.id,
    })
      .then((result) => {
        if (result.action !== 'readPublication')
          throw new Error('发布信息回执无效。')
        if (!cancelled) {
          setData(result.publication)
          if (result.publication.archived)
            setSelection(result.publication.currentVersionId ?? 'withdraw')
          setError(null)
        }
      })
      .catch((cause) => {
        if (!cancelled)
          setError(errorMessage(cause, '读取发布信息失败，请重试。'))
      })
    return () => {
      cancelled = true
      active.current = false
    }
  }, [entry.baseId, entry.id, execute, attempt])
  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (!data || occupied.current) return
    occupied.current = true
    setBusy(true)
    setError(null)
    const command =
      mutation.current?.selection === selection
        ? mutation.current.command
        : {
            ...(selection === 'draft'
              ? { action: 'publishPage' as const }
              : {
                  action: 'setPublication' as const,
                  versionId: selection === 'withdraw' ? null : selection,
                }),
            baseId: entry.baseId,
            documentId: entry.id,
            expectedRevision: data.document.revision,
            mutationId: crypto.randomUUID(),
          }
    mutation.current = { selection, command }
    try {
      const result = await execute(command)
      if (result.action !== 'publishPage' && result.action !== 'setPublication')
        throw new Error('发布操作回执无效。')
      if (active.current) {
        onUpdated(result.publication.document)
        onClose()
      }
    } catch (cause) {
      if (active.current)
        setError(
          errorMessage(cause, '未能确认发布结果，请重试或关闭后重新查看。'),
        )
    } finally {
      occupied.current = false
      if (active.current) setBusy(false)
    }
  }
  const unchanged =
    data &&
    (selection === 'draft'
      ? !data.draftChanged
      : selection === 'withdraw'
        ? data.currentVersionId === null
        : data.currentVersionId === selection)
  return (
    <CardDialog
      closeDisabled={busy}
      title="AI 引用版本"
      onClose={() => {
        if (!occupied.current) onClose()
      }}
    >
      <form
        className="knowledge-form"
        aria-busy={!data}
        onSubmit={(event) => void submit(event)}
      >
        <p className="knowledge-hint">
          发布后，具备本知识库访问权限的公司成员可在对话中引用此版本。后续编辑保留为工作稿，再次发布后才更新引用内容。
        </p>
        <p>
          {data
            ? data.currentVersionId
              ? `当前引用版本：${data.versions.find((version) => version.id === data.currentVersionId)?.version ?? '未知'}`
              : '尚未向 AI 发布'
            : error
              ? '未能读取发布信息。'
              : '正在读取发布信息…'}
        </p>
        <label>
          引用内容
          <Select
            label="选择 AI 引用内容"
            value={selection}
            disabled={!data || busy}
            onValueChange={setSelection}
            options={
              data
                ? [
                    ...(!data.archived
                      ? [
                          {
                            value: 'draft',
                            label: data.draftChanged
                              ? '发布当前工作稿'
                              : '当前工作稿已发布',
                          },
                        ]
                      : []),
                    ...data.versions
                      .filter(
                        (version) =>
                          !data.archived ||
                          version.id === data.currentVersionId,
                      )
                      .map((version) => ({
                        value: version.id,
                        label: `版本 ${version.version} · ${version.name}`,
                      })),
                    { value: 'withdraw', label: '撤回发布' },
                  ]
                : [
                    {
                      value: 'draft',
                      label: error ? '未能读取发布信息' : '正在读取…',
                    },
                  ]
            }
          />
        </label>
        {data?.archived ? (
          <p className="knowledge-hint">
            知识库已归档，可以撤回发布；恢复空间后才能重新发布。
          </p>
        ) : null}
        {error ? (
          <div role="alert" className="knowledge-feedback is-error">
            {error}
            {!data ? (
              <Button
                variant="secondary"
                onClick={() => setAttempt((value) => value + 1)}
              >
                重新读取
              </Button>
            ) : null}
          </div>
        ) : null}
        <ActionGroup>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            type="submit"
            sizeLabel="确认发布"
            disabled={
              !data ||
              busy ||
              !!unchanged ||
              (data.archived && selection === 'draft')
            }
          >
            {busy
              ? '提交中…'
              : selection === 'withdraw'
                ? '撤回发布'
                : '确认发布'}
          </Button>
        </ActionGroup>
      </form>
    </CardDialog>
  )
}
