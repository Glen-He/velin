import { WorkspaceBoundary } from './features/knowledge/WorkspaceBoundary'
import { usePreferences } from './features/preferences/usePreferences'
import { useSidebar } from './features/shell/useSidebar'
import { useChat } from './features/chat/useChat'
import { useChatHistory } from './features/chat/useChatHistory'
import {
  chatDraftStorageKey,
  storeChatDraft,
  pruneChatDrafts,
} from './features/chat/draft-storage'
import { SidebarResizeHandle } from './components/SidebarResizeHandle'
import { preferenceStorageKeys } from './features/preferences/storage'
import { SidebarToggle } from './components/SidebarToggle'
import { CommandPalette } from './components/CommandPalette'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import KnowledgeWorkspace from './features/knowledge/KnowledgeWorkspace'
import type { CSSProperties } from 'react'
import ChatView from './features/chat/ChatView'
import ConversationSidebar from './features/conversations/ConversationSidebar'
import { RenameConversationDialog } from './features/conversations/RenameConversationDialog'
import SettingsView from './features/settings/SettingsView'
import { SettingsNavigation } from './features/settings/SettingsNavigation'
import AuthView from './features/auth/AuthView'
import { ConfirmationDialog } from '@velin/ui/ConfirmationDialog.tsx'
import type { AuthUser } from '@velin/contracts/auth-protocol'
import type { MessageAttachment } from '@velin/contracts/chat'
import type { AuthFlow, AuthIntent } from '@velin/contracts/auth-protocol'
import type { SettingsSection } from './features/settings/types'

type AppView = 'chat' | 'settings' | 'knowledge'

