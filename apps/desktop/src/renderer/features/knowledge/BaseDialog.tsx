import { useEffect, useRef, useState } from 'react'
import { Button, ActionGroup } from '@velin/ui/Button.tsx'
import { Select } from '@velin/ui/Select.tsx'
import { errorMessage } from '@velin/contracts/error-copy'
import type { WorkspaceBase } from '@velin/contracts/knowledge-workspace'
import { CardDialog } from '../../components/CardDialog'
export function BaseDialog({
  accountId,
  base,
  canCreateOrganization,
  onClose,
  onSaved,
  initialScope = 'personal',
}: {
  accountId: string
  initialScope?: 'personal' | 'organization'
  base?: WorkspaceBase
  canCreateOrganization: boolean
  onClose: () => void
  onSaved: (base: WorkspaceBase) => void
}) {
  const [name, setName] = useState(base?.name ?? '')
  const [scope, setScope] = useState<'personal' | 'organization'>(
    base?.scope ?? initialScope,
  )
  const [archived, setArchived] = useState(base?.archived ?? false)
  const [id] = useState(() => crypto.randomUUID())
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null)
  const occupied = useRef(false),
    mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (occupied.current) return
    occupied.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await window.velin.knowledge.execute(
        accountId,
        base
          ? {
              action: 'updateBase',
              baseId: base.id,
              name: name.trim(),
              archived,
              expectedRevision: base.revision,
            }
          : { action: 'createBase', id, name: name.trim(), scope },
      )
      if (result.action !== 'createBase' && result.action !== 'updateBase')
        throw new Error('知识库回执无效。')
      if (mounted.current) {
        onSaved(result.base)
        onClose()
      }
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause, '保存知识库失败。'))
    } finally {
      occupied.current = false
      if (mounted.current) setBusy(false)
    }
  }
  return (
    <CardDialog
      closeDisabled={busy}
      title={base ? '空间设置' : '新建空间'}
      onClose={() => {
        if (!occupied.current) onClose()
      }}
      focusFirstInput
    >
      <form onSubmit={(event) => void submit(event)} className="knowledge-form">
        <label>
          空间名称
          <input
            className="field-input"
            disabled={busy}
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={80}
            autoComplete="off"
            aria-required="true"
          />
        </label>
        {!base ? (
          <label>
            归属
            <Select
              label="空间归属"
              disabled={busy}
              value={scope}
              options={[
                { value: 'personal', label: '个人资料' },
                {
                  value: 'organization',
                  label: '团队空间',
                  disabled: !canCreateOrganization,
                },
              ]}
              onValueChange={(value) =>
                setScope(value === 'organization' ? 'organization' : 'personal')
              }
            />
            <span className="knowledge-hint">
              个人资料默认仅自己可见。团队空间由创建者设置共享范围。
            </span>
          </label>
        ) : (
          <label className="knowledge-checkbox">
            <input
              type="checkbox"
              disabled={busy}
              checked={archived}
              onChange={(event) => setArchived(event.target.checked)}
            />
            归档空间
          </label>
        )}
        {error ? (
          <p role="alert" className="knowledge-feedback is-error">
            {error}
          </p>
        ) : null}
        <ActionGroup className="knowledge-dialog-actions">
          <Button
            variant="outline"
            type="button"
            disabled={busy}
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            type="submit"
            disabled={busy || !name.trim()}
            sizeLabel="保存设置"
          >
            {busy ? '保存中…' : base ? '保存' : '创建'}
          </Button>
        </ActionGroup>
      </form>
    </CardDialog>
  )
}
