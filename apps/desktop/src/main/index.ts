import { organizationIpcChannels } from '@velin/contracts/organization'
import { requestOrganization } from './knowledge/organization-client'
import { workspaceIpcChannels } from '@velin/contracts/knowledge-workspace'
import { knowledgeAssetIpcChannels } from '@velin/contracts/knowledge-asset'
import {
  readKnowledgeAsset,
  saveKnowledgeAsset,
  uploadKnowledgeAsset,
} from './knowledge/asset-client'
import { requestKnowledgeWorkspace } from './knowledge/workspace-client'
import { handleIpc } from './ipc-handler'
import { installLogStreamGuards } from './logging'
import { isDevelopment } from './runtime'
import { createAuthStateSync } from './auth/auth-state-sync'
import { checkForUpdates } from './updates'
import { mainWindowOptions } from './window-options'
import { loadWindowState, watchWindowState } from './window-state'
import {
  installRendererSecurity,
  isTrustedRendererUrl,
} from './renderer-security'
import { release as systemRelease } from 'node:os'
import { isValidDisplayName } from '@velin/contracts/policy'
import { errorMessage, UserFacingError } from '@velin/contracts/error-copy'
import {
  chatAttachmentDeleteRequestSchema,
  chatAttachmentPickRequestSchema,
  chatAttachmentStatusRequestSchema,
  chatAttachmentUploadCancelSchema,
  chatAttachmentUploadRequestSchema,
  chatHistoryDeleteRequestSchema,
  chatPendingAttachmentsRequestSchema,
  chatHistoryLoadRequestSchema,
  chatOrderRequestSchema,
  chatListRequestSchema,
  chatRenameRequestSchema,
  chatRequestSchema,
  chatStopRequestSchema,
} from '@velin/contracts/chat-validation'
import { isRecord } from '@velin/contracts/value'
import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron'
import type {
  IpcMainEvent,
  IpcMainInvokeEvent,
  MenuItemConstructorOptions,
} from 'electron'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chatIpcChannels, type ChatEvent } from '@velin/contracts/chat-protocol'
import {
  appMenuIpcChannels,
  type AppMenuAction,
} from '@velin/contracts/app-menu-protocol'
import { windowIpcChannels } from '@velin/contracts/window-protocol'
import { ChatRuntime } from './chat/chat-runtime'
import { ChatHistoryClient } from './chat/history-client'
import { ChatAttachmentClient } from './chat/attachment-client'
import { ChatMemoryClient } from './chat/memory-client'
import {
  memoryIpcChannels,
  memoryActionSchema,
  conversationVersionRequestSchema,
} from '@velin/contracts/memory'
import {
  authClient,
  credentialScope,
  serviceUrl,
  getAuthenticatedUser,
  getInitialAuthenticatedUser,
  requestDesktopAuthentication,
  subscribeAuthenticatedUser,
  signOutAuthenticatedUser,
  updateDisplayName,
  listAuthenticatedSessions,
  revokeOtherSessions,
  revokeSessionById,
} from './auth/auth-client'
import { fetchAvatarImage, uploadAvatar } from './auth/avatar'
import {
  authIpcChannels,
  type AuthFlow,
  type AuthIntent,
} from '@velin/contracts/auth-protocol'

const currentDirectory = dirname(fileURLToPath(import.meta.url))
const developmentUrl = isDevelopment
  ? process.env.VITE_DEV_SERVER_URL
  : undefined
const developmentOrigin = developmentUrl
  ? new URL(developmentUrl).origin
  : undefined
const productionEntryPath = join(currentDirectory, '../dist/index.html')
const productionEntryUrl = pathToFileURL(productionEntryPath).href
const onChatUnauthorized = () => {
  credentialScope.invalidate()
  chatRuntime.stopAll()
  emitAuthState({ user: null, reason: 'session-expired' })
}
const chatRuntime = new ChatRuntime(onChatUnauthorized)
const chatHistory = new ChatHistoryClient(onChatUnauthorized)
const chatMemory = new ChatMemoryClient(onChatUnauthorized)
const chatAttachments = new ChatAttachmentClient(onChatUnauthorized)

