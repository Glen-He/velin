import { DialogHeader } from '@velin/ui/DialogHeader.tsx'
import { Modal } from '@velin/ui/Modal.tsx'
import type { ReactNode } from 'react'

export type CardDialogWidth = 'edit' | 'list'

// 居中卡片对话框：Portal 到窗口根层，遮罩点击与 Escape 关闭。
// edit 用于单字段编辑与确认，list 用于设备等多行列表；宽度是上限而非下限。
export function CardDialog({
  title,
  onClose,
  width = 'edit',
  children,
  focusKey,
  focusFirstInput,
  closeDisabled = false,
}: {
  title: string
  onClose: () => void
  width?: CardDialogWidth
  children: ReactNode
  focusKey?: string
  focusFirstInput?: boolean
  closeDisabled?: boolean
}) {
  const close = () => {
    if (!closeDisabled) onClose()
  }
  return (
    <Modal
      label={title}
      onClose={close}
      focusKey={focusKey}
      focusFirstInput={focusFirstInput}
    >
      <div className="card-dialog-scrim" onPointerDown={close}>
        <div
          className={`card-dialog is-${width}`}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <DialogHeader
            title={title}
            onClose={close}
            closeDisabled={closeDisabled}
          />
          {children}
        </div>
      </div>
    </Modal>
  )
}
