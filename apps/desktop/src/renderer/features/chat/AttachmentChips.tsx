import { formatByteSize } from '@velin/contracts/attachments'
import type { MessageAttachment } from '@velin/contracts/chat'
import {
  DocumentIcon as FileText,
  LoadingIcon as LoaderCircle,
  CloseIcon as X,
} from '@velin/ui/icons/index.ts'
import { StoredAttachmentCard } from './AttachmentCards'

type AttachmentChipsProps = {
  attachments: MessageAttachment[]
  onRemove?: (attachmentId: string) => void
  removingIds?: ReadonlySet<string>
  disabled?: boolean
  variant?: 'composer' | 'message'
}

function MessageAttachmentChip({
  attachment,
  onRemove,
  removingIds,
  disabled,
}: {
  attachment: MessageAttachment
  onRemove?: (attachmentId: string) => void
  removingIds?: ReadonlySet<string>
  disabled: boolean
}) {
  return (
    <span
      className={`attachment-chip${
        attachment.kind === 'image' ? ' is-image' : ''
      }`}
    >
      {attachment.kind === 'image' && attachment.thumbnail ? (
        <img
          className="attachment-chip-image"
          src={attachment.thumbnail}
          alt={attachment.name}
        />
      ) : (
        <FileText className="attachment-chip-icon" aria-hidden="true" />
      )}
      <span className="attachment-chip-name">{attachment.name}</span>
      <span className="attachment-chip-size">
        {formatByteSize(attachment.sizeBytes)}
      </span>
      {attachment.status === 'processing' ? (
        <span className="attachment-chip-status" aria-busy="true">
          <LoaderCircle
            className="attachment-chip-spinner"
            aria-hidden="true"
          />
        </span>
      ) : attachment.status !== 'ready' ? (
        <span className="attachment-chip-status is-error">
          {attachment.status === 'failed' ? '失败' : '已停止'}
        </span>
      ) : null}
      {onRemove && attachment.status !== 'processing' ? (
        <button
          className="attachment-chip-remove"
          type="button"
          aria-label={`${removingIds?.has(attachment.id) ? '正在移除附件' : '移除附件'} ${attachment.name}`}
          disabled={disabled || removingIds?.has(attachment.id)}
          onClick={() => onRemove(attachment.id)}
        >
          <X aria-hidden="true" />
        </button>
      ) : null}
    </span>
  )
}

export function AttachmentChips({
  attachments,
  onRemove,
  removingIds,
  disabled = false,
  variant = 'composer',
}: AttachmentChipsProps) {
  if (attachments.length === 0) return null

  if (variant === 'composer') {
    return (
      <div className="attachment-chips is-composer" aria-label="附件">
        {attachments.map((attachment) => (
          <StoredAttachmentCard
            key={attachment.id}
            attachment={attachment}
            removing={removingIds?.has(attachment.id) ?? false}
            onRemove={onRemove}
            disabled={disabled}
          />
        ))}
      </div>
    )
  }

  return (
    <div className="attachment-chips is-message" aria-label="附件">
      {attachments.map((attachment) => (
        <MessageAttachmentChip
          key={attachment.id}
          attachment={attachment}
          onRemove={onRemove}
          removingIds={removingIds}
          disabled={disabled}
        />
      ))}
    </div>
  )
}
