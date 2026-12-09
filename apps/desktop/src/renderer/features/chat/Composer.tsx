import '@velin/ui/menu.css'
import { useComposerLayout } from './useComposerLayout'
import {
  attachmentLimits,
  isImageAttachmentName,
} from '@velin/contracts/attachments'
import { findChatModel } from '@velin/contracts/chat'
import type {
  ChatModelId,
  MessageAttachment,
  ReasoningEffortId,
} from '@velin/contracts/chat'
import { chatLimits } from '@velin/contracts/policy'
import type { ChatAttachmentUploadProgress } from '@velin/contracts/chat-protocol'
import { errorMessage } from '@velin/contracts/error-copy'
import {
  SendIcon as ArrowUp,
  CloseIcon as Close,
  DocumentIcon as FileText,
  ImageAttachmentIcon as ImageIcon,
  KnowledgeIcon,
  LoadingIcon as LoaderCircle,
  AddIcon as Plus,
  StopGenerationIcon as Square,
} from '@velin/ui/icons/index.ts'
import { useEffect, useRef, useState } from 'react'
import { UploadAttachmentCard } from './AttachmentCards'
import { AttachmentChips } from './AttachmentChips'
import { ChatOptions } from './ChatOptions'
import {
  KnowledgePickerDialog,
  type ReferencedKnowledgePage,
} from './KnowledgePickerDialog'
import {
  chatDraftStorageKey,
  readChatDraft,
  storeChatDraft,
} from './draft-storage'
import { chatKeyAction } from './keyboard-policy'
import { normalizeUploadFileName, uploadFiles } from './upload-files'
import type {
  ClipboardEvent as ReactClipboardEvent,
  DragEvent as ReactDragEvent,
  FormEvent,
  KeyboardEvent as ReactKeyboardEvent,
} from 'react'

type ComposerProps = {
  accountId: string | null
  conversationId?: string
  isStreaming: boolean
  isReadOnly?: boolean
  // 账号其他会话生成中：允许继续输入草稿，但禁止发送。
  isAccountBusy?: boolean
  sendOnEnter: boolean
  chatModel: ChatModelId
  reasoningEffort: ReasoningEffortId
  onChatModelChange: (model: ChatModelId) => void
  onReasoningEffortChange: (effort: ReasoningEffortId) => void
  onSend: (
    content: string,
    attachments: MessageAttachment[],
    knowledgeDocumentIds: string[],
  ) => boolean
  onStop: () => void
}

function attachmentErrorMessage(error: unknown) {
  return errorMessage(error, '添加文件失败，请稍后重试。')
}