function App() {
  const applicationSidebar = useSidebar()
  const {
    isSidebarOpen,
    isSidebarResizing,
    isSidebarAnimating,
    isEdgeRevealArmed,
    isFullScreen,
    preferredSidebarWidth,
    peekSidebar,
    toggleSidebar,
    isSidebarPeeking,
  } = applicationSidebar
  const [signOutDialogOpen, setSignOutDialogOpen] = useState(false)
  const [pendingDeleteConversationId, setPendingDeleteConversationId] =
    useState<string | null>(null)
  const [pendingRenameConversationId, setPendingRenameConversationId] =
    useState<string | null>(null)
  const applicationSidebarPanel = useRef<HTMLDivElement>(null)
  const knowledgeSidebar = useSidebar({
    storageKey: preferenceStorageKeys.knowledgeSidebarWidth,
    minimumWidth: 260,
    maximumWidth: 420,
    watchFullScreen: false,
    getMaximumWidth: () =>
      Math.max(
        260,
        window.innerWidth - (isSidebarOpen ? preferredSidebarWidth : 0) - 322,
      ),
  })
  const [knowledgeDirty, setKnowledgeDirty] = useState(false)
  const [unsavedCloseOpen, setUnsavedCloseOpen] = useState(false)
  useEffect(
    () =>
      window.velin.window.subscribeUnsavedCloseRequest(() =>
        setUnsavedCloseOpen(true),
      ),
    [],
  )
  const [appView, setAppView] = useState<AppView>('chat')
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const [requestedKnowledgeDocumentId, setRequestedKnowledgeDocumentId] =
    useState<string | null>(null)
  const previousViewRef = useRef<'chat' | 'knowledge'>('chat')
  const openKnowledge = () => {
    if (isSidebarPeeking) applicationSidebar.showSidebar()
    // 窄窗口进入双侧栏知识库时自动收起应用侧栏，保证正文编辑区有充足可读宽度。
    if (window.innerWidth < 1100 && applicationSidebar.isSidebarOpen) {
      applicationSidebar.hideSidebar()
    }
    setAppView('knowledge')
  }
  const openKnowledgeDocument = (documentId: string) => {
    setRequestedKnowledgeDocumentId(documentId)
    openKnowledge()
  }
  const openSettings = () => {
    if (appView !== 'settings') previousViewRef.current = appView
    if (!applicationSidebar.isSidebarOpen) applicationSidebar.showSidebar()
    setAppView('settings')
  }
  const closeSettings = () => {
    setAppView(previousViewRef.current)
  }
  useEffect(() => {
    document.documentElement.dataset.platform = window.velin.window.platform
  }, [])
  const shortcutContextRef = useRef({
    isAuthViewOpen: false,
    commandPaletteOpen: false,
    toggleSidebar: () => {},
    openKnowledge: () => {},
  })
  useEffect(() => {
    const handleGlobalShortcuts = (event: KeyboardEvent) => {
      const current = shortcutContextRef.current
      if (current.isAuthViewOpen) return
      const primary =
        window.velin.window.platform === 'darwin'
          ? event.metaKey && !event.ctrlKey
          : event.ctrlKey && !event.metaKey
      if (!primary || event.altKey || event.shiftKey) return
      const key = event.key.toLowerCase()
      const hasOpenDialog = Boolean(document.querySelector('dialog[open]'))
      if (key === 'k') {
        if (hasOpenDialog && !current.commandPaletteOpen) return
        event.preventDefault()
        setCommandPaletteOpen((open) => !open)
        return
      }
      if (hasOpenDialog) return
      if (key === '\\') {
        event.preventDefault()
        current.toggleSidebar()
        return
      }
      if (key === '1') {
        event.preventDefault()
        setAppView('chat')
        return
      }
      if (key === '2') {
        event.preventDefault()
        current.openKnowledge()
      }
    }
    window.addEventListener('keydown', handleGlobalShortcuts)
    return () => window.removeEventListener('keydown', handleGlobalShortcuts)
  }, [])
  useEffect(() => {
    if (appView !== 'settings') return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (document.querySelector('dialog[open]')) return
      event.preventDefault()
      setAppView(previousViewRef.current)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [appView])
  const [chatScope, setChatScope] = useState(0)
  const [authUser, setAuthUser] = useState<AuthUser | null>(null)
  const [authError, setAuthError] = useState<string | null>(null)
  const [authNotice, setAuthNotice] = useState<string | null>(null)
  const [isAuthViewOpen, setIsAuthViewOpen] = useState(false)
  const [isOpeningAuthBrowser, setIsOpeningAuthBrowser] = useState(false)
  const [settingsSection, setSettingsSection] =
    useState<SettingsSection>('general')
  const {
    appearanceMode,
    setAppearanceMode,
    fontScale,
    setFontScale,
    sendOnEnter,
    setSendOnEnter,
    systemInstruction,
    setSystemInstruction,
    edgeRevealEnabled,
    setEdgeRevealEnabled,
    chatModel,
    setChatModel,
    reasoningEffort,
    setReasoningEffort,
  } = usePreferences()
  const {
    conversations,
    activeConversationId,
    conversation: activeConversation,
    request: currentRequest,
    error: currentError,
    history: activeHistory,
    requests,
    store: chat,
  } = useChat()
  const chatHistory = useChatHistory(authUser, chat, activeConversationId)
  // 服务端按账号只允许一个生成请求；另一会话生成时当前会话只读发送区。
  const isAccountBusy =
    currentRequest === undefined && Object.keys(requests).length > 0
  const pendingDeleteConversation = conversations.find(
    (conversation) => conversation.id === pendingDeleteConversationId,
  )
  const pendingRenameConversation = conversations.find(
    (conversation) => conversation.id === pendingRenameConversationId,
  )
  const setActiveConversationId = chat.select
  const authenticatedUserIdRef = useRef<string | null>(null)
  const unsavedCloseOpenRef = useRef(false)
  useLayoutEffect(() => {
    unsavedCloseOpenRef.current = unsavedCloseOpen
    shortcutContextRef.current = {
      isAuthViewOpen,
      commandPaletteOpen,
      toggleSidebar: applicationSidebar.toggleSidebar,
      openKnowledge,
    }
  })
  useEffect(() => {
    pruneChatDrafts()
    const timer = window.setInterval(pruneChatDrafts, 60_000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    let isDisposed = false
    let receivedStateEvent = false

    const applyAuthUser = (user: AuthUser | null) => {
      const previousUserId = authenticatedUserIdRef.current
      if (previousUserId && previousUserId !== user?.id) {
        setSignOutDialogOpen(false)
        setCommandPaletteOpen(false)
        setRequestedKnowledgeDocumentId(null)
        setPendingDeleteConversationId(null)
        setPendingRenameConversationId(null)
        if (unsavedCloseOpenRef.current) {
          setUnsavedCloseOpen(false)
          void window.velin.window.cancelUnsavedClose().catch(() => {})
        }
        chat.reset()
        setChatScope((value) => value + 1)
      }
      authenticatedUserIdRef.current = user?.id ?? null
      setAuthUser(user)
    }

    const unsubscribeState = window.velin.auth.subscribe(({ user, reason }) => {
      if (isDisposed) {
        return
      }

      receivedStateEvent = true
      applyAuthUser(user)
      if (reason === 'session-expired') {
        setAuthError(null)
        setAuthNotice('登录状态已失效，请重新登录后继续对话。')
        setIsAuthViewOpen(true)
        setIsOpeningAuthBrowser(false)
      } else if (user) {
        setAuthError(null)
        setAuthNotice(null)
        setIsAuthViewOpen(false)
        setIsOpeningAuthBrowser(false)
      }
    })
    const unsubscribeErrors = window.velin.auth.subscribeErrors((error) => {
      if (isDisposed) {
        return
      }

      setAuthError(error.message)
      setIsOpeningAuthBrowser(false)
    })

    void window.velin.auth
      .getState()
      .then(({ user }) => {
        if (!isDisposed && !receivedStateEvent) {
          applyAuthUser(user)
        }
      })
      .catch(() => {
        if (!isDisposed) {
          setAuthError('暂时无法连接认证服务，请确认本地服务已经启动。')
        }
      })

    return () => {
      isDisposed = true
      unsubscribeState()
      unsubscribeErrors()
    }
  }, [chat])

  useEffect(() => {
    return window.velin.menu.subscribe((action) => {
      if (action === 'open-settings') {
        setAppView((current) => {
          if (current !== 'settings') previousViewRef.current = current
          return 'settings'
        })
        applicationSidebar.showSidebar()
        return
      }

      if (action === 'sign-out') {
        if (authenticatedUserIdRef.current) setSignOutDialogOpen(true)
        return
      }

      setActiveConversationId(null)
      setAppView('chat')
    })
  }, [applicationSidebar, setActiveConversationId])

  async function handleRequestSignIn(
    intent: AuthIntent = 'sign-in',
    flow: AuthFlow = 'browser',
  ) {
    setAuthError(null)
    setIsOpeningAuthBrowser(true)

    try {
      return await window.velin.auth.requestSignIn(intent, flow)
    } catch {
      setAuthError('无法打开系统浏览器，请稍后重试。')
      return null
    } finally {
      setIsOpeningAuthBrowser(false)
    }
  }

  async function handleSignOut() {
    setAuthError(null)

    try {
      await window.velin.auth.signOut()
      setAuthUser(null)
      setIsAuthViewOpen(false)
      setAppView('chat')
    } catch {
      throw new Error('退出登录失败，请检查网络后重试。')
    }
  }

  async function handleAuthenticateCode(code: string) {
    setAuthError(null)
    await window.velin.auth.authenticateCode(code)
  }

  function openAuthView(notice: string | null = null) {
    setAuthError(null)
    setAuthNotice(notice)
    setIsAuthViewOpen(true)
  }

  // 对话属于登录后的能力：未登录时不发送请求，直接把认证页带到用户面前。
  function ensureSignedIn() {
    if (authUser) {
      return true
    }

    openAuthView('请先登录或注册，再开始对话。')
    return false
  }

  function handleNewConversation() {
    if (!ensureSignedIn()) return
    chat.select(null)
    setAppView('chat')
  }
  const handleDeleteConversation = (conversationId: string) =>
    setPendingDeleteConversationId(conversationId)
  async function handleConfirmDeleteConversation() {
    const conversationId = pendingDeleteConversationId
    if (!conversationId) return
    await chatHistory.deleteConversation(conversationId)
    // 会话删除后服务端待发送附件会级联清理，本地文字草稿也不应继续滞留。
    storeChatDraft(
      chatDraftStorageKey(authUser?.id ?? null, conversationId),
      '',
    )
  }
  const handleRenameConversation = (conversationId: string) =>
    setPendingRenameConversationId(conversationId)
  const handleReorderConversation = chatHistory.reorderConversations
  const sendOptions = {
    model: chatModel,
    reasoningEffort,
    ...(systemInstruction.trim()
      ? { systemInstruction: systemInstruction.trim() }
      : {}),
  }
  function handleSendMessage(
    content: string,
    attachments: MessageAttachment[],
    knowledgeDocumentIds: string[] = [],
  ) {
    return (
      ensureSignedIn() &&
      chat.send(content, {
        ...sendOptions,
        attachments,
        ...(knowledgeDocumentIds.length > 0 ? { knowledgeDocumentIds } : {}),
      })
    )
  }
  function handleEditMessage(
    conversationId: string,
    messageId: string,
    content: string,
  ) {
    return (
      ensureSignedIn() &&
      chat.edit(conversationId, messageId, content, sendOptions)
    )
  }
  function handleRegenerateMessage(conversationId: string, messageId: string) {
    return (
      ensureSignedIn() &&
      chat.regenerate(conversationId, messageId, sendOptions)
    )
  }
  const handleStopMessage = chat.stop

  const authView = isAuthViewOpen ? (
    <AuthView
      errorMessage={authError}
      isOpeningBrowser={isOpeningAuthBrowser}
      noticeMessage={authNotice}
      onAuthenticateCode={handleAuthenticateCode}
      onClose={() => {
        setAuthError(null)
        setAuthNotice(null)
        setIsAuthViewOpen(false)
      }}
      onOpenAuthorizationPage={() =>
        void handleRequestSignIn('sign-in', 'manual-code')
      }
      onRegister={() => handleRequestSignIn('sign-up')}
      onSignIn={() => handleRequestSignIn('sign-in')}
    />
  ) : null

  const appShellClassName = [
    'app-shell',
    `is-${appView}-view`,
    isSidebarOpen ? '' : 'is-sidebar-collapsed',
    isFullScreen ? 'is-full-screen' : '',
    isSidebarResizing ? 'is-sidebar-resizing' : '',
    isSidebarAnimating ? 'is-sidebar-animating' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <>
      {authView}
      <CommandPalette
        open={commandPaletteOpen && !isAuthViewOpen}
        conversations={conversations}
        onClose={() => setCommandPaletteOpen(false)}
        onNewConversation={handleNewConversation}
        onOpenKnowledge={openKnowledge}
        onOpenSettings={openSettings}
        onToggleSidebar={toggleSidebar}
        onSelectConversation={(id) => {
          setActiveConversationId(id)
          setAppView('chat')
        }}
      />
      {unsavedCloseOpen ? (
        <ConfirmationDialog
          title="文档尚未保存"
          confirmLabel="放弃并关闭"
          onClose={() => {
            setUnsavedCloseOpen(false)
            void window.velin.window.cancelUnsavedClose()
          }}
          onConfirm={() => window.velin.window.discardAndClose()}
        >
          仍有修改尚未确认保存。取消可返回软件继续编辑；放弃并关闭会丢失未保存的修改。
        </ConfirmationDialog>
      ) : null}
      {signOutDialogOpen && authUser ? (
        <ConfirmationDialog
          key={authUser.id}
          title="退出登录"
          confirmLabel="退出登录"
          pendingLabel="退出中…"
          failureMessage="退出登录失败，请检查网络后重试。"
          onClose={() => setSignOutDialogOpen(false)}
          onConfirm={handleSignOut}
        >
          确认要退出当前账号吗？当前登录会话将被移除。
          {knowledgeDirty
            ? '知识文档还有未保存的修改，退出会丢失这些修改。'
            : ''}
        </ConfirmationDialog>
      ) : null}
      {pendingRenameConversation && pendingRenameConversationId ? (
        <RenameConversationDialog
          key={pendingRenameConversationId}
          initialTitle={pendingRenameConversation.title}
          onClose={() => setPendingRenameConversationId(null)}
          onSave={(title) =>
            chatHistory.renameConversation(pendingRenameConversation.id, title)
          }
        />
      ) : null}
      {pendingDeleteConversation && pendingDeleteConversationId ? (
        <ConfirmationDialog
          key={pendingDeleteConversationId}
          title="删除对话"
          confirmLabel="删除"
          pendingLabel="删除中…"
          failureMessage="删除对话失败，请稍后重试。"
          onClose={() => setPendingDeleteConversationId(null)}
          onConfirm={handleConfirmDeleteConversation}
        >
          确认要删除“{pendingDeleteConversation.title}”吗？删除后无法恢复。
        </ConfirmationDialog>
      ) : null}
      <div
        hidden={isAuthViewOpen}
        inert={isAuthViewOpen}
        className={appShellClassName}
        onPointerMove={(event) => {
          if (
            isSidebarPeeking &&
            event.target instanceof Element &&
            !event.target.closest(
              '[data-navigation-surface],[data-navigation-trigger]',
            )
          ) {
            applicationSidebar.handleSidebarPointerLeave()
          }
        }}
        onPointerLeave={(event) => {
          if (
            !(event.relatedTarget instanceof Element) ||
            !event.relatedTarget.closest('[data-navigation-surface]')
          ) {
            applicationSidebar.handleSidebarPointerLeave()
          }
        }}
        style={
          { '--sidebar-width': `${preferredSidebarWidth}px` } as CSSProperties
        }
      >
        <div className="window-titlebar">
          <div className="window-titlebar-drag-surface" aria-hidden="true" />
          <SidebarToggle
            expanded={isSidebarOpen}
            preview={isSidebarPeeking}
            controls="sidebar-panel"
            label={
              isSidebarPeeking
                ? '固定应用侧栏'
                : isSidebarOpen
                  ? '收起应用侧栏'
                  : '展开应用侧栏'
            }
            onToggle={toggleSidebar}
          />
        </div>
        {!isSidebarOpen &&
        isEdgeRevealArmed &&
        edgeRevealEnabled &&
        appView !== 'knowledge' ? (
          <div
            className="sidebar-edge-reveal no-drag"
            aria-hidden="true"
            onPointerEnter={peekSidebar}
          />
        ) : null}
        <div
          ref={applicationSidebarPanel}
          className="sidebar-panel"
          id="sidebar-panel"
          data-navigation-surface
          aria-hidden={!isSidebarOpen}
          inert={!isSidebarOpen}
        >
          <div className="sidebar-surface-stack">
            <div
              className="workspace-surface conversation-sidebar-surface"
              data-view-active={appView !== 'settings'}
              aria-hidden={appView === 'settings'}
              inert={appView === 'settings'}
            >
              <ConversationSidebar
                key={authUser?.id ?? 'guest'}
                isActive={appView !== 'settings'}
                conversations={
                  chatHistory.searchConversations ??
                  chatHistory.listConversations
                }
                hasMore={chatHistory.hasMoreConversations}
                isLoadingMore={chatHistory.isLoadingMoreConversations}
                isOrderSaving={chatHistory.isOrderSaving}
                onLoadMore={chatHistory.loadMoreConversations}
                onSearchQueryChange={chatHistory.searchList}
                searchQuery={chatHistory.searchQuery}
                activeConversationId={
                  appView === 'chat' ? activeConversationId : null
                }
                streamingConversationIds={Object.keys(requests)}
                knowledgeActive={appView === 'knowledge'}
                authUser={authUser}
                isHistoryLoading={chatHistory.listStatus === 'loading'}
                historyError={
                  chatHistory.listStatus === 'error'
                    ? chatHistory.listError
                    : null
                }
                orderError={chatHistory.orderError}
                onRetryHistory={chatHistory.retryList}
                onRetryOrder={chatHistory.retryOrder}
                onNewConversation={handleNewConversation}
                onDeleteConversation={handleDeleteConversation}
                onRenameConversation={handleRenameConversation}
                onOpenKnowledge={openKnowledge}
                onOpenSettings={openSettings}
                onSignIn={() => openAuthView()}
                onSignOut={() => setSignOutDialogOpen(true)}
                onReorderConversation={handleReorderConversation}
                onSelectConversation={(id) => {
                  setActiveConversationId(id)
                  setAppView('chat')
                }}
              />
            </div>
            <div
              className="workspace-surface settings-sidebar-surface"
              data-view-active={appView === 'settings'}
              aria-hidden={appView !== 'settings'}
              inert={appView !== 'settings'}
            >
              <SettingsNavigation
                activeSection={settingsSection}
                onBack={closeSettings}
                onSectionChange={setSettingsSection}
              />
            </div>
          </div>
        </div>
        <SidebarResizeHandle
          sidebar={applicationSidebar}
          panelRef={applicationSidebarPanel}
          controls="sidebar-panel"
          label="调整应用侧栏宽度"
        />
        <div className="main-content">
          <div className="content-surface-stack">
            <div
              className="workspace-surface chat-content-surface"
              data-view-active={appView === 'chat'}
              aria-hidden={appView !== 'chat'}
              inert={appView !== 'chat'}
            >
              <ChatView
                key={chatScope}
                accountId={authUser?.id ?? null}
                conversation={activeConversation}
                errorMessage={currentError}
                isStreaming={currentRequest !== undefined}
                isAccountBusy={isAccountBusy}
                sendOnEnter={sendOnEnter}
                chatModel={chatModel}
                reasoningEffort={reasoningEffort}
                onChatModelChange={setChatModel}
                onReasoningEffortChange={setReasoningEffort}
                historyStatus={activeHistory?.status}
                historyError={activeHistory?.error}
                hasEarlierMessages={activeHistory?.hasMore ?? false}
                isLoadingEarlier={chatHistory.isLoadingEarlier}
                earlierError={chatHistory.earlierError}
                onLoadEarlier={chatHistory.loadEarlier}
                onRetryHistory={chatHistory.retryActiveHistory}
                onRestoreVersion={chatHistory.restoreVersion}
                onEditMessage={handleEditMessage}
                onRegenerateMessage={handleRegenerateMessage}
                onSendMessage={handleSendMessage}
                onOpenKnowledgeDocument={openKnowledgeDocument}
                onStopMessage={handleStopMessage}
              />
            </div>
            <div
              className="workspace-surface knowledge-content-surface"
              data-view-active={appView === 'knowledge'}
              aria-hidden={appView !== 'knowledge'}
              inert={appView !== 'knowledge'}
            >
              <WorkspaceBoundary>
                <KnowledgeWorkspace
                  key={authUser?.id ?? 'guest'}
                  accountId={authUser?.id ?? null}
                  isActive={appView === 'knowledge'}
                  sidebar={knowledgeSidebar}
                  onDirtyChange={setKnowledgeDirty}
                  onSignIn={() => openAuthView()}
                  requestedDocumentId={requestedKnowledgeDocumentId}
                  onRequestedDocumentHandled={() =>
                    setRequestedKnowledgeDocumentId(null)
                  }
                />
              </WorkspaceBoundary>
            </div>
            <div
              className="workspace-surface settings-content-surface"
              data-view-active={appView === 'settings'}
              aria-hidden={appView !== 'settings'}
              inert={appView !== 'settings'}
            >
              <SettingsView
                isActive={appView === 'settings'}
                activeSection={settingsSection}
                appearanceMode={appearanceMode}
                authUser={authUser}
                edgeRevealEnabled={edgeRevealEnabled}
                fontScale={fontScale}
                sendOnEnter={sendOnEnter}
                systemInstruction={systemInstruction}
                onAppearanceModeChange={setAppearanceMode}
                onChangeDisplayName={(name) =>
                  window.velin.auth.updateDisplayName(name)
                }
                onUploadAvatar={(image) =>
                  window.velin.auth.uploadAvatar(image)
                }
                onEdgeRevealEnabledChange={setEdgeRevealEnabled}
                onFontScaleChange={setFontScale}
                onOpenSecuritySettings={() =>
                  void window.velin.auth.openSecuritySettings().catch(() => {})
                }
                onSignIn={() => openAuthView()}
                onSendOnEnterChange={setSendOnEnter}
                onSystemInstructionChange={setSystemInstruction}
                onSignOut={() => setSignOutDialogOpen(true)}
              />
            </div>
          </div>
        </div>
      </div>
    </>
  )
}

export default App