let mainWindow: BrowserWindow | null = null
let unsavedClosePending = false
let appQuitting = false
let pendingAppMenuAction: AppMenuAction | null = null

app.setName('Velin')
installLogStreamGuards()

// 同一用户数据目录只允许一个应用实例；重复启动时把现有窗口带到前台，
// 避免 Dock 出现第二个图标，也避免两个进程分别维护登录与编辑状态。
const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) app.quit()
else
  app.on('second-instance', () => {
    if (!mainWindow) {
      if (app.isReady()) createWindow()
      return
    }
    if (mainWindow.isMinimized()) mainWindow.restore()
    app.focus({ steal: true })
    mainWindow.show()
    mainWindow.focus()
  })

// 检查与发送之间窗口可能刚好销毁；该竞态不能打断 Main 的其他生命周期处理。
function sendWindowEvent(
  contents: Electron.WebContents,
  channel: string,
  payload: unknown,
) {
  try {
    if (contents.isDestroyed()) return
    contents.send(channel, payload)
  } catch {
    // 窗口已关闭时丢弃事件；下一次窗口加载会重新读取所需状态。
  }
}

function emitAppMenuAction(action: AppMenuAction) {
  const targetWindow = BrowserWindow.getFocusedWindow() ?? mainWindow

  if (!targetWindow) {
    pendingAppMenuAction = action
    createWindow()
    return
  }

  if (targetWindow.webContents.isLoadingMainFrame()) {
    pendingAppMenuAction = action
    return
  }

  sendWindowEvent(targetWindow.webContents, appMenuIpcChannels.action, action)
}

const authStateSync = createAuthStateSync(getAuthenticatedUser, (state) => {
  if (mainWindow) {
    sendWindowEvent(mainWindow.webContents, authIpcChannels.stateChanged, state)
  }
})
const emitAuthState = authStateSync.emit
const refreshAuthState = authStateSync.refresh
subscribeAuthenticatedUser((user) => emitAuthState({ user }))

function registerAuthIpcHandlers() {
  handleIpc(authIpcChannels.getState, async (event) => ({
    user: isTrustedRenderer(event) ? await getInitialAuthenticatedUser() : null,
  }))

  handleIpc(authIpcChannels.requestSignIn, async (event, intent, flow) => {
    if (
      !isTrustedRenderer(event) ||
      (intent !== 'sign-in' && intent !== 'sign-up') ||
      (flow !== 'browser' && flow !== 'manual-code')
    ) {
      return
    }

    const effectiveFlow: AuthFlow =
      flow === 'manual-code' ||
      isDevelopment ||
      !app.isDefaultProtocolClient('com.velin.desktop')
        ? 'manual-code'
        : 'browser'

    await requestDesktopAuthentication(intent as AuthIntent, effectiveFlow)
    return effectiveFlow
  })

  handleIpc(authIpcChannels.authenticateCode, async (event, payload) => {
    if (!isTrustedRenderer(event) || typeof payload !== 'string') {
      return
    }

    const code = payload.trim()

    if (code.length === 0 || code.length > 4096) {
      throw new UserFacingError('授权码格式无效。')
    }

    const result = await authClient.authenticate({ token: code })

    if (result.error) {
      throw new UserFacingError(errorMessage(result.error, '授权码验证失败。'))
    }
  })

  handleIpc(authIpcChannels.signOut, async (event) => {
    if (!isTrustedRenderer(event)) {
      return
    }

    await signOutAuthenticatedUser()
    chatRuntime.stopAll()
    emitAuthState({ user: null })
  })

  handleIpc(authIpcChannels.openSecuritySettings, async (event) => {
    if (!isTrustedRenderer(event)) {
      return
    }

    await shell.openExternal(`${serviceUrl}/security`, { activate: true })
  })

  handleIpc(authIpcChannels.updateDisplayName, async (event, payload) => {
    if (!isTrustedRenderer(event) || typeof payload !== 'string') {
      return
    }

    const name = payload.trim()

    if (!isValidDisplayName(name)) {
      throw new UserFacingError('用户名需为 1–32 个可见字符。')
    }

    await updateDisplayName(name)
    await refreshAuthState()
  })

  handleIpc(authIpcChannels.uploadAvatar, async (event, payload) => {
    if (!isTrustedRenderer(event)) {
      return
    }

    if (!(payload instanceof Uint8Array)) {
      throw new UserFacingError('头像数据无效，请重新裁剪。')
    }

    await uploadAvatar(payload)
    await refreshAuthState()
  })

  handleIpc(authIpcChannels.fetchAvatarImage, async (event, payload) => {
    if (!isTrustedRenderer(event)) {
      return
    }

    if (typeof payload !== 'string') {
      throw new UserFacingError('头像地址无效。')
    }

    return fetchAvatarImage(payload)
  })

  handleIpc(authIpcChannels.listSessions, async (event) => {
    if (!isTrustedRenderer(event)) {
      return []
    }

    return listAuthenticatedSessions()
  })

  handleIpc(authIpcChannels.revokeSession, async (event, payload) => {
    if (!isTrustedRenderer(event) || typeof payload !== 'string') {
      return
    }

    await revokeSessionById(payload)
  })

  handleIpc(authIpcChannels.revokeOtherSessions, async (event) => {
    if (!isTrustedRenderer(event)) {
      return
    }

    await revokeOtherSessions()
    await refreshAuthState()
  })
}

