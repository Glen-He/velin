import {
  attachmentLimits,
  attachmentMimeType,
  attachmentUploadHeaders,
  formatByteSize,
  isImageMimeType,
} from '@velin/contracts/attachments'
import {
  chatAttachmentUploadRequestSchema,
  chatPendingAttachmentsRequestSchema,
} from '@velin/contracts/chat-validation'
import { withApiBoundary } from '@/lib/http/api-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function decodedHeader(request: Request, name: string) {
  const value = request.headers.get(name)
  if (value === null) return null
  try {
    return decodeURIComponent(value)
  } catch {
    return undefined
  }
}

const postHandler = withApiBoundary(
  async (request) => {
    const { chatJson, getChatSession, rejectBrowserChatRequest } = await import(
      '@/lib/chat/api'
    )
    const rejected = rejectBrowserChatRequest(request)
    if (rejected) return rejected

    if (
      request.headers.get('content-type')?.split(';', 1)[0].trim() !==
      'application/octet-stream'
    ) {
      return chatJson({ message: '附件请求格式无效。' }, 400)
    }

    const session = await getChatSession(request)
    if (!session) {
      await request.body?.cancel().catch(() => {})
      return chatJson({ message: '请先登录。' }, 401)
    }

    const accountId = decodedHeader(request, attachmentUploadHeaders.accountId)
    const name = decodedHeader(request, attachmentUploadHeaders.fileName)
    const pageRange = decodedHeader(request, attachmentUploadHeaders.pageRange)
    const conversationId = decodedHeader(
      request,
      attachmentUploadHeaders.conversationId,
    )
    if (
      typeof accountId !== 'string' ||
      typeof name !== 'string' ||
      pageRange === undefined ||
      conversationId === undefined
    ) {
      await request.body?.cancel().catch(() => {})
      return chatJson({ message: '附件请求格式无效。' }, 400)
    }
    const mimeType = attachmentMimeType(name)
    if (!mimeType) {
      await request.body?.cancel().catch(() => {})
      return chatJson({ message: '不支持这种文件类型。' }, 400)
    }

    const parsedRequest = chatAttachmentUploadRequestSchema.safeParse({
      accountId,
      name,
      mimeType,
      ...(pageRange !== null ? { pageRange } : {}),
      ...(conversationId !== null ? { conversationId } : {}),
    })
    if (!parsedRequest.success) {
      await request.body?.cancel().catch(() => {})
      return chatJson({ message: '附件请求格式无效。' }, 400)
    }
    // 新会话没有可校验的所属资源，显式绑定发起选择时的账号，拒绝换号后的迟到上传。
    if (parsedRequest.data.accountId !== session.user.id) {
      await request.body?.cancel().catch(() => {})
      return chatJson({ message: '登录状态已变化，请重新添加附件。' }, 409)
    }

    const contentLength = Number(request.headers.get('content-length'))
    if (!Number.isSafeInteger(contentLength) || contentLength <= 0) {
      await request.body?.cancel().catch(() => {})
      return chatJson({ message: '附件内容长度无效。' }, 411)
    }
    if (contentLength > attachmentLimits.fileBytes) {
      await request.body?.cancel().catch(() => {})
      return chatJson(
        {
          message: `文件过大，单个文件不能超过 ${formatByteSize(attachmentLimits.fileBytes)}。`,
        },
        413,
      )
    }
    if (
      isImageMimeType(mimeType) &&
      contentLength > attachmentLimits.imageBytes
    ) {
      await request.body?.cancel().catch(() => {})
      return chatJson(
        {
          message: `图片过大，单张不能超过 ${formatByteSize(attachmentLimits.imageBytes)}。`,
        },
        413,
      )
    }

    const {
      ChatAttachmentAccessError,
      ChatAttachmentQuotaError,
      ChatAttachmentValidationError,
      storeAttachment,
    } = await import('@/lib/chat/attachments')
    const { AttachmentUploadIncompleteError, AttachmentUploadTooLargeError } =
      await import('@/lib/chat/attachment-upload')
    const { AttachmentUploadUnavailableError } = await import(
      '@/lib/chat/attachment-errors'
    )

    try {
      const attachment = await storeAttachment(session.user.id, {
        name: parsedRequest.data.name,
        sizeBytes: contentLength,
        request,
        pageRange: parsedRequest.data.pageRange,
        conversationId: parsedRequest.data.conversationId,
      })
      return chatJson({ attachment })
    } catch (error) {
      void request.body?.cancel().catch(() => {})
      if (error instanceof AttachmentUploadTooLargeError) {
        return chatJson(
          {
            message: `文件过大，单个文件不能超过 ${formatByteSize(attachmentLimits.fileBytes)}。`,
          },
          413,
        )
      }
      if (error instanceof AttachmentUploadIncompleteError) {
        return chatJson(
          {
            message: request.signal.aborted
              ? '上传已中断，请重新添加。'
              : '附件内容不完整，请重新添加。',
          },
          error.interrupted ? 408 : 400,
        )
      }
      if (error instanceof AttachmentUploadUnavailableError) {
        return chatJson({ message: error.message }, 503)
      }
      if (error instanceof ChatAttachmentValidationError) {
        return chatJson({ message: error.message }, 400)
      }
      if (error instanceof ChatAttachmentQuotaError) {
        return chatJson({ message: error.message }, 429)
      }
      if (error instanceof ChatAttachmentAccessError) {
        return chatJson({ message: error.message }, 404)
      }
      throw error
    }
  },
  { rawBody: true },
)

const getHandler = withApiBoundary(async (request) => {
  const { chatJson, getChatSession, rejectBrowserChatRequest } = await import(
    '@/lib/chat/api'
  )
  const rejected = rejectBrowserChatRequest(request)
  if (rejected) return rejected

  const session = await getChatSession(request)
  if (!session) return chatJson({ message: '请先登录。' }, 401)

  const url = new URL(request.url)
  const conversationIds = url.searchParams.getAll('conversationId')
  if (conversationIds.length > 1) {
    return chatJson({ message: '对话请求格式无效。' }, 400)
  }
  const parsed = chatPendingAttachmentsRequestSchema.safeParse(
    conversationIds.length === 0 ? {} : { conversationId: conversationIds[0] },
  )
  if (!parsed.success) {
    return chatJson({ message: '对话请求格式无效。' }, 400)
  }

  const { listPendingAttachments } = await import('@/lib/chat/attachments')
  const attachments = await listPendingAttachments(
    session.user.id,
    parsed.data.conversationId,
  )
  return chatJson({ attachments })
})

export { getHandler as GET, postHandler as POST }
