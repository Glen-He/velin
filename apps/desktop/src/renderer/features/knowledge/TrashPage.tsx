import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@velin/ui/Button.tsx'
import { Select } from '@velin/ui/Select.tsx'
import { TruncatedText } from '@velin/ui/TruncatedText.tsx'
import { ConfirmationDialog } from '@velin/ui/ConfirmationDialog.tsx'
import { DeleteIcon, MoreActionsIcon } from '@velin/ui/icons/index.ts'
import type {
  WorkspaceBase,
  WorkspaceCommand,
  WorkspaceResult,
  WorkspaceTrashEntry,
} from '@velin/contracts/knowledge-workspace'
import { errorMessage } from '@velin/contracts/error-copy'
import { ContextMenu } from '../../components/ContextMenu'
import type { ContextAnchor } from '../../components/ContextMenu'

type LifecycleResult = Extract<
  WorkspaceResult,
  { action: 'trashPage' | 'restorePage' | 'purgePage' }
>

// 回收站需要按空间浏览、搜索和批量处理时，完整管理页比任务卡片更合适。
export function TrashPage({
  execute,
  bases,
  onChanged,
}: {
  execute: (command: WorkspaceCommand) => Promise<WorkspaceResult>
  bases: readonly WorkspaceBase[]
  onChanged: (result: LifecycleResult) => void
}) {
  const [entries, setEntries] = useState<WorkspaceTrashEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [baseFilter, setBaseFilter] = useState('')
  const [purging, setPurging] = useState<WorkspaceTrashEntry | null>(null)
  const [menu, setMenu] = useState<{
    entry: WorkspaceTrashEntry
    anchor: ContextAnchor
  } | null>(null)
  const active = useRef(false),
    occupied = useRef(false),
    generation = useRef(0)
  const attempts = useRef(
    new Map<
      string,
      Extract<
        WorkspaceCommand,
        { action: 'trashPage' | 'restorePage' | 'purgePage' }
      >
    >(),
  )
  const load = useCallback(async () => {
    const version = ++generation.current
    try {
      const result = await execute({ action: 'listTrash' })
      if (result.action !== 'listTrash') throw new Error('回收站回执无效。')
      if (active.current && version === generation.current) {
        setEntries(result.entries)
        setError(null)
      }
    } catch (cause) {
      if (active.current && version === generation.current)
        setError(errorMessage(cause, '读取回收站失败，请重试。'))
    }
  }, [execute])
  useEffect(() => {
    active.current = true
    // 首次读取由外部 IPC 异步完成，错误与空集合分别呈现。
    // oxlint-disable-next-line react/set-state-in-effect
    void load()
    return () => {
      active.current = false
      // oxlint-disable-next-line react-hooks/exhaustive-deps
      generation.current++
    }
  }, [load])
  async function change(
    entry: WorkspaceTrashEntry,
    action: 'restorePage' | 'purgePage',
  ) {
    if (occupied.current) return
    occupied.current = true
    setBusyId(entry.id)
    setError(null)
    const key = `${action}:${entry.id}:${entry.revision}`
    const command = attempts.current.get(key) ?? {
      action,
      documentId: entry.id,
      baseId: entry.baseId,
      expectedRevision: entry.revision,
      mutationId: crypto.randomUUID(),
    }
    attempts.current.set(key, command)
    try {
      const result = await execute(command)
      if (result.action !== action) throw new Error('页面操作回执无效。')
      attempts.current.delete(key)
      if (active.current) {
        setEntries(
          (previous) => previous?.filter((row) => row.id !== entry.id) ?? null,
        )
        onChanged(result)
      }
    } catch (cause) {
      if (active.current)
        setError(errorMessage(cause, '操作失败，回收站内容仍保留。'))
      throw cause
    } finally {
      occupied.current = false
      if (active.current) setBusyId(null)
    }
  }
  const normalized = query.trim().toLocaleLowerCase()
  const filtered = (entries ?? []).filter(
    (entry) =>
      (!baseFilter || entry.baseId === baseFilter) &&
      entry.title.toLocaleLowerCase().includes(normalized),
  )
  return (
    <>
      <div className="knowledge-trash knowledge-trash-page">
        <div className="resource-management-heading">
          <h2>已移入的页面</h2>
          <p>
            {entries
              ? `共 ${entries.length} 个页面 · 恢复后回到原父页面`
              : '正在读取回收站…'}
          </p>
        </div>
        <div className="knowledge-trash-toolbar">
          <input
            className="field-input"
            aria-label="搜索回收站"
            placeholder="搜索页面"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Select
            label="按空间筛选"
            value={baseFilter}
            options={[
              { value: '', label: '全部空间' },
              ...bases.map((base) => ({ value: base.id, label: base.name })),
            ]}
            onValueChange={setBaseFilter}
          />
        </div>
        {error ? (
          <div className="knowledge-feedback is-error" role="alert">
            {error}
            <Button variant="secondary" onClick={() => void load()}>
              重新读取
            </Button>
          </div>
        ) : null}
        <div
          className="knowledge-trash-list"
          aria-busy={entries === null && !error}
        >
          {entries === null && !error ? (
            <p className="knowledge-feedback" role="status">
              正在读取回收站…
            </p>
          ) : null}
          {filtered.map((entry) => {
            const base = bases.find((row) => row.id === entry.baseId)
            return (
              <div className="knowledge-trash-row" key={entry.id}>
                <div className="knowledge-trash-label">
                  <TruncatedText>{entry.title}</TruncatedText>
                  <TruncatedText className="knowledge-trash-meta">{`${base?.name ?? '资料空间'} · ${entry.deletedByName ? `${entry.deletedByName} 删除 · ` : ''}${entry.pageCount > 1 ? `含 ${entry.pageCount - 1} 个子项 · ` : ''}${new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' }).format(entry.deletedAt)}`}</TruncatedText>
                </div>
                <Button
                  variant="secondary"
                  disabled={busyId !== null || !!base?.archived}
                  sizeLabel="恢复页面"
                  onClick={() =>
                    void change(entry, 'restorePage').catch(() => {})
                  }
                >
                  {busyId === entry.id ? '处理中…' : '恢复'}
                </Button>
                {entry.canPurge ? (
                  <button
                    className="panel-icon-action"
                    type="button"
                    aria-label={`更多操作：${entry.title}`}
                    disabled={busyId !== null || !!base?.archived}
                    onClick={(event) => {
                      const trigger = event.currentTarget
                      setMenu({
                        entry,
                        anchor: {
                          kind: 'element',
                          trigger,
                          align: 'end',
                        },
                      })
                    }}
                  >
                    <MoreActionsIcon aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            )
          })}
          {entries?.length === 0 ? (
            <p className="knowledge-feedback">回收站为空</p>
          ) : entries && filtered.length === 0 ? (
            <p className="knowledge-feedback">没有匹配的页面</p>
          ) : null}
        </div>
      </div>
      {menu ? (
        <ContextMenu
          anchor={menu.anchor}
          onClose={() => setMenu(null)}
          actions={[
            {
              id: 'purge',
              label: '彻底删除',
              icon: DeleteIcon,
              tone: 'danger',
              run: () => {
                setPurging(menu.entry)
                setMenu(null)
              },
            },
          ]}
        />
      ) : null}
      {purging ? (
        <ConfirmationDialog
          title="彻底删除页面"
          confirmLabel="彻底删除"
          failureMessage="删除失败，页面仍在回收站。"
          onClose={() => {
            if (!occupied.current) setPurging(null)
          }}
          onConfirm={() => change(purging, 'purgePage')}
        >
          “{purging.title}”及本次一起移入回收站的子项将被永久删除，无法恢复。
        </ConfirmationDialog>
      ) : null}
    </>
  )
}
