import {
  attachmentLimits,
  attachmentMimeType,
  formatByteSize,
} from '@velin/contracts/attachments'
import type { VelinApi } from '@velin/contracts/velin-api'
import type { MessageAttachment } from '@velin/contracts/chat'

const mimeExtensions: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'text/plain': 'txt',
  'text/markdown': 'md',
}

// 剪贴板截图等来源可能缺少文件扩展名；根据真实 MIME 补全受支持的后缀。
export function normalizeUploadFileName(file: Pick<File, 'name' | 'type'>) {
  const raw = file.name.trim()
  if (raw && attachmentMimeType(raw)) return raw
  const extension = mimeExtensions[file.type.toLowerCase()]
  if (!extension) return raw
  const stem =
    raw.replace(/\.+$/, '') ||
    (file.type.startsWith('image/') ? 'screenshot' : 'pasted')
  return `${stem}.${extension}`
}

// 每个异步边界都检查所属输入框的生命周期，避免切换账号后继续提交下一份文件。
export async function uploadFiles(
  selected: {
    file: File
    isImage: boolean
    uploadId: string
  }[],
  options: {
    accountId: string
    signal: AbortSignal
    conversationId?: string
    upload: VelinApi['chat']['uploadAttachment']
    isCanceled: (uploadId: string) => boolean
    onUploaded: (attachment: MessageAttachment, uploadId: string) => void
    onError: (error: unknown) => void
    onSettled: (input: { isImage: boolean; uploadId: string }) => void
  },
) {
  for (const { file, isImage, uploadId } of selected) {
    if (options.signal.aborted) return
    try {
      const normalizedName = normalizeUploadFileName(file)
      const mimeType = attachmentMimeType(normalizedName)
      if (!mimeType) throw new Error('不支持这种文件类型。')
      if (file.size === 0) throw new Error('文件为空，无法添加。')
      if (isImage && file.size > attachmentLimits.imageBytes)
        throw new Error(
          `图片过大，单张不能超过 ${formatByteSize(attachmentLimits.imageBytes)}。`,
        )
      if (!isImage && file.size > attachmentLimits.fileBytes)
        throw new Error(
          `文件过大，单个文件不能超过 ${formatByteSize(attachmentLimits.fileBytes)}。`,
        )
      if (options.signal.aborted) return
      const attachment = await options.upload({
        accountId: options.accountId,
        name: normalizedName,
        mimeType,
        uploadId,
        file,
        ...(options.conversationId
          ? { conversationId: options.conversationId }
          : {}),
      })
      if (options.signal.aborted) return
      options.onUploaded(attachment, uploadId)
    } catch (error) {
      if (options.signal.aborted) return
      if (!options.isCanceled(uploadId)) options.onError(error)
    } finally {
      if (!options.signal.aborted) options.onSettled({ isImage, uploadId })
    }
  }
}