function installApplicationMenu() {
  const template: MenuItemConstructorOptions[] = [
    {
      label: 'Velin',
      submenu: [
        {
          label: '设置',
          accelerator: 'CommandOrControl+,',
          click: () => emitAppMenuAction('open-settings'),
        },
        {
          label: '检查更新',
          click: () => void checkForUpdates(),
        },
        {
          label: '退出登录',
          click: () => emitAppMenuAction('sign-out'),
        },
        { type: 'separator' },
        { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '文件',
      submenu: [
        {
          label: '新建对话',
          accelerator: 'CommandOrControl+N',
          click: () => emitAppMenuAction('new-conversation'),
        },
        { type: 'separator' },
        { role: 'close', label: '关闭窗口' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '拷贝' },
        { role: 'paste', label: '粘贴' },
        { role: 'pasteAndMatchStyle', label: '粘贴并匹配样式' },
        { role: 'delete', label: '删除' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '显示',
      submenu: [
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '切换全屏' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        { type: 'separator' },
        { role: 'front', label: '前置全部窗口' },
      ],
    },
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isTrustedRenderer(event: IpcMainEvent | IpcMainInvokeEvent) {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    return false
  }

  try {
    const senderFrame = event.senderFrame

    if (!senderFrame || senderFrame !== mainWindow.webContents.mainFrame) {
      return false
    }

    return isTrustedRendererUrl(
      senderFrame.url,
      productionEntryUrl,
      developmentOrigin,
    )
  } catch {
    return false
  }
}

function emitChatEvent(sender: Electron.WebContents, event: ChatEvent) {
  sendWindowEvent(sender, chatIpcChannels.event, event)
}

function emitError(
  sender: Electron.WebContents,
  requestId: string,
  conversationId: string,
  message: string,
) {
  emitChatEvent(sender, {
    type: 'error',
    requestId,
    conversationId,
    message,
  })
}

function registerChatIpcHandlers() {
  handleIpc(memoryIpcChannels.read, async (event) => {
    if (!isTrustedRenderer(event)) throw new UserFacingError('请求来源无效。')
    return chatMemory.read()
  })
  handleIpc(memoryIpcChannels.update, async (event, payload) => {
    if (!isTrustedRenderer(event)) throw new UserFacingError('请求来源无效。')
    const parsed = memoryActionSchema.safeParse(payload)
    if (!parsed.success) throw new UserFacingError('记忆内容无效。')
    return chatMemory.update(parsed.data)
  })
  handleIpc(memoryIpcChannels.versions, async (event, payload) => {
    if (!isTrustedRenderer(event)) throw new UserFacingError('请求来源无效。')
    const parsed = conversationVersionRequestSchema.safeParse(payload)
    if (!parsed.success) throw new UserFacingError('版本请求无效。')
    return chatMemory.versions(parsed.data)
  })
  handleIpc(memoryIpcChannels.restoreVersion, async (event, payload) => {
    if (!isTrustedRenderer(event)) throw new UserFacingError('请求来源无效。')
    const parsed = conversationVersionRequestSchema.safeParse(payload)
    if (!parsed.success || !parsed.data.versionId)
      throw new UserFacingError('版本请求无效。')
    await chatMemory.restore(parsed.data)
  })
  handleIpc(chatIpcChannels.listConversations, async (event, payload) => {
    if (!isTrustedRenderer(event)) throw new UserFacingError('请求来源无效。')
    const parsed = chatListRequestSchema.safeParse(payload ?? {})
    if (!parsed.success) throw new UserFacingError('对话列表参数无效。')
    return chatHistory.listConversations(parsed.data)
  })

  handleIpc(chatIpcChannels.loadConversation, async (event, payload) => {
    if (!isTrustedRenderer(event)) {
      throw new UserFacingError('请求来源无效。')
    }

    const parsed = chatHistoryLoadRequestSchema.safeParse(payload)

    if (!parsed.success) {
      throw new UserFacingError('对话请求格式无效。')
    }

    return chatHistory.loadConversation(parsed.data)
  })

  handleIpc(chatIpcChannels.deleteConversation, async (event, payload) => {
    if (!isTrustedRenderer(event)) {
      throw new UserFacingError('请求来源无效。')
    }

    const parsed = chatHistoryDeleteRequestSchema.safeParse(payload)

    if (!parsed.success) {
      throw new UserFacingError('对话请求格式无效。')
    }

    await chatHistory.deleteConversation(parsed.data)
  })

  handleIpc(chatIpcChannels.renameConversation, async (event, payload) => {
    if (!isTrustedRenderer(event)) {
      throw new UserFacingError('请求来源无效。')
    }

    const parsed = chatRenameRequestSchema.safeParse(payload)

    if (!parsed.success) {
      throw new UserFacingError('对话请求格式无效。')
    }

    return chatHistory.renameConversation(parsed.data)
  })

  handleIpc(chatIpcChannels.reorderConversations, async (event, payload) => {
    if (!isTrustedRenderer(event)) {
      throw new UserFacingError('请求来源无效。')
    }

    const parsed = chatOrderRequestSchema.safeParse(payload)

    if (!parsed.success) {
      throw new UserFacingError('对话请求格式无效。')
    }

    await chatHistory.reorderConversations(parsed.data)
  })

  handleIpc(
    chatIpcChannels.pickAttachments,
    async (event, payload: unknown) => {
      if (!isTrustedRenderer(event)) {
        throw new UserFacingError('请求来源无效。')
      }

      const parsed = chatAttachmentPickRequestSchema.safeParse(payload)
      if (!parsed.success) {
        throw new UserFacingError('附件请求格式无效。')
      }

      return chatAttachments.pick(
        parsed.data.kind,
        parsed.data.remaining,
        BrowserWindow.getFocusedWindow() ?? mainWindow,
        parsed.data.accountId,
        parsed.data.conversationId,
        (progress) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send(
              chatIpcChannels.attachmentUploadProgress,
              progress,
            )
          }
        },
      )
    },
  )

  handleIpc(
    chatIpcChannels.listPendingAttachments,
    async (event, payload: unknown) => {
      if (!isTrustedRenderer(event)) {
        throw new UserFacingError('请求来源无效。')
      }

      const parsed = chatPendingAttachmentsRequestSchema.safeParse(payload)
      if (!parsed.success) {
        throw new UserFacingError('附件请求格式无效。')
      }
      return chatAttachments.listPending(parsed.data.conversationId)
    },
  )

  handleIpc(
    chatIpcChannels.uploadAttachment,
    async (event, payload: unknown) => {
      if (!isTrustedRenderer(event) || !isRecord(payload)) {
        throw new UserFacingError('附件请求格式无效。')
      }

      const source =
        typeof payload.filePath === 'string' && payload.filePath.length > 0
          ? { filePath: payload.filePath }
          : payload.bytes instanceof Uint8Array
            ? { bytes: payload.bytes }
            : null
      if (!source) {
        throw new UserFacingError('附件数据无效。')
      }
      if (
        typeof payload.uploadId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          payload.uploadId,
        )
      ) {
        throw new UserFacingError('附件请求格式无效。')
      }

      const parsed = chatAttachmentUploadRequestSchema.safeParse({
        accountId: payload.accountId,
        name: payload.name,
        mimeType: payload.mimeType,
        ...(payload.pageRange !== undefined
          ? { pageRange: payload.pageRange }
          : {}),
        ...(payload.conversationId !== undefined
          ? { conversationId: payload.conversationId }
          : {}),
      })
      if (!parsed.success) {
        throw new UserFacingError('附件请求格式无效。')
      }

      return chatAttachments.upload(
        {
          accountId: parsed.data.accountId,
          name: parsed.data.name,
          mimeType: parsed.data.mimeType,
          uploadId: payload.uploadId,
          pageRange: parsed.data.pageRange,
          conversationId: parsed.data.conversationId,
          ...source,
        },
        (progress) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send(
              chatIpcChannels.attachmentUploadProgress,
              progress,
            )
          }
        },
      )
    },
  )

  handleIpc(
    chatIpcChannels.cancelAttachmentUpload,
    async (event, payload: unknown) => {
      if (!isTrustedRenderer(event)) {
        throw new UserFacingError('请求来源无效。')
      }

      const parsed = chatAttachmentUploadCancelSchema.safeParse(payload)
      if (!parsed.success) {
        throw new UserFacingError('附件请求格式无效。')
      }

      chatAttachments.cancelUpload(parsed.data.uploadId)
    },
  )

  handleIpc(
    chatIpcChannels.attachmentStatus,
    async (event, payload: unknown) => {
      if (!isTrustedRenderer(event)) {
        throw new UserFacingError('请求来源无效。')
      }

      const parsed = chatAttachmentStatusRequestSchema.safeParse(payload)
      if (!parsed.success) {
        throw new UserFacingError('附件请求格式无效。')
      }
      return chatAttachments.getStatus(parsed.data.attachmentId)
    },
  )

  handleIpc(
    chatIpcChannels.deleteAttachment,
    async (event, payload: unknown) => {
      if (!isTrustedRenderer(event)) {
        throw new UserFacingError('请求来源无效。')
      }

      const parsed = chatAttachmentDeleteRequestSchema.safeParse(payload)
      if (!parsed.success) {
        throw new UserFacingError('附件请求格式无效。')
      }

      await chatAttachments.delete(parsed.data.attachmentId)
    },
  )

  handleIpc(chatIpcChannels.openExternalLink, async (event, value: unknown) => {
    if (
      !isTrustedRenderer(event) ||
      typeof value !== 'string' ||
      value.length > 2048
    ) {
      return
    }

    let externalUrl: URL
    try {
      externalUrl = new URL(value)
    } catch {
      return
    }

    if (
      (externalUrl.protocol === 'https:' || externalUrl.protocol === 'http:') &&
      !externalUrl.username &&
      !externalUrl.password
    ) {
      await shell.openExternal(externalUrl.href, { activate: true })
    }
  })

  ipcMain.on(chatIpcChannels.send, (event, payload: unknown) => {
    if (!isTrustedRenderer(event)) {
      return
    }

    const parsed = chatRequestSchema.safeParse(payload)

    if (!parsed.success) {
      const payloadRecord = isRecord(payload) ? payload : {}
      const requestId = isNonEmptyString(payloadRecord.requestId)
        ? payloadRecord.requestId
        : crypto.randomUUID()
      const conversationId = isNonEmptyString(payloadRecord.conversationId)
        ? payloadRecord.conversationId
        : 'unknown-conversation'

      emitError(event.sender, requestId, conversationId, '聊天请求格式无效。')
      return
    }

    const request = parsed.data
    const started = chatRuntime.start(request, (chatEvent) => {
      emitChatEvent(event.sender, chatEvent)
    })

    if (!started) {
      emitError(
        event.sender,
        request.requestId,
        request.conversationId,
        '该对话正在生成回复，请先停止当前请求。',
      )
    }
  })

  ipcMain.on(chatIpcChannels.stop, (event, payload: unknown) => {
    if (!isTrustedRenderer(event)) {
      return
    }

    const parsed = chatStopRequestSchema.safeParse(payload)

    if (parsed.success) {
      chatRuntime.stop(parsed.data.requestId, parsed.data.conversationId)
    }
  })
}

