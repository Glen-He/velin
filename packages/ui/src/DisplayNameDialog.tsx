'use client'

import { ActionGroup, Button } from './Button'
import { useId, useRef } from 'react'
import { DialogHeader } from './DialogHeader'
import { Modal } from './Modal'
import { useDisplayNameEdit } from './useDisplayNameEdit'
import './confirmation-dialog.css'
export function DisplayNameDialog({
  initialName,
  onSave,
  onClose,
}: {
  initialName: string
  onSave: (name: string) => Promise<void>
  onClose: () => void
}) {
  const editor = useDisplayNameEdit(initialName, onSave, onClose)
  const feedbackId = useId()
  const composing = useRef(false)
  return (
    <Modal label="用户名" onClose={onClose}>
      <div className="confirmation-scrim" onPointerDown={onClose}>
        <form
          className="confirmation-card"
          noValidate
          onCompositionStart={() => {
            composing.current = true
          }}
          onCompositionEnd={() => {
            composing.current = false
          }}
          onKeyDown={(event) => {
            // 组词确认和取消交给输入法，不能触发表单提交或关闭弹窗。
            if (
              (event.key === 'Enter' || event.key === 'Escape') &&
              (composing.current ||
                event.nativeEvent.isComposing ||
                event.nativeEvent.keyCode === 229)
            ) {
              event.preventDefault()
              event.stopPropagation()
            }
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onSubmit={(event) => {
            event.preventDefault()
            if (composing.current) return
            void editor.save()
          }}
        >
          <DialogHeader title="用户名" onClose={onClose} />
          <input
            className="field-input"
            type="text"
            autoComplete="nickname"
            spellCheck={false}
            maxLength={64}
            aria-label="用户名"
            aria-invalid={Boolean(editor.error)}
            aria-describedby={feedbackId}
            value={editor.draft}
            disabled={editor.isSaving}
            onChange={(event) => editor.changeDraft(event.target.value)}
          />
          <p
            className="confirmation-feedback"
            id={feedbackId}
            role={editor.error ? 'alert' : undefined}
          >
            {editor.error ?? `${editor.characterCount}/32`}
          </p>
          <ActionGroup className="confirmation-actions">
            <Button variant="outline" type="button" onClick={onClose}>
              取消
            </Button>
            <Button
              variant="primary"
              sizeLabel="保存修改"
              type="submit"
              disabled={!editor.canSave}
            >
              {editor.isSaving ? '保存中…' : '保存'}
            </Button>
          </ActionGroup>
        </form>
      </div>
    </Modal>
  )
}
