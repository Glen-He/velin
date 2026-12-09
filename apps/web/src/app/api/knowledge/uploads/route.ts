import {
  attachmentMimeType,
  attachmentUploadHeaders,
  isImageMimeType,
} from '@velin/contracts/attachments'
import { knowledgePolicy } from '@velin/contracts/knowledge'
import { knowledgeApi } from '@/lib/knowledge/api'
import { jsonResponse } from '@/lib/http/response'
import {
  storeAttachment,
  listPendingAttachments,
  ChatAttachmentAccessError,
  ChatAttachmentQuotaError,
  ChatAttachmentValidationError,
} from '@/lib/chat/attachments'
import { AttachmentUploadUnavailableError } from '@/lib/chat/attachment-errors'
import {
  AttachmentUploadIncompleteError,
  AttachmentUploadTooLargeError,
} from '@/lib/chat/attachment-upload'
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const GET = knowledgeApi(async (_request, userId) =>
  jsonResponse({
    attachments: await listPendingAttachments(userId, undefined, 'knowledge'),
  }),
)
export const POST = knowledgeApi(
  async (request, userId) => {
    const sizeBytes = Number(request.headers.get('content-length'))
    let name = ''
    try {
      name = decodeURIComponent(
        request.headers.get(attachmentUploadHeaders.fileName) ?? '',
      )
    } catch {
      return jsonResponse({ message: '文件名无效。' }, 400)
    }
    const mimeType = attachmentMimeType(name)
    if (
      request.headers.get('content-type')?.split(';', 1)[0].trim() !==
        'application/octet-stream' ||
      !name ||
      name.length > 200 ||
      !mimeType ||
      isImageMimeType(mimeType)
    )
      return jsonResponse({ message: '请上传受支持的文档。' }, 400)
    if (request.headers.get(attachmentUploadHeaders.accountId) !== userId)
      return jsonResponse({ message: '登录状态已变化，请重新选择文件。' }, 409)
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0)
      return jsonResponse({ message: '文件大小无效。' }, 411)
    if (sizeBytes > knowledgePolicy.fileBytes)
      return jsonResponse({ message: '公司文件不能超过 50 MiB。' }, 413)
    try {
      return jsonResponse({
        attachment: await storeAttachment(userId, {
          name,
          sizeBytes,
          request,
          purpose: 'knowledge',
        }),
      })
    } catch (error) {
      void request.body?.cancel().catch(() => {})
      if (error instanceof AttachmentUploadTooLargeError)
        return jsonResponse({ message: '文件大小与声明不符。' }, 413)
      if (error instanceof AttachmentUploadIncompleteError)
        return jsonResponse(
          { message: '上传中断或内容不完整，请重试。' },
          error.interrupted ? 408 : 400,
        )
      if (error instanceof ChatAttachmentQuotaError)
        return jsonResponse({ message: error.message }, 429)
      if (error instanceof AttachmentUploadUnavailableError)
        return jsonResponse({ message: error.message }, 503)
      if (error instanceof ChatAttachmentValidationError)
        return jsonResponse({ message: error.message }, 400)
      if (error instanceof ChatAttachmentAccessError)
        return jsonResponse({ message: error.message }, 404)
      throw error
    }
  },
  { rawBody: true },
)
