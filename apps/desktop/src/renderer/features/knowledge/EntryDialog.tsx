import { useEffect, useRef, useState } from 'react'
import { Button, ActionGroup } from '@velin/ui/Button.tsx'
import { CardDialog } from '../../components/CardDialog'
import { errorMessage } from '@velin/contracts/error-copy'
export function EntryDialog({
  title,
  initialValue,
  maxLength = 80,
  onClose,
  onSave,
}: {
  title: string
  initialValue: string
  maxLength?: number
  onClose: () => void
  onSave: (name: string) => Promise<void>
}) {
  const [name, setName] = useState(initialValue),
    [busy, setBusy] = useState(false),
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
      await onSave(name.trim())
      if (mounted.current) onClose()
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause, '操作失败，请重试。'))
    } finally {
      occupied.current = false
      if (mounted.current) setBusy(false)
    }
  }
  return (
    <CardDialog
      closeDisabled={busy}
      title={title}
      onClose={() => {
        if (!occupied.current) onClose()
      }}
      focusFirstInput
    >
      <form className="knowledge-form" onSubmit={(event) => void submit(event)}>
        <label>
          名称
          <input
            className="field-input"
            disabled={busy}
            aria-required="true"
            value={name}
            maxLength={maxLength}
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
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
            {busy ? '保存中…' : '确定'}
          </Button>
        </ActionGroup>
      </form>
    </CardDialog>
  )
}