function Composer({
  accountId,
  conversationId,
  isStreaming,
  isReadOnly = false,
  isAccountBusy = false,
  sendOnEnter,
  chatModel,
  reasoningEffort,
  onChatModelChange,
  onReasoningEffortChange,
  onSend,
  onStop,
}: ComposerProps) {
  const isComposingRef = useRef(false)
  const lifecycleRef = useRef<AbortController | null>(null)
  const attachmentActionRef = useRef(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const menuTriggerRef = useRef<HTMLButtonElement>(null)
  const menuListRef = useRef<HTMLDivElement>(null)
  const dragDepthRef = useRef(0)
  const draftKey = chatDraftStorageKey(accountId, conversationId)
  const [value, setValue] = useState(() => readChatDraft(draftKey))
  const { textareaRef, rowRef } = useComposerLayout(value)
  const valueRef = useRef(value)
  const removedAttachmentIdsRef = useRef(new Set<string>())
  const removingIdsRef = useRef(new Set<string>())
  const canceledUploadIdsRef = useRef(new Set<string>())
  const [removingIds, setRemovingIds] = useState<ReadonlySet<string>>(new Set())
  const [attachments, setAttachments] = useState<MessageAttachment[]>([])
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const [pollError, setPollError] = useState<string | null>(null)
  const [isPicking, setIsPicking] = useState(false)
  const [pendingUploads, setPendingUploads] = useState(0)
  const [pendingImages, setPendingImages] = useState(0)
  const [uploadProgress, setUploadProgress] = useState<
    (ChatAttachmentUploadProgress & { accountId: string; isImage: boolean })[]
  >([])
  const [isDragging, setIsDragging] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [knowledgePickerOpen, setKnowledgePickerOpen] = useState(false)
  const [referencedPages, setReferencedPages] = useState<
    ReferencedKnowledgePage[]
  >([])
  const supportsImages = findChatModel(chatModel).supportsImages
  const isAddingAttachments = isPicking || pendingUploads > 0
  const visibleUploads = uploadProgress.filter(
    (item) => item.accountId === accountId,
  )
  const imageCount = attachments.filter(
    (attachment) => attachment.kind === 'image',
  ).length
  const remainingSlots =
    attachmentLimits.maxFiles - attachments.length - pendingUploads
  const remainingImages =
    attachmentLimits.maxImages - imageCount - pendingImages
  const hasUnsupportedImages = !supportsImages && imageCount > 0
  const visibleAttachmentError = hasUnsupportedImages
    ? '当前模型不支持图片，请切换模型或移除图片。'
    : attachmentError
  const processingKey = attachments
    .filter((attachment) => attachment.status === 'processing')
    .map((attachment) => attachment.id)
    .join(',')
  const hasSendableContent = value.trim().length > 0 || attachments.length > 0
  const canSend =
    !isReadOnly &&
    !isAccountBusy &&
    removingIds.size === 0 &&
    hasSendableContent &&
    !isAddingAttachments &&
    !hasUnsupportedImages &&
    attachments.every((attachment) => attachment.status === 'ready')

  useEffect(() => {
    const controller = new AbortController()
    lifecycleRef.current = controller
    return () => controller.abort()
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => storeChatDraft(draftKey, value), 300)
    return () => window.clearTimeout(timer)
  }, [draftKey, value])

  useEffect(() => () => storeChatDraft(draftKey, valueRef.current), [draftKey])

  useEffect(() => {
    if (!accountId) return
    let active = true
    void window.velin.chat
      .listPendingAttachments(conversationId ? { conversationId } : {})
      .then((pending) => {
        if (!active) return
        const visible = pending.filter(
          (attachment) => !removedAttachmentIdsRef.current.has(attachment.id),
        )
        if (visible.length === 0) return
        setAttachments((current) => {
          const known = new Set(current.map((attachment) => attachment.id))
          return [
            ...current,
            ...visible.filter((item) => !known.has(item.id)),
          ].slice(0, attachmentLimits.maxFiles)
        })
        const failed = visible.find(
          (attachment) => attachment.status === 'failed',
        )
        if (failed) {
          setAttachmentError(failed.ocrError ?? '文件处理失败，请重试。')
        }
      })
      .catch((error: unknown) => {
        if (active) setAttachmentError(attachmentErrorMessage(error))
      })
    return () => {
      active = false
    }
  }, [accountId, conversationId])

  useEffect(() => {
    if (!accountId) return
    return window.velin.chat.subscribeAttachmentUploadProgress((progress) => {
      setUploadProgress((current) => {
        // 账号切换后旧上传会被 Main 中止；旧账号的进度不再显示，也不参与新账号状态。
        const owned = current.filter((item) => item.accountId === accountId)
        const entry = {
          ...progress,
          accountId,
          isImage: isImageAttachmentName(progress.name),
        }
        const index = owned.findIndex(
          (item) => item.uploadId === progress.uploadId,
        )
        if (index === -1) return [...owned, entry]
        const next = [...owned]
        next[index] = entry
        return next
      })
    })
  }, [accountId])

  useEffect(() => {
    if (!processingKey) return
    const ids = processingKey.split(',')
    let active = true
    let timer: number | undefined
    const poll = async () => {
      // 等待本轮所有请求结束，单个失败不阻断其他附件的进度更新。
      const results = await Promise.allSettled(
        ids.map(async (attachmentId) =>
          window.velin.chat.getAttachmentStatus({ attachmentId }),
        ),
      )
      if (!active) return

      setPollError(
        results.some((result) => result.status === 'rejected')
          ? '暂时无法刷新附件状态，将自动重试。'
          : null,
      )
      const updates = results.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value] : [],
      )
      if (updates.length > 0) {
        setAttachments((current) =>
          current.map(
            (attachment) =>
              updates.find((update) => update.id === attachment.id) ??
              attachment,
          ),
        )
        const failed = updates.find(
          (attachment) => attachment.status === 'failed',
        )
        if (failed) {
          setAttachmentError(failed.ocrError ?? '文件处理失败，请重试。')
        }
      }
      timer = window.setTimeout(() => void poll(), 1000)
    }
    void poll()
    return () => {
      active = false
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [processingKey])

  useEffect(() => {
    if (!menuOpen) return

    const items = () => [
      ...(menuListRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled)',
      ) ?? []),
    ]
    items()[0]?.focus()

    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false)
    }
    const handleMenuKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setMenuOpen(false)
        menuTriggerRef.current?.focus()
        return
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      const enabled = items()
      if (enabled.length === 0) return
      event.preventDefault()
      const current = enabled.indexOf(
        document.activeElement as HTMLButtonElement,
      )
      const delta = event.key === 'ArrowDown' ? 1 : -1
      const next =
        current === -1
          ? delta > 0
            ? 0
            : enabled.length - 1
          : (current + delta + enabled.length) % enabled.length
      enabled[next]?.focus()
    }
    document.addEventListener('pointerdown', closeOnOutsidePointer)
    document.addEventListener('keydown', handleMenuKeyDown)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer)
      document.removeEventListener('keydown', handleMenuKeyDown)
    }
  }, [menuOpen])

  async function pickFiles(kind: 'file' | 'image') {
    if (!accountId) {
      setAttachmentError('请先登录后再添加附件。')
      return
    }
    const signal = lifecycleRef.current?.signal
    if (
      !signal ||
      signal.aborted ||
      attachmentActionRef.current ||
      isStreaming ||
      isReadOnly
    )
      return
    setMenuOpen(false)
    if (kind === 'image' && !supportsImages) {
      setAttachmentError('当前模型不支持图片，请先切换模型。')
      return
    }

    const remaining =
      kind === 'image'
        ? Math.min(remainingSlots, remainingImages)
        : remainingSlots
    if (remaining <= 0) {
      setAttachmentError(
        kind === 'image'
          ? `一条消息最多添加 ${attachmentLimits.maxImages} 张图片。`
          : `一条消息最多添加 ${attachmentLimits.maxFiles} 个文件。`,
      )
      return
    }

    attachmentActionRef.current = true
    setIsPicking(true)
    setAttachmentError(null)
    try {
      const result = await window.velin.chat.pickAttachments({
        accountId,
        kind,
        remaining,
        ...(conversationId ? { conversationId } : {}),
      })
      if (signal.aborted) return
      if (result.attachments.length > 0) {
        setAttachments((current) =>
          [...current, ...result.attachments].slice(
            0,
            attachmentLimits.maxFiles,
          ),
        )
      }
      if (result.error) setAttachmentError(result.error)
    } catch (error) {
      if (!signal.aborted) setAttachmentError(attachmentErrorMessage(error))
    } finally {
      if (!signal.aborted) {
        attachmentActionRef.current = false
        setIsPicking(false)
        setUploadProgress([])
      }
    }
  }

  async function addFiles(files: File[]) {
    if (!accountId) {
      setAttachmentError('请先登录后再添加附件。')
      return
    }
    const signal = lifecycleRef.current?.signal
    if (
      !signal ||
      signal.aborted ||
      attachmentActionRef.current ||
      isStreaming ||
      isReadOnly ||
      files.length === 0
    )
      return

    let fileSlots =
      attachmentLimits.maxFiles - attachments.length - pendingUploads
    let imageSlots = attachmentLimits.maxImages - imageCount - pendingImages
    const selected: { file: File; isImage: boolean; uploadId: string }[] = []
    let unsupportedImage = false

    for (const file of files) {
      const normalizedName = normalizeUploadFileName(file)
      const isImage =
        isImageAttachmentName(normalizedName) ||
        (file.type.startsWith('image/') && !file.name.includes('.'))
      if (isImage) {
        if (!supportsImages) {
          unsupportedImage = true
          continue
        }
        if (imageSlots <= 0 || fileSlots <= 0) continue
        imageSlots -= 1
        fileSlots -= 1
        selected.push({ file, isImage: true, uploadId: crypto.randomUUID() })
      } else {
        if (fileSlots <= 0) continue
        fileSlots -= 1
        selected.push({ file, isImage: false, uploadId: crypto.randomUUID() })
      }
    }

    if (unsupportedImage) {
      setAttachmentError('当前模型不支持图片，请先切换模型。')
    } else if (selected.length < files.length) {
      setAttachmentError(
        `最多还能添加 ${selected.length} 个文件，请检查数量或类型限制。`,
      )
    } else {
      setAttachmentError(null)
    }
    if (selected.length === 0) return

    attachmentActionRef.current = true
    setPendingUploads((count) => count + selected.length)
    setPendingImages(
      (count) => count + selected.filter((item) => item.isImage).length,
    )
    setUploadProgress((current) => [
      ...current,
      ...selected.map(({ file, isImage, uploadId }) => ({
        uploadId,
        accountId,
        isImage,
        name: file.name,
        transferred: 0,
        total: file.size,
      })),
    ])
    try {
      await uploadFiles(selected, {
        accountId,
        signal,
        conversationId,
        upload: window.velin.chat.uploadAttachment,
        isCanceled: (uploadId) => canceledUploadIdsRef.current.has(uploadId),
        onUploaded: (attachment, uploadId) => {
          // 取消与完成竞态：服务端已经生成附件时补一次删除，不能留下用户已取消的文件。
          if (canceledUploadIdsRef.current.has(uploadId)) {
            canceledUploadIdsRef.current.delete(uploadId)
            void window.velin.chat
              .deleteAttachment({ attachmentId: attachment.id })
              .catch(() => {})
            return
          }
          setAttachments((current) =>
            current.length >= attachmentLimits.maxFiles
              ? current
              : [...current, attachment],
          )
        },
        onError: (error) => setAttachmentError(attachmentErrorMessage(error)),
        onSettled: ({ isImage, uploadId }) => {
          canceledUploadIdsRef.current.delete(uploadId)
          setPendingUploads((count) => Math.max(0, count - 1))
          if (isImage) setPendingImages((count) => Math.max(0, count - 1))
          setUploadProgress((current) =>
            current.filter((item) => item.uploadId !== uploadId),
          )
        },
      })
    } finally {
      if (!signal.aborted) attachmentActionRef.current = false
    }
  }

  async function cancelUpload(uploadId: string) {
    canceledUploadIdsRef.current.add(uploadId)
    setUploadProgress((current) =>
      current.filter((item) => item.uploadId !== uploadId),
    )
    try {
      await window.velin.chat.cancelAttachmentUpload({ uploadId })
    } catch {
      // 上传可能已经完成或连接已关闭；完成回调会清理迟到附件。
    }
  }

  async function removeAttachment(attachmentId: string) {
    const signal = lifecycleRef.current?.signal
    if (
      !signal ||
      signal.aborted ||
      isStreaming ||
      isReadOnly ||
      removingIdsRef.current.has(attachmentId)
    )
      return
    removingIdsRef.current.add(attachmentId)
    setRemovingIds(new Set(removingIdsRef.current))
    try {
      await window.velin.chat.deleteAttachment({ attachmentId })
      if (signal.aborted) return
      removedAttachmentIdsRef.current.add(attachmentId)
      setAttachments((current) =>
        current.filter((attachment) => attachment.id !== attachmentId),
      )
      if (
        !attachments.some(
          (attachment) =>
            attachment.id !== attachmentId &&
            attachment.status === 'processing',
        )
      )
        setPollError(null)
      setAttachmentError(null)
    } catch (error) {
      if (!signal.aborted) setAttachmentError(attachmentErrorMessage(error))
    } finally {
      if (!signal.aborted) {
        removingIdsRef.current.delete(attachmentId)
        setRemovingIds(new Set(removingIdsRef.current))
      }
    }
  }

  function submit() {
    if (
      isStreaming ||
      !canSend ||
      attachmentActionRef.current ||
      removingIdsRef.current.size > 0
    ) {
      return
    }

    setMenuOpen(false)
    const outgoingContent =
      value.trim().length > 0 ? value : '请结合附件内容进行分析与说明。'
    if (
      !onSend(
        outgoingContent,
        attachments,
        referencedPages.map((page) => page.id),
      )
    )
      return
    valueRef.current = ''
    setValue('')
    storeChatDraft(draftKey, '')
    removedAttachmentIdsRef.current.clear()
    setAttachments([])
    setReferencedPages([])
    setAttachmentError(null)
    setPollError(null)
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    submit()
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    const action = chatKeyAction(
      {
        key: event.key,
        isComposing: event.nativeEvent.isComposing || isComposingRef.current,
        shiftKey: event.shiftKey,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
      },
      sendOnEnter,
    )
    if (action !== 'submit') return

    event.preventDefault()
    submit()
  }

  function handleDragEnter(event: ReactDragEvent<HTMLFormElement>) {
    if (isStreaming || isReadOnly) return
    event.preventDefault()
    dragDepthRef.current += 1
    setIsDragging(true)
  }

  function handleDragOver(event: ReactDragEvent<HTMLFormElement>) {
    if (isStreaming || isReadOnly) return
    event.preventDefault()
    setIsDragging(true)
  }

  function handleDragLeave(event: ReactDragEvent<HTMLFormElement>) {
    event.preventDefault()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setIsDragging(false)
  }

  function handleDrop(event: ReactDragEvent<HTMLFormElement>) {
    event.preventDefault()
    dragDepthRef.current = 0
    setIsDragging(false)
    if (isStreaming || isReadOnly) return
    void addFiles([...event.dataTransfer.files])
  }

  function handlePaste(event: ReactClipboardEvent<HTMLTextAreaElement>) {
    const files = [...event.clipboardData.files]
    const plainText = event.clipboardData.getData('text/plain')
    // 从 Excel / WPS / Word 复制内容时，剪贴板常同时带文本和位图截图；优先保留结构化文本，避免强塞图片。
    const hasOnlyImages =
      files.length > 0 &&
      files.every(
        (file) =>
          file.type.startsWith('image/') ||
          isImageAttachmentName(normalizeUploadFileName(file)),
      )
    if (files.length > 0 && !(plainText.trim().length > 0 && hasOnlyImages)) {
      event.preventDefault()
      void addFiles(files)
      return
    }
    if (!plainText) return
    const input = event.currentTarget
    const selectionLength = Math.max(
      0,
      (input.selectionEnd ?? value.length) -
        (input.selectionStart ?? value.length),
    )
    const nextLength = value.length - selectionLength + plainText.length
    if (nextLength <= chatLimits.messageCharacters) return
    // 超长粘贴文本不再静默截断，直接转为 UTF-8 文本附件上传，保留完整内容。
    event.preventDefault()
    if (!accountId) {
      setAttachmentError(
        `粘贴内容超过 ${chatLimits.messageCharacters} 字上限，请登录后以文本附件发送。`,
      )
      return
    }
    const timestamp = new Date().toISOString().slice(11, 19).replace(/:/g, '-')
    const textFile = new File([plainText], `粘贴文本-${timestamp}.txt`, {
      type: 'text/plain',
    })
    void addFiles([textFile])
  }

  return (
    <div className="composer-shell">
      <form
        className={`composer${isDragging ? ' is-drop-target' : ''}`}
        onSubmit={handleSubmit}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {attachments.length > 0 ||
        visibleUploads.length > 0 ||
        referencedPages.length > 0 ||
        visibleAttachmentError ||
        pollError ? (
          <div className="composer-attachments">
            {referencedPages.length > 0 ? (
              <div
                className="composer-knowledge-refs"
                aria-label="已关联的知识库页面"
              >
                {referencedPages.map((page) => (
                  <span className="knowledge-ref-chip" key={page.id}>
                    <KnowledgeIcon
                      className="knowledge-ref-chip-icon"
                      aria-hidden="true"
                    />
                    <span className="knowledge-ref-chip-label">
                      {page.title}
                    </span>
                    <button
                      type="button"
                      className="knowledge-ref-chip-remove"
                      aria-label={`取消关联 ${page.title}`}
                      disabled={isStreaming || isReadOnly}
                      onClick={() =>
                        setReferencedPages((current) =>
                          current.filter((item) => item.id !== page.id),
                        )
                      }
                    >
                      <Close aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
            {visibleUploads.length > 0 ? (
              <div
                className="attachment-chips"
                aria-label="正在上传附件"
                aria-busy="true"
              >
                {visibleUploads.map((upload) => (
                  <UploadAttachmentCard
                    key={upload.uploadId}
                    name={upload.name}
                    sizeBytes={upload.total}
                    transferred={upload.transferred}
                    isImage={upload.isImage}
                    onCancel={() => void cancelUpload(upload.uploadId)}
                  />
                ))}
              </div>
            ) : null}
            <AttachmentChips
              attachments={attachments}
              onRemove={(attachmentId) => void removeAttachment(attachmentId)}
              removingIds={removingIds}
              disabled={isStreaming || isReadOnly || isAddingAttachments}
            />
            {visibleAttachmentError ? (
              <p className="composer-attachment-error" role="alert">
                {visibleAttachmentError}
              </p>
            ) : null}
            {pollError ? (
              <p className="composer-attachment-error" role="alert">
                {pollError}
              </p>
            ) : null}
          </div>
        ) : null}
        <div className="composer-row" ref={rowRef}>
          <textarea
            ref={textareaRef}
            maxLength={chatLimits.messageCharacters}
            aria-label="输入消息"
            placeholder="输入消息..."
            rows={1}
            disabled={isStreaming || isReadOnly}
            value={value}
            onChange={(event) => {
              valueRef.current = event.currentTarget.value
              setValue(event.currentTarget.value)
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onCompositionStart={() => {
              isComposingRef.current = true
            }}
            onCompositionEnd={() => {
              isComposingRef.current = false
            }}
          />
          <div className="composer-attachment" ref={menuRef}>
            <button
              ref={menuTriggerRef}
              className="composer-attachment-button"
              type="button"
              aria-label={isAddingAttachments ? '正在添加附件' : '添加附件'}
              aria-busy={isAddingAttachments}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              disabled={isStreaming || isReadOnly || isAddingAttachments}
              onClick={() => {
                if (!accountId && remainingSlots <= 0) {
                  setAttachmentError(
                    `一条消息最多添加 ${attachmentLimits.maxFiles} 个文件。`,
                  )
                  return
                }
                setMenuOpen((current) => !current)
              }}
            >
              {isAddingAttachments ? (
                <LoaderCircle
                  className="composer-attachment-spinner"
                  aria-hidden="true"
                />
              ) : (
                <Plus
                  className={`composer-attachment-icon${menuOpen ? ' is-open' : ''}`}
                  aria-hidden="true"
                />
              )}
            </button>
            {menuOpen ? (
              <div
                ref={menuListRef}
                className="composer-attachment-menu menu-surface"
                role="menu"
              >
                <button
                  className="composer-attachment-menu-item menu-item"
                  type="button"
                  role="menuitem"
                  disabled={isAddingAttachments || remainingSlots <= 0}
                  onClick={() => void pickFiles('file')}
                >
                  <FileText
                    className="composer-attachment-menu-icon"
                    aria-hidden="true"
                  />
                  <span>添加文件</span>
                </button>
                {supportsImages ? (
                  <button
                    className="composer-attachment-menu-item menu-item"
                    type="button"
                    role="menuitem"
                    disabled={isAddingAttachments || remainingImages <= 0}
                    onClick={() => void pickFiles('image')}
                  >
                    <ImageIcon
                      className="composer-attachment-menu-icon"
                      aria-hidden="true"
                    />
                    <span>添加图片</span>
                  </button>
                ) : null}
                {accountId ? (
                  <button
                    className="composer-attachment-menu-item menu-item"
                    type="button"
                    role="menuitem"
                    disabled={isStreaming || isReadOnly}
                    onClick={() => {
                      setMenuOpen(false)
                      setKnowledgePickerOpen(true)
                    }}
                  >
                    <KnowledgeIcon
                      className="composer-attachment-menu-icon"
                      aria-hidden="true"
                    />
                    <span>关联知识库</span>
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
          <ChatOptions
            chatModel={chatModel}
            reasoningEffort={reasoningEffort}
            onChatModelChange={(model) => {
              setAttachmentError(null)
              onChatModelChange(model)
            }}
            onReasoningEffortChange={onReasoningEffortChange}
          />
          {value.length >= chatLimits.messageCharacters - 1500 ? (
            <span className="composer-char-count" aria-live="polite">
              {value.length}/{chatLimits.messageCharacters}
            </span>
          ) : null}
          {isStreaming ? (
            <button
              className="send-button stop-button"
              type="button"
              onClick={onStop}
              aria-label="停止生成"
            >
              <Square className="send-button-icon" aria-hidden="true" />
            </button>
          ) : (
            <button
              className="send-button"
              type="submit"
              disabled={!canSend}
              aria-label="发送消息"
            >
              <ArrowUp className="send-button-icon" aria-hidden="true" />
            </button>
          )}
        </div>
      </form>
      {knowledgePickerOpen && accountId ? (
        <KnowledgePickerDialog
          accountId={accountId}
          selectedIds={referencedPages.map((page) => page.id)}
          onToggle={(page) =>
            setReferencedPages((current) =>
              current.some((item) => item.id === page.id)
                ? current.filter((item) => item.id !== page.id)
                : current.length >= 3
                  ? current
                  : [...current, page],
            )
          }
          onClear={() => setReferencedPages([])}
          onClose={() => setKnowledgePickerOpen(false)}
        />
      ) : null}
    </div>
  )
}

export default Composer
