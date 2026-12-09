import {
  formatByteSize,
  type MessageAttachment,
} from '@velin/contracts/attachments'
import {
  DocumentIcon as FileText,
  ImageAttachmentIcon as ImageIcon,
  LoadingIcon as LoaderCircle,
  CloseIcon as X,
} from '@velin/ui/icons/index.ts'

type AttachmentCardProps = {
  name: string
  sizeBytes: number
  isImage: boolean
  isPdf?: boolean
  previewUrl?: string
  busy?: boolean
  status?: string
  statusTone?: 'danger'
  removeLabel?: string
  removing?: boolean
  removeDisabled?: boolean
  onRemove?: () => void
}

function AttachmentCard({
  name,
  sizeBytes,
  isImage,
  isPdf = false,
  previewUrl,
  busy = false,
  status,
  statusTone,
  removeLabel,
  removing = false,
  removeDisabled = false,
  onRemove,
}: AttachmentCardProps) {
  return (
    <div className="attachment-card" aria-busy={busy || undefined}>
      <div className="attachment-card-preview">
        <span className="attachment-card-visual" aria-hidden="true">
          {previewUrl ? (
            <img
              className={`attachment-card-image${isPdf ? ' is-page' : ''}`}
              src={previewUrl}
              alt=""
            />
          ) : isImage ? (
            <ImageIcon className="attachment-card-image-icon" />
          ) : (
            <span className="attachment-card-paper">
              <i />
              <i />
              <i />
              <i />
              <i />
            </span>
          )}
        </span>
        {busy ? (
          <>
            <span className="attachment-card-scrim" aria-hidden="true" />
            <LoaderCircle
              className="attachment-card-spinner"
              aria-hidden="true"
            />
          </>
        ) : null}
        {onRemove ? (
          <button
            className="attachment-card-remove"
            type="button"
            aria-label={removeLabel}
            disabled={removeDisabled || removing}
            onClick={onRemove}
          >
            {removing ? (
              <LoaderCircle
                className="attachment-card-remove-spinner"
                aria-hidden="true"
              />
            ) : (
              <X aria-hidden="true" />
            )}
          </button>
        ) : null}
      </div>
      <div className="attachment-card-footer">
        <span
          className={`attachment-card-kind${isPdf ? ' is-pdf' : ''}`}
          aria-hidden="true"
        >
          {isImage ? <ImageIcon /> : <FileText />}
        </span>
        <span className="attachment-card-body">
          <span className="attachment-card-name">{name}</span>
          <span className="attachment-card-detail">
            <span>{formatByteSize(sizeBytes)}</span>
            {status ? (
              <>
                <span aria-hidden="true">·</span>
                <span
                  className={`attachment-card-status${
                    statusTone === 'danger' ? ' is-error' : ''
                  }`}
                >
                  {status}
                </span>
              </>
            ) : null}
          </span>
        </span>
      </div>
    </div>
  )
}

export function UploadAttachmentCard({
  name,
  sizeBytes,
  transferred,
  isImage,
  onCancel,
}: {
  name: string
  sizeBytes: number
  transferred?: number
  isImage: boolean
  onCancel: () => void
}) {
  const percent =
    typeof transferred === 'number' && sizeBytes > 0
      ? Math.min(99, Math.max(1, Math.round((transferred / sizeBytes) * 100)))
      : null
  return (
    <AttachmentCard
      name={name}
      sizeBytes={sizeBytes}
      isImage={isImage}
      busy
      status={percent !== null ? `上传 ${percent}%` : '上传中'}
      removeLabel={`取消上传 ${name}`}
      onRemove={onCancel}
    />
  )
}

export function StoredAttachmentCard({
  attachment,
  removing,
  onRemove,
  disabled,
}: {
  attachment: MessageAttachment
  removing: boolean
  onRemove?: (attachmentId: string) => void
  disabled: boolean
}) {
  const processing = attachment.status === 'processing'
  const isPdf =
    attachment.kind === 'file' && attachment.mimeType === 'application/pdf'
  const progressStatus =
    processing && attachment.progress && attachment.progress.total > 0
      ? `处理中 ${Math.min(attachment.progress.completed, attachment.progress.total)}/${attachment.progress.total} 页`
      : processing
        ? '处理中'
        : undefined
  const status =
    progressStatus ??
    (attachment.status === 'failed'
      ? '失败'
      : attachment.status === 'canceled'
        ? '已停止'
        : attachment.status === 'ready' &&
            attachment.kind === 'file' &&
            attachment.extractionStatus === 'partial'
          ? '部分内容'
          : attachment.status === 'ready' &&
              attachment.kind === 'file' &&
              attachment.extractionStatus === 'unknown'
            ? '范围未知'
            : undefined)
  const previewUrl =
    attachment.kind === 'image' || isPdf ? attachment.thumbnail : undefined

  return (
    <AttachmentCard
      name={attachment.name}
      sizeBytes={attachment.sizeBytes}
      isImage={attachment.kind === 'image'}
      isPdf={isPdf}
      {...(previewUrl ? { previewUrl } : {})}
      busy={processing}
      {...(status ? { status } : {})}
      {...(attachment.status === 'failed'
        ? { statusTone: 'danger' as const }
        : {})}
      removeLabel={`移除附件 ${attachment.name}`}
      removing={removing}
      removeDisabled={disabled}
      {...(onRemove ? { onRemove: () => onRemove(attachment.id) } : {})}
    />
  )
}