function emitFullScreenState() {
  if (mainWindow) {
    sendWindowEvent(
      mainWindow.webContents,
      windowIpcChannels.fullScreenChanged,
      mainWindow.isFullScreen(),
    )
  }
}

function registerWindowIpcHandlers() {
  handleIpc(windowIpcChannels.discardAndClose, (event) => {
    if (!isTrustedRenderer(event) || !unsavedClosePending || !mainWindow) return
    unsavedClosePending = false
    const shouldQuit = appQuitting
    mainWindow.destroy()
    if (shouldQuit) app.quit()
  })
  handleIpc(windowIpcChannels.cancelUnsavedClose, (event) => {
    if (!isTrustedRenderer(event)) return
    unsavedClosePending = false
    appQuitting = false
  })
  handleIpc(windowIpcChannels.checkForUpdates, async (event) => {
    if (!isTrustedRenderer(event)) return
    await checkForUpdates()
  })
  handleIpc(windowIpcChannels.getFullScreenState, (event) => {
    return isTrustedRenderer(event)
      ? (mainWindow?.isFullScreen() ?? false)
      : false
  })
}

function createWindow() {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
    return
  }
  const savedWindowState = loadWindowState()
  mainWindow = new BrowserWindow({
    ...mainWindowOptions(join(currentDirectory, 'preload.cjs')),
    width: savedWindowState.width,
    height: savedWindowState.height,
    ...(savedWindowState.x !== undefined && savedWindowState.y !== undefined
      ? { x: savedWindowState.x, y: savedWindowState.y }
      : {}),
  })
  if (savedWindowState.maximized) mainWindow.maximize()
  watchWindowState(mainWindow)

  // 原生编辑与文本选择右键菜单（输入区剪切/复制/粘贴/拼写纠错，正文复制）。
  mainWindow.webContents.on('context-menu', (_event, params) => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    const hasSelection = params.selectionText.trim().length > 0
    if (!params.isEditable && !hasSelection) return
    const template: Electron.MenuItemConstructorOptions[] = []
    if (params.isEditable && params.dictionarySuggestions.length > 0) {
      for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
        template.push({
          label: suggestion,
          click: () => mainWindow?.webContents.replaceMisspelling(suggestion),
        })
      }
      template.push({ type: 'separator' })
    }
    if (params.isEditable) {
      template.push(
        { label: '撤销', role: 'undo', enabled: params.editFlags.canUndo },
        { label: '重做', role: 'redo', enabled: params.editFlags.canRedo },
        { type: 'separator' },
        { label: '剪切', role: 'cut', enabled: params.editFlags.canCut },
        { label: '复制', role: 'copy', enabled: params.editFlags.canCopy },
        { label: '粘贴', role: 'paste', enabled: params.editFlags.canPaste },
        {
          label: '粘贴为纯文本',
          role: 'pasteAndMatchStyle',
          enabled: params.editFlags.canPaste,
        },
        { type: 'separator' },
        {
          label: '全选',
          role: 'selectAll',
          enabled: params.editFlags.canSelectAll,
        },
      )
    } else if (hasSelection) {
      template.push(
        { label: '复制', role: 'copy' },
        { label: '全选', role: 'selectAll' },
      )
    }
    if (template.length > 0) {
      Menu.buildFromTemplate(template).popup({ window: mainWindow })
    }
  })

  mainWindow.webContents.on('will-prevent-unload', () => {
    unsavedClosePending = true
    if (mainWindow)
      sendWindowEvent(
        mainWindow.webContents,
        windowIpcChannels.unsavedCloseRequested,
        undefined,
      )
  })
  mainWindow.on('closed', () => {
    unsavedClosePending = false
    chatRuntime.stopAll()
    mainWindow = null
  })
  mainWindow.on('enter-full-screen', emitFullScreenState)
  mainWindow.on('leave-full-screen', emitFullScreenState)
  mainWindow.on('focus', () => void refreshAuthState())
  mainWindow.webContents.on('did-finish-load', () => {
    emitFullScreenState()

    if (pendingAppMenuAction && mainWindow) {
      const action = pendingAppMenuAction
      pendingAppMenuAction = null
      sendWindowEvent(mainWindow.webContents, appMenuIpcChannels.action, action)
    }
  })
  mainWindow.on('page-title-updated', (event) => event.preventDefault())

  installRendererSecurity(
    mainWindow,
    (url) => isTrustedRendererUrl(url, productionEntryUrl, developmentOrigin),
    () => chatRuntime.stopAll(),
  )

  if (developmentUrl) {
    void mainWindow.loadURL(developmentUrl)
  } else {
    void mainWindow.loadFile(productionEntryPath)
  }
}

