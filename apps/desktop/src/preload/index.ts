import { organizationIpcChannels } from '@velin/contracts/organization'
import { workspaceIpcChannels } from '@velin/contracts/knowledge-workspace'
import type { KnowledgeAssetKind } from '@velin/contracts/knowledge-asset'
import {
  knowledgeAssetIpcChannels,
  knowledgeAssetSizeLimit,
} from '@velin/contracts/knowledge-asset'
import { attachmentLimits } from '@velin/contracts/attachments'
import { invoke } from './invoke'
import {
  memoryIpcChannels,
  type MemoryAction,
  type ConversationVersionRequest,
} from '@velin/contracts/memory'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import {
  appMenuIpcChannels,
  type AppMenuAction,
} from '@velin/contracts/app-menu-protocol'
import {
  chatIpcChannels,
  type ChatAttachmentDeleteRequest,
  type ChatAttachmentPickRequest,
  type ChatAttachmentStatusRequest,
  type ChatAttachmentUploadCancelRequest,
  type ChatAttachmentUploadIpcRequest,
  type ChatAttachmentUploadProgress,
  type ChatAttachmentUploadRequest,
  type ChatEvent,
  type ChatHistoryDeleteRequest,
  type ChatHistoryLoadRequest,
  type ChatOrderRequest,
  type ChatListRequest,
  type ChatPendingAttachmentsRequest,
  type ChatRenameRequest,
  type SendMessageRequest,
  type StopMessageRequest,
} from '@velin/contracts/chat-protocol'
import type {
  AppMenuActionListener,
  ChatEventListener,
  FullScreenStateListener,
  VelinApi,
} from '@velin/contracts/velin-api'
import { windowIpcChannels } from '@velin/contracts/window-protocol'
import {
  authIpcChannels,
  type AuthError,
  type AuthFlow,
  type AuthIntent,
  type AuthState,
} from '@velin/contracts/auth-protocol'
import type {
  AuthErrorListener,
  AuthStateListener,
} from '@velin/contracts/velin-api'

const assetExtensions: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
}

function assetFileName(file: File) {
  if (file.name.includes('.')) return file.name
  const extension = assetExtensions[file.type]
  return `${file.name || 'attachment'}${extension ? `.${extension}` : ''}`
}

