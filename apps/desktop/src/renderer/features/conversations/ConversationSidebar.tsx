import { Button } from '@velin/ui/Button.tsx'
import { TruncatedText } from '@velin/ui/TruncatedText.tsx'
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import type { DragEndEvent, DragStartEvent } from '@dnd-kit/core'
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  KnowledgeIcon as BookOpen,
  LoadingIcon as LoaderCircle,
  SignInIcon as LogIn,
  SignOutIcon as LogOut,
  MoreActionsIcon,
  EditIcon as Pencil,
  AddIcon as Plus,
  SearchIcon as Search,
  SettingsIcon as Settings,
  DeleteIcon as Trash2,
  CloseIcon as X,
} from '@velin/ui/icons/index.ts'
import { useRef, useState } from 'react'
import type { CSSProperties, MouseEvent } from 'react'
import type { Conversation } from '@velin/contracts/chat'
import type { AuthUser } from '@velin/contracts/auth-protocol'
import { UserAvatar } from '../account/UserAvatar'
import { ContextMenu } from '../../components/ContextMenu'
import type { ContextAnchor } from '../../components/ContextMenu'

type ConversationSidebarProps = {
  conversations: Conversation[]
  activeConversationId: string | null
  streamingConversationIds?: readonly string[]
  authUser: AuthUser | null
  isHistoryLoading: boolean
  hasMore: boolean
  isLoadingMore: boolean
  isOrderSaving: boolean
  onLoadMore: () => void
  onSearchQueryChange: (query: string) => void
  searchQuery: string
  historyError: string | null
  orderError: string | null
  onRetryHistory: () => void
  onRetryOrder: () => void
  onNewConversation: () => void
  onDeleteConversation: (conversationId: string) => void
  onRenameConversation: (conversationId: string) => void
  onOpenKnowledge: () => void
  knowledgeActive?: boolean
  onOpenSettings: () => void
  onSignIn: () => void
  onSignOut: () => void
  onReorderConversation: (
    sourceConversationId: string,
    targetConversationId: string,
  ) => void
  onSelectConversation: (conversationId: string) => void
  isActive: boolean
}

type ConversationContextMenu = { conversationId: string; anchor: ContextAnchor }

type SortableConversationItemProps = {
  conversation: Conversation
  isActive: boolean
  isStreaming: boolean
  isDragDisabled: boolean
  onContextMenu: (
    event: MouseEvent<HTMLButtonElement>,
    conversationId: string,
  ) => void
  onOpenMenu: (
    event: MouseEvent<HTMLButtonElement>,
    conversationId: string,
  ) => void
  onSelect: (conversationId: string) => void
}

const sectionLabels = ['今天', '昨天', '更早'] as const

function getSectionLabel(timestamp: number) {
  const today = new Date()
  today.setHours(0, 0, 0, 0)

  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)

  if (timestamp >= today.getTime()) {
    return '今天'
  }

  if (timestamp >= yesterday.getTime()) {
    return '昨天'
  }

  return '更早'
}

function SortableConversationItem({
  conversation,
  isActive,
  isStreaming,
  isDragDisabled,
  onContextMenu,
  onOpenMenu,
  onSelect,
}: SortableConversationItemProps) {
  const {
    attributes,
    isDragging,
    listeners,
    setNodeRef,
    transform,
    transition,
  } = useSortable({ id: conversation.id, disabled: isDragDisabled })
  const style: CSSProperties = {
    transform: transform ? CSS.Transform.toString(transform) : undefined,
    transition,
  }

  return (
    <div
      className={`conversation-item-row no-drag${isActive ? ' is-active' : ''}${
        isDragging ? ' is-dragging' : ''
      }${isDragDisabled ? ' is-drag-disabled' : ''}`}
      data-conversation-id={conversation.id}
      ref={setNodeRef}
      style={style}
    >
      <button
        {...attributes}
        {...listeners}
        className="conversation-item"
        type="button"
        onContextMenu={(event) => onContextMenu(event, conversation.id)}
        onClick={() => onSelect(conversation.id)}
      >
        <TruncatedText className="conversation-title">
          {conversation.title}
        </TruncatedText>
        {isStreaming ? (
          <LoaderCircle
            className="conversation-streaming-spinner"
            aria-label="正在生成回复"
          />
        ) : null}
      </button>
      <button
        className="conversation-item-more"
        type="button"
        aria-label={`更多操作：${conversation.title}`}
        aria-haspopup="menu"
        onClick={(event) => onOpenMenu(event, conversation.id)}
      >
        <MoreActionsIcon aria-hidden="true" />
      </button>
    </div>
  )
}

