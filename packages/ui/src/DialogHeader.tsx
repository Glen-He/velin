'use client'

import { CloseIcon } from './icons/index'
import './panel.css'
import './dialog-header.css'

export function DialogHeader({
  title,
  onClose,
  closeDisabled = false,
}: {
  title: string
  onClose: () => void
  closeDisabled?: boolean
}) {
  return (
    <header className="dialog-heading">
      <h2>{title}</h2>
      <button
        className="panel-icon-action"
        type="button"
        aria-label="关闭"
        disabled={closeDisabled}
        onClick={onClose}
      >
        <CloseIcon aria-hidden="true" />
      </button>
    </header>
  )
}
