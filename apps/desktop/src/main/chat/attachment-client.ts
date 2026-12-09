import {
  attachmentExtensions,
  attachmentLimits,
  attachmentMimeType,
  attachmentUploadHeaders,
  formatByteSize,
  imageExtensions,
  isImageMimeType,
  type MessageAttachment,
} from '@velin/contracts/attachments'
import {
  chatAttachmentUploadResponseSchema,
  chatPendingAttachmentsResponseSchema,
} from '@velin/contracts/chat-validation'
import { errorMessage, UserFacingError } from '@velin/contracts/error-copy'
import { isRecord } from '@velin/contracts/value'
import { BrowserWindow, dialog } from 'electron'
import type { OpenDialogOptions } from 'electron'
import { randomUUID } from 'node:crypto'
import { open, stat } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import type {
  ChatAttachmentPickResult,
  ChatAttachmentUploadProgress,
} from '@velin/contracts/chat-protocol'
import { credentialScope, serviceUrl } from '../auth/auth-client'

const requestTimeoutMs = 120_000
const uploadChunkBytes = 256 * 1024
const progressIntervalMs = 250

class UploadCanceledError extends Error {}

function parseAttachmentResponse(value: unknown) {
  const parsed = chatAttachmentUploadResponseSchema.safeParse(value)
  if (!parsed.success) {
    throw new UserFacingError('附件返回的数据不完整，请重新添加。')
  }
  return parsed.data.attachment
}

function parsePendingAttachmentsResponse(value: unknown) {
  const parsed = chatPendingAttachmentsResponseSchema.safeParse(value)
  if (!parsed.success) {
    throw new UserFacingError('未发送附件返回的数据不完整，请稍后重试。')
  }
  return parsed.data.attachments
}

type UploadSource = { filePath: string } | { bytes: Uint8Array }

type UploadInput = {
  accountId: string
  name: string
  mimeType: string
  uploadId: string
  pageRange?: string
  conversationId?: string
} & UploadSource

export class ChatAttachmentClient {
  private readonly onUnauthorized: () => void
  private readonly activeUploads = new Map<string, AbortController>()

  constructor(onUnauthorized: () => void) {
    this.onUnauthorized = onUnauthorized
  }

  private async request(
    path: string,
    init: RequestInit,
    scope = credentialScope.capture(),
    timeoutMs = requestTimeoutMs,
    uploadSignal?: AbortSignal,
  ) {
    if (!scope.isCurrent()) {
      throw new UserFacingError('登录状态已变化，请重新添加附件。')
    }
    const response = await fetch(`${serviceUrl}${path}`, {
      ...init,
      headers: {
        ...init.headers,
        Cookie: scope.cookie,
      },
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.any([
        scope.signal,
        AbortSignal.timeout(timeoutMs),
        ...(uploadSignal ? [uploadSignal] : []),
      ]),
    })

    if (!scope.isCurrent()) {
      await response.body?.cancel().catch(() => {})
      throw new UserFacingError('登录状态已变化，请重新添加附件。')
    }
    if (response.status === 401) {
      await response.body?.cancel().catch(() => {})
      if (scope.isCurrent()) this.onUnauthorized()
      throw new UserFacingError('登录状态已过期，请重新登录。')
    }

    return response
  }