function ConversationSidebar({
  conversations,
  activeConversationId,
  streamingConversationIds = [],
  authUser,
  isHistoryLoading,
  hasMore,
  isLoadingMore,
  isOrderSaving,
  onLoadMore,
  onSearchQueryChange,
  searchQuery,
  historyError,
  orderError,
  onRetryHistory,
  onRetryOrder,
  onNewConversation,
  onDeleteConversation,
  onRenameConversation,
  onOpenKnowledge,
  knowledgeActive = false,
  onOpenSettings,
  onSignIn,
  onSignOut,
  onReorderConversation,
  onSelectConversation,
  isActive,
}: ConversationSidebarProps) {
  const [contextMenu, setContextMenu] =
    useState<ConversationContextMenu | null>(null)
  const [accountMenu, setAccountMenu] = useState<ContextAnchor | null>(null)
  const [activeDragId, setActiveDragId] = useState<string | null>(null)
  const accountButtonRef = useRef<HTMLButtonElement>(null)
  const isSearching = searchQuery.trim().length > 0
  const visibleConversations = conversations
  const accountName = authUser ? authUser.name.trim() || authUser.email : '登录'
  const accountIdentity = authUser
    ? `${accountName}（${authUser.email}）`
    : accountName

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  )

  if (!isActive && contextMenu) setContextMenu(null)
  if (!isActive && accountMenu) setAccountMenu(null)

  const activeDragConversation = conversations.find(
    (conversation) => conversation.id === activeDragId,
  )

  function handleContextMenu(
    event: MouseEvent<HTMLButtonElement>,
    conversationId: string,
  ) {
    event.preventDefault()
    event.stopPropagation()
    setAccountMenu(null)

    setContextMenu({
      conversationId,
      anchor: {
        kind: 'pointer',
        x: event.clientX,
        y: event.clientY,
        trigger: event.currentTarget,
      },
    })
  }

  function handleOpenMenu(
    event: MouseEvent<HTMLButtonElement>,
    conversationId: string,
  ) {
    event.preventDefault()
    event.stopPropagation()
    setAccountMenu(null)
    setContextMenu({
      conversationId,
      anchor: {
        kind: 'element',
        trigger: event.currentTarget,
        align: 'end',
      },
    })
  }

  function handleDragStart(event: DragStartEvent) {
    if (isSearching) return
    setContextMenu(null)
    setAccountMenu(null)
    setActiveDragId(String(event.active.id))
  }

  function toggleAccountMenu() {
    if (accountMenu) {
      setAccountMenu(null)
      return
    }

    const accountButton = accountButtonRef.current

    if (!accountButton) {
      return
    }

    setContextMenu(null)
    setAccountMenu({
      kind: 'element',
      trigger: accountButton,
      side: 'top',
      align: 'start',
      matchWidth: true,
    })
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveDragId(null)

    if (isSearching || !event.over || event.active.id === event.over.id) {
      return
    }

    const activeConversation = visibleConversations.find(
      (conversation) => conversation.id === String(event.active.id),
    )
    const overConversation = visibleConversations.find(
      (conversation) => conversation.id === String(event.over!.id),
    )
    // 日期分组依据 updatedAt 渲染，仅允许在同一日期分组内拖拽排序，避免跨组弹回错位。
    if (
      !activeConversation ||
      !overConversation ||
      getSectionLabel(activeConversation.updatedAt) !==
        getSectionLabel(overConversation.updatedAt)
    ) {
      return
    }

    onReorderConversation(String(event.active.id), String(event.over.id))
  }

  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <button
          className="new-conversation-button no-drag"
          type="button"
          onClick={onNewConversation}
        >
          <Plus className="new-conversation-icon" aria-hidden="true" />
          <span>新建对话</span>
        </button>
        <button
          className={`new-conversation-button no-drag knowledge-entry ${knowledgeActive ? 'is-selected' : ''}`}
          aria-current={knowledgeActive ? 'page' : undefined}
          type="button"
          onClick={onOpenKnowledge}
        >
          <BookOpen className="new-conversation-icon" aria-hidden="true" />
          <span>知识库</span>
        </button>
        <div className="conversation-search field-search">
          <Search className="conversation-search-icon" aria-hidden="true" />
          <input
            type="text"
            value={searchQuery}
            placeholder="搜索标题或内容"
            aria-label="搜索对话标题或内容"
            maxLength={100}
            onChange={(event) => onSearchQueryChange(event.currentTarget.value)}
          />
          {searchQuery ? (
            <button
              className="conversation-search-clear"
              type="button"
              aria-label="清除搜索"
              onClick={() => onSearchQueryChange('')}
            >
              <X aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      <DndContext
        collisionDetection={closestCenter}
        sensors={sensors}
        onDragCancel={() => setActiveDragId(null)}
        onDragEnd={handleDragEnd}
        onDragStart={handleDragStart}
      >
        <nav
          className="conversation-list"
          aria-label="对话列表"
          aria-busy={isHistoryLoading}
        >
          {historyError && visibleConversations.length === 0 ? (
            <div className="conversation-status is-error" role="alert">
              <span>{historyError}</span>
              <Button
                variant="secondary"
                sizeLabel="重新读取"
                type="button"
                onClick={onRetryHistory}
              >
                重新读取
              </Button>
            </div>
          ) : null}
          {orderError ? (
            <div className="conversation-status is-error" role="alert">
              <span>{orderError}</span>
              <Button
                variant="secondary"
                sizeLabel="重新读取"
                type="button"
                onClick={onRetryOrder}
              >
                重试
              </Button>
            </div>
          ) : null}
          {isSearching &&
          !isHistoryLoading &&
          !historyError &&
          visibleConversations.length === 0 ? (
            <p className="conversation-status">没有匹配的对话</p>
          ) : null}
          {sectionLabels.map((sectionLabel) => {
            const sectionConversations = visibleConversations.filter(
              (conversation) =>
                getSectionLabel(conversation.updatedAt) === sectionLabel,
            )

            if (sectionConversations.length === 0) {
              return null
            }

            return (
              <section className="conversation-section" key={sectionLabel}>
                <h2>{sectionLabel}</h2>
                <SortableContext
                  items={sectionConversations.map(
                    (conversation) => conversation.id,
                  )}
                  strategy={verticalListSortingStrategy}
                >
                  <div className="conversation-items">
                    {sectionConversations.map((conversation) => (
                      <SortableConversationItem
                        conversation={conversation}
                        isActive={conversation.id === activeConversationId}
                        isStreaming={streamingConversationIds.includes(
                          conversation.id,
                        )}
                        isDragDisabled={isSearching || isOrderSaving}
                        key={conversation.id}
                        onContextMenu={handleContextMenu}
                        onOpenMenu={handleOpenMenu}
                        onSelect={onSelectConversation}
                      />
                    ))}
                  </div>
                </SortableContext>
              </section>
            )
          })}
          {historyError && visibleConversations.length > 0 ? (
            <div className="conversation-status is-error" role="alert">
              <span>{historyError}</span>
              <Button
                variant="secondary"
                sizeLabel="重新读取"
                type="button"
                onClick={onRetryHistory}
              >
                重试
              </Button>
            </div>
          ) : null}
          {hasMore ? (
            <div className="conversation-load-more">
              <Button
                type="button"
                variant="secondary"
                stretch
                disabled={isLoadingMore || isHistoryLoading}
                onClick={historyError ? onRetryHistory : onLoadMore}
              >
                {isLoadingMore ? '正在读取…' : '加载更多对话'}
              </Button>
            </div>
          ) : null}
        </nav>

        <DragOverlay
          adjustScale={false}
          dropAnimation={{
            duration: 220,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        >
          {isActive && activeDragConversation ? (
            <div className="conversation-drag-preview" aria-hidden="true">
              <TruncatedText className="conversation-title">
                {activeDragConversation.title}
              </TruncatedText>
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      <div className="sidebar-account">
        <button
          ref={accountButtonRef}
          className="account-button no-drag"
          type="button"
          aria-label={accountIdentity}
          aria-expanded={isActive && accountMenu !== null}
          aria-haspopup="menu"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={toggleAccountMenu}
        >
          <UserAvatar user={authUser} />
          <TruncatedText className="account-name">{accountName}</TruncatedText>
        </button>
      </div>

      {isActive && contextMenu ? (
        <ContextMenu
          label="对话操作"
          anchor={contextMenu.anchor}
          onClose={() => setContextMenu(null)}
          actions={[
            {
              id: 'rename',
              label: '重命名',
              icon: Pencil,
              run: () => onRenameConversation(contextMenu.conversationId),
            },
            {
              id: 'delete',
              label: '删除对话',
              icon: Trash2,
              tone: 'danger',
              run: () => onDeleteConversation(contextMenu.conversationId),
            },
          ]}
        />
      ) : null}
      {isActive && accountMenu ? (
        <ContextMenu
          label="账号菜单"
          className="account-menu"
          anchor={accountMenu}
          onClose={() => setAccountMenu(null)}
          actions={[
            {
              id: 'settings',
              label: '设置',
              icon: Settings,
              run: onOpenSettings,
            },
            authUser
              ? {
                  id: 'signOut',
                  label: '退出登录',
                  icon: LogOut,
                  tone: 'danger',
                  run: onSignOut,
                }
              : { id: 'signIn', label: '登录', icon: LogIn, run: onSignIn },
          ]}
        />
      ) : null}
    </aside>
  )
}

export default ConversationSidebar