const velinApi: VelinApi = {
  organization: {
    execute: (accountId, command) =>
      invoke(organizationIpcChannels.execute, { accountId, command }),
  },
  knowledge: {
    execute: (accountId, command) =>
      invoke(workspaceIpcChannels.execute, { accountId, command }),
    async uploadAsset(
      accountId: string,
      input: {
        baseId: string
        documentId: string
        kind: KnowledgeAssetKind
        file: File
      },
    ) {
      const payload = {
        accountId,
        baseId: input.baseId,
        documentId: input.documentId,
        kind: input.kind,
        name: assetFileName(input.file),
      }
      const filePath = webUtils.getPathForFile(input.file)
      if (filePath)
        return invoke(knowledgeAssetIpcChannels.upload, {
          ...payload,
          filePath,
        })
      const limit = knowledgeAssetSizeLimit(input.kind)
      if (input.file.size <= 0 || input.file.size > limit) {
        throw new Error(
          input.kind === 'image'
            ? '图片不能超过 5 MB。'
            : '文件不能超过 50 MB。',
        )
      }
      const bytes = new Uint8Array(await input.file.arrayBuffer())
      return invoke(knowledgeAssetIpcChannels.upload, { ...payload, bytes })
    },
    readAsset: (accountId: string, assetId: string) =>
      invoke(knowledgeAssetIpcChannels.read, { accountId, assetId }),
    saveAsset: (accountId: string, assetId: string, name: string) =>
      invoke(knowledgeAssetIpcChannels.save, { accountId, assetId, name }),
  },
  memory: {
    read: () => invoke(memoryIpcChannels.read),
    update: (action: MemoryAction) => invoke(memoryIpcChannels.update, action),
    versions: (input: ConversationVersionRequest) =>
      invoke(memoryIpcChannels.versions, input),
    restoreVersion: (input: ConversationVersionRequest) =>
      invoke(memoryIpcChannels.restoreVersion, input),
  },
  auth: {
    getState() {
      return invoke(authIpcChannels.getState)
    },
    requestSignIn(intent: AuthIntent = 'sign-in', flow: AuthFlow = 'browser') {
      return invoke(authIpcChannels.requestSignIn, intent, flow)
    },
    authenticateCode(code: string) {
      return invoke(authIpcChannels.authenticateCode, code)
    },
    signOut() {
      return invoke(authIpcChannels.signOut)
    },
    openSecuritySettings() {
      return invoke(authIpcChannels.openSecuritySettings)
    },
    updateDisplayName(name: string) {
      return invoke(authIpcChannels.updateDisplayName, name)
    },
    uploadAvatar(image: Uint8Array) {
      return invoke(authIpcChannels.uploadAvatar, image)
    },
    fetchAvatarImage(imageUrl: string) {
      return invoke(authIpcChannels.fetchAvatarImage, imageUrl)
    },
    listSessions() {
      return invoke(authIpcChannels.listSessions)
    },
    revokeSession(sessionId: string) {
      return invoke(authIpcChannels.revokeSession, sessionId)
    },
    revokeOtherSessions() {
      return invoke(authIpcChannels.revokeOtherSessions)
    },
    subscribe(listener: AuthStateListener) {
      const handleState = (
        _event: Electron.IpcRendererEvent,
        state: AuthState,
      ) => listener(state)
      ipcRenderer.on(authIpcChannels.stateChanged, handleState)

      return () => {
        ipcRenderer.removeListener(authIpcChannels.stateChanged, handleState)
      }
    },
    subscribeErrors(listener: AuthErrorListener) {
      const handleError = (
        _event: Electron.IpcRendererEvent,
        error: AuthError,
      ) => listener({ message: error.message })

      ipcRenderer.on(authIpcChannels.internalError, handleError)

      return () => {
        ipcRenderer.removeListener(authIpcChannels.internalError, handleError)
      }
    },
  },
  chat: {
    send(request: SendMessageRequest) {
      ipcRenderer.send(chatIpcChannels.send, request)
    },
    stop(request: StopMessageRequest) {
      ipcRenderer.send(chatIpcChannels.stop, request)
    },
    openExternalLink(url: string) {
      return invoke(chatIpcChannels.openExternalLink, url)
    },
    listConversations(request: ChatListRequest = {}) {
      return invoke(chatIpcChannels.listConversations, request)
    },
    loadConversation(request: ChatHistoryLoadRequest) {
      return invoke(chatIpcChannels.loadConversation, request)
    },
    deleteConversation(request: ChatHistoryDeleteRequest) {
      return invoke(chatIpcChannels.deleteConversation, request)
    },
    renameConversation(request: ChatRenameRequest) {
      return invoke(chatIpcChannels.renameConversation, request)
    },
    reorderConversations(request: ChatOrderRequest) {
      return invoke(chatIpcChannels.reorderConversations, request)
    },
    pickAttachments(request: ChatAttachmentPickRequest) {
      return invoke(chatIpcChannels.pickAttachments, request)
    },
    listPendingAttachments(request: ChatPendingAttachmentsRequest) {
      return invoke(chatIpcChannels.listPendingAttachments, request)
    },
    async uploadAttachment(request: ChatAttachmentUploadRequest) {
      const { file, ...metadata } = request
      // 路径由 webUtils 从用户实际选择的 File 解析，Renderer 既不持有路径也不读取整份文件。
      const filePath = webUtils.getPathForFile(file)
      if (filePath) {
        const payload: ChatAttachmentUploadIpcRequest = {
          ...metadata,
          filePath,
        }
        return invoke(chatIpcChannels.uploadAttachment, payload)
      }
      // 剪贴板图片或自动转附件文本没有文件系统路径；先校验大小上限再读入内存。
      if (file.size <= 0 || file.size > attachmentLimits.imageBytes) {
        throw new Error('剪贴板或临时附件大小超出 5 MB 限制。')
      }
      const bytes = new Uint8Array(await file.arrayBuffer())
      const payload: ChatAttachmentUploadIpcRequest = { ...metadata, bytes }
      return invoke(chatIpcChannels.uploadAttachment, payload)
    },
    cancelAttachmentUpload(request: ChatAttachmentUploadCancelRequest) {
      return invoke(chatIpcChannels.cancelAttachmentUpload, request)
    },
    subscribeAttachmentUploadProgress(
      listener: (progress: ChatAttachmentUploadProgress) => void,
    ) {
      const handle = (
        _event: Electron.IpcRendererEvent,
        progress: ChatAttachmentUploadProgress,
      ) => listener(progress)
      ipcRenderer.on(chatIpcChannels.attachmentUploadProgress, handle)
      return () => {
        ipcRenderer.removeListener(
          chatIpcChannels.attachmentUploadProgress,
          handle,
        )
      }
    },
    getAttachmentStatus(request: ChatAttachmentStatusRequest) {
      return invoke(chatIpcChannels.attachmentStatus, request)
    },
    deleteAttachment(request: ChatAttachmentDeleteRequest) {
      return invoke(chatIpcChannels.deleteAttachment, request)
    },
    subscribe(listener: ChatEventListener) {
      const handleEvent = (
        _event: Electron.IpcRendererEvent,
        event: ChatEvent,
      ) => {
        listener(event)
      }

      ipcRenderer.on(chatIpcChannels.event, handleEvent)

      return () => {
        ipcRenderer.removeListener(chatIpcChannels.event, handleEvent)
      }
    },
  },
  menu: {
    subscribe(listener: AppMenuActionListener) {
      const handleAction = (
        _event: Electron.IpcRendererEvent,
        action: AppMenuAction,
      ) => {
        listener(action)
      }

      ipcRenderer.on(appMenuIpcChannels.action, handleAction)

      return () => {
        ipcRenderer.removeListener(appMenuIpcChannels.action, handleAction)
      }
    },
  },
  window: {
    platform:
      process.platform === 'darwin' || process.platform === 'win32'
        ? process.platform
        : 'linux',
    subscribeUnsavedCloseRequest(listener) {
      const handle = () => listener()
      ipcRenderer.on(windowIpcChannels.unsavedCloseRequested, handle)
      return () => {
        ipcRenderer.removeListener(
          windowIpcChannels.unsavedCloseRequested,
          handle,
        )
      }
    },
    discardAndClose: () => invoke(windowIpcChannels.discardAndClose),
    cancelUnsavedClose: () => invoke(windowIpcChannels.cancelUnsavedClose),
    checkForUpdates: () => invoke(windowIpcChannels.checkForUpdates),
    getFullScreenState() {
      return invoke(windowIpcChannels.getFullScreenState)
    },
    subscribeFullScreenState(listener: FullScreenStateListener) {
      const handleState = (
        _event: Electron.IpcRendererEvent,
        isFullScreen: boolean,
      ) => {
        listener(isFullScreen)
      }

      ipcRenderer.on(windowIpcChannels.fullScreenChanged, handleState)

      return () => {
        ipcRenderer.removeListener(
          windowIpcChannels.fullScreenChanged,
          handleState,
        )
      }
    },
  },
}

contextBridge.exposeInMainWorld('velin', velinApi)