  private fileStream(
    filePath: string,
    sizeBytes: number,
    progress: ChatAttachmentUploadProgress | undefined,
    onProgress?: (progress: ChatAttachmentUploadProgress) => void,
  ) {
    const handlePromise = open(filePath, 'r')
    let closed = false
    const close = async () => {
      if (closed) return
      closed = true
      await (await handlePromise).close().catch(() => {})
    }
    let position = 0
    let lastReport = 0
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const handle = await handlePromise
          const buffer = new Uint8Array(uploadChunkBytes)
          const { bytesRead } = await handle.read(
            buffer,
            0,
            buffer.length,
            position,
          )
          if (bytesRead === 0) {
            await close()
            controller.close()
            return
          }
          position += bytesRead
          const now = Date.now()
          if (
            progress &&
            onProgress &&
            (now - lastReport >= progressIntervalMs || position >= sizeBytes)
          ) {
            lastReport = now
            onProgress({ ...progress, transferred: position })
          }
          controller.enqueue(buffer.subarray(0, bytesRead))
        } catch (error) {
          await close()
          controller.error(error)
        }
      },
      async cancel() {
        await close()
      },
    })
  }

  async upload(
    input: UploadInput,
    onProgress?: (progress: ChatAttachmentUploadProgress) => void,
    scope = credentialScope.capture(),
  ): Promise<MessageAttachment> {
    const safeName = basename(input.name).slice(0, 200)
    const expectedMimeType = attachmentMimeType(safeName)
    if (!expectedMimeType || expectedMimeType !== input.mimeType) {
      throw new UserFacingError('不支持这种文件类型。')
    }
    const isImage = isImageMimeType(input.mimeType)

    let sizeBytes: number
    let body: RequestInit['body']
    let duplex: 'half' | undefined
    if ('filePath' in input) {
      if (!isAbsolute(input.filePath)) {
        throw new UserFacingError('请选择本地文件后再添加。')
      }
      const info = await stat(input.filePath)
      if (!info.isFile()) throw new UserFacingError('请选择文件。')
      sizeBytes = info.size
      if (sizeBytes === 0) throw new UserFacingError('文件为空，无法添加。')
      // 同一个读取流既上传又上报进度，不在 Main 中缓冲整份文件。
      const stream = this.fileStream(
        input.filePath,
        sizeBytes,
        {
          uploadId: input.uploadId,
          name: safeName,
          transferred: 0,
          total: sizeBytes,
        },
        onProgress,
      )
      body = stream
      duplex = 'half'
    } else {
      // 剪贴板图片或超长粘贴自动转存的纯文本没有本地路径，仅接受受尺寸约束的内存字节。
      const isPastedText = input.mimeType === 'text/plain'
      if (!isImage && !isPastedText)
        throw new UserFacingError('请选择本地文件后再添加。')
      sizeBytes = input.bytes.byteLength
      if (sizeBytes === 0) throw new UserFacingError('文件为空，无法添加。')
      if (sizeBytes > attachmentLimits.imageBytes) {
        throw new UserFacingError(
          `粘贴内容过大，不能超过 ${formatByteSize(attachmentLimits.imageBytes)}。`,
        )
      }
      body = input.bytes
    }

    if (isImage && sizeBytes > attachmentLimits.imageBytes) {
      throw new UserFacingError(
        `图片过大，单张不能超过 ${formatByteSize(attachmentLimits.imageBytes)}。`,
      )
    }
    if (!isImage && sizeBytes > attachmentLimits.fileBytes) {
      throw new UserFacingError(
        `文件过大，单个文件不能超过 ${formatByteSize(attachmentLimits.fileBytes)}。`,
      )
    }

    const headers: Record<string, string> = {
      'content-type': 'application/octet-stream',
      'content-length': String(sizeBytes),
      [attachmentUploadHeaders.accountId]: input.accountId,
      [attachmentUploadHeaders.fileName]: encodeURIComponent(safeName),
    }
    if (input.pageRange) {
      headers[attachmentUploadHeaders.pageRange] = encodeURIComponent(
        input.pageRange,
      )
    }
    if (input.conversationId) {
      headers[attachmentUploadHeaders.conversationId] = input.conversationId
    }

    if (this.activeUploads.has(input.uploadId)) {
      throw new UserFacingError('附件请求重复。')
    }
    const controller = new AbortController()
    this.activeUploads.set(input.uploadId, controller)
    let response: Response
    try {
      response = await this.request(
        '/api/chat/attachments',
        { method: 'POST', headers, body, ...(duplex ? { duplex } : {}) },
        scope,
        attachmentLimits.uploadTimeoutMs,
        controller.signal,
      )
    } catch (error) {
      if (controller.signal.aborted) throw new UploadCanceledError()
      throw error
    } finally {
      this.activeUploads.delete(input.uploadId)
    }

    if (!response.ok) {
      const responseBody: unknown = await response.json().catch(() => null)
      const fallback =
        response.status === 413
          ? isImage
            ? `图片过大，单张不能超过 ${formatByteSize(attachmentLimits.imageBytes)}。`
            : `文件过大，单个文件不能超过 ${formatByteSize(attachmentLimits.fileBytes)}。`
          : '添加文件失败，请稍后重试。'
      throw new UserFacingError(errorMessage(responseBody, fallback))
    }

    return parseAttachmentResponse(await response.json().catch(() => null))
  }

  cancelUpload(uploadId: string) {
    this.activeUploads.get(uploadId)?.abort()
  }

  async listPending(conversationId?: string) {
    const query = conversationId
      ? `?conversationId=${encodeURIComponent(conversationId)}`
      : ''
    const response = await this.request(`/api/chat/attachments${query}`, {
      method: 'GET',
    })
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null)
      throw new UserFacingError(errorMessage(body, '读取未发送附件失败。'))
    }
    return parsePendingAttachmentsResponse(
      await response.json().catch(() => null),
    )
  }

  async pick(
    kind: 'file' | 'image',
    remaining: number,
    window: BrowserWindow | null,
    accountId: string,
    conversationId?: string,
    onProgress?: (progress: ChatAttachmentUploadProgress) => void,
  ): Promise<ChatAttachmentPickResult> {
    const scope = credentialScope.capture()
    const wantsImage = kind === 'image'
    const options: OpenDialogOptions = {
      properties: ['openFile', 'multiSelections'],
      filters: [
        wantsImage
          ? { name: '图片', extensions: [...imageExtensions] }
          : { name: '文本、代码与 PDF', extensions: [...attachmentExtensions] },
      ],
    }
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) {
      return { attachments: [] }
    }

    const errors: string[] = []
    const paths = result.filePaths.slice(0, remaining)
    if (result.filePaths.length > remaining) {
      errors.push(`最多还能添加 ${remaining} 个文件。`)
    }

    const attachments: MessageAttachment[] = []
    for (const path of paths) {
      if (!scope.isCurrent()) {
        throw new UserFacingError('登录状态已变化，请重新添加附件。')
      }
      try {
        const name = basename(path)
        const mimeType = attachmentMimeType(name)
        if (!mimeType || isImageMimeType(mimeType) !== wantsImage) {
          throw new UserFacingError(
            wantsImage ? '请选择图片文件。' : '不支持这种文件类型。',
          )
        }
        attachments.push(
          await this.upload(
            {
              name,
              mimeType,
              filePath: path,
              accountId,
              uploadId: randomUUID(),
              ...(conversationId ? { conversationId } : {}),
            },
            onProgress,
            scope,
          ),
        )
      } catch (error) {
        // 用户主动取消不进入错误汇总；其余文件继续上传。
        if (error instanceof UploadCanceledError) continue
        // 文件系统和网络错误可能是英文诊断信息；显示边界只透出明确的本地化反馈。
        errors.push(
          error instanceof UserFacingError
            ? error.message
            : '添加文件失败，请稍后重试。',
        )
      }
    }

    return {
      attachments,
      ...(errors.length > 0 ? { error: [...new Set(errors)].join(' ') } : {}),
    }
  }

  async getStatus(attachmentId: string) {
    const response = await this.request(
      `/api/chat/attachments/${encodeURIComponent(attachmentId)}`,
      { method: 'GET' },
    )
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null)
      throw new UserFacingError(errorMessage(body, '读取附件状态失败。'))
    }
    return parseAttachmentResponse(await response.json().catch(() => null))
  }

  async delete(attachmentId: string) {
    const response = await this.request(
      `/api/chat/attachments/${encodeURIComponent(attachmentId)}`,
      { method: 'DELETE' },
    )
    if (response.status === 204 || response.status === 404) {
      await response.body?.cancel().catch(() => {})
      return
    }

    const body: unknown = await response.json().catch(() => null)
    if (!isRecord(body)) {
      throw new UserFacingError('移除附件失败，请稍后重试。')
    }
    throw new UserFacingError(errorMessage(body, '移除附件失败，请稍后重试。'))
  }
}
