import type { z } from 'zod'
import type {
  chatAttachmentDeleteRequestSchema,
  chatAttachmentPickRequestSchema,
  chatAttachmentStatusRequestSchema,
  chatAttachmentUploadCancelSchema,
  chatAttachmentUploadRequestSchema,
  chatEventSchema,
  chatPendingAttachmentsRequestSchema,
  chatHistoryDeleteRequestSchema,
  chatHistoryLoadRequestSchema,
  chatOrderRequestSchema,
  chatListRequestSchema,
  chatRenameRequestSchema,
  chatRequestSchema,
  chatStopRequestSchema,
} from './chat-validation.js'
import type { MessageAttachment } from './chat.js'

export const chatIpcChannels = {
  send: 'velin:chat:send',
  event: 'velin:chat:event',
  stop: 'velin:chat:stop',
  openExternalLink: 'velin:chat:open-external-link',
  listConversations: 'velin:chat:list-conversations',
  loadConversation: 'velin:chat:load-conversation',
  deleteConversation: 'velin:chat:delete-conversation',
  renameConversation: 'velin:chat:rename-conversation',
  reorderConversations: 'velin:chat:reorder-conversations',
  pickAttachments: 'velin:chat:pick-attachments',
  listPendingAttachments: 'velin:chat:list-pending-attachments',
  uploadAttachment: 'velin:chat:upload-attachment',
  cancelAttachmentUpload: 'velin:chat:cancel-attachment-upload',
  attachmentUploadProgress: 'velin:chat:attachment-upload-progress',
  attachmentStatus: 'velin:chat:attachment-status',
  deleteAttachment: 'velin:chat:delete-attachment',
} as const

export type SendMessageRequest = z.infer<typeof chatRequestSchema>
export type StopMessageRequest = z.infer<typeof chatStopRequestSchema>
export type ChatHistoryLoadRequest = z.infer<
  typeof chatHistoryLoadRequestSchema
>
export type ChatHistoryDeleteRequest = z.infer<
  typeof chatHistoryDeleteRequestSchema
>
export type ChatRenameRequest = z.infer<typeof chatRenameRequestSchema>
export type ChatOrderRequest = z.infer<typeof chatOrderRequestSchema>
export type ChatListRequest = z.infer<typeof chatListRequestSchema>
export type ChatAttachmentPickRequest = z.infer<
  typeof chatAttachmentPickRequestSchema
>
export type ChatAttachmentUploadMetadata = z.infer<
  typeof chatAttachmentUploadRequestSchema
>
// Renderer 只把用户选择的 File 交给 preload；真实路径由 webUtils 在 preload 内解析，
// 不会进入页面上下文，也不会把整个文件读成 Uint8Array 再跨 IPC 传输。
export type ChatAttachmentUploadRequest = ChatAttachmentUploadMetadata & {
  uploadId: string
  file: File
}
// 文件选择/拖动有真实路径时由 Main 直接从磁盘流式读取；剪贴板图片没有路径，
// 只允许 ≤5MB 的图片字节作为受限回退。
export type ChatAttachmentUploadIpcRequest = ChatAttachmentUploadMetadata & {
  uploadId: string
} & ({ filePath: string } | { bytes: Uint8Array })
export type ChatAttachmentUploadCancelRequest = z.infer<
  typeof chatAttachmentUploadCancelSchema
>
export type ChatAttachmentUploadProgress = {
  uploadId: string
  name: string
  transferred: number
  total: number
}
export type ChatPendingAttachmentsRequest = z.infer<
  typeof chatPendingAttachmentsRequestSchema
>
export type ChatAttachmentStatusRequest = z.infer<
  typeof chatAttachmentStatusRequestSchema
>
export type ChatAttachmentDeleteRequest = z.infer<
  typeof chatAttachmentDeleteRequestSchema
>
export type ChatAttachmentPickResult = {
  attachments: MessageAttachment[]
  error?: string
}

export type ChatEvent = z.infer<typeof chatEventSchema>