handleIpc(workspaceIpcChannels.execute, async (event, payload) => {
  if (!isTrustedRenderer(event))
    throw new UserFacingError('知识库请求来源无效。')
  return requestKnowledgeWorkspace(payload, onChatUnauthorized)
})

handleIpc(knowledgeAssetIpcChannels.upload, async (event, payload) => {
  if (!isTrustedRenderer(event))
    throw new UserFacingError('页面附件请求来源无效。')
  return uploadKnowledgeAsset(payload, onChatUnauthorized)
})

handleIpc(knowledgeAssetIpcChannels.read, async (event, payload) => {
  if (!isTrustedRenderer(event))
    throw new UserFacingError('页面附件请求来源无效。')
  return readKnowledgeAsset(payload, onChatUnauthorized)
})

handleIpc(knowledgeAssetIpcChannels.save, async (event, payload) => {
  if (!isTrustedRenderer(event))
    throw new UserFacingError('页面附件请求来源无效。')
  return saveKnowledgeAsset(payload, onChatUnauthorized, mainWindow)
})

handleIpc(organizationIpcChannels.execute, async (event, payload) => {
  if (!isTrustedRenderer(event))
    throw new UserFacingError('组织管理请求来源无效。')
  return requestOrganization(payload, onChatUnauthorized)
})

registerChatIpcHandlers()
registerWindowIpcHandlers()
registerAuthIpcHandlers()

authClient.setupMain({
  getWindow: () => mainWindow,
  bridges: false,
  // 显式配置各能力；传入配置对象后，库不会自动启用省略的 scheme/csp。
  scheme: !isDevelopment,
  csp: false,
})

if (singleInstance)
  void app.whenReady().then(() => {
    if (
      !isDevelopment &&
      process.platform === 'win32' &&
      Number(systemRelease().split('.')[2] ?? 0) < 22000
    ) {
      dialog.showErrorBox(
        '系统版本不受支持',
        'Velin 需要 Windows 11 或更新版本。',
      )
      app.quit()
      return
    }
    installApplicationMenu()
    createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow()
      }
    })
  })

app.on('before-quit', () => {
  appQuitting = true
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' || appQuitting) {
    app.quit()
  }
})
