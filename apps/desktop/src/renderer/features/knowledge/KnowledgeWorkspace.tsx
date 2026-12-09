import { OrganizationPage } from './OrganizationPage'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import {
  KnowledgeIcon as BookOpen,
  DisclosureDownIcon as ChevronDown,
  DisclosureRightIcon as ChevronRight,
  RecentIcon as Clock3,
  DocumentIcon as FileText,
  PermissionsIcon as Shield,
  CreateDocumentIcon as FilePlus2,
  EditIcon as Pencil,
  ContinueIcon as ArrowRight,
  SettingsIcon as Settings,
  DeleteIcon,
  MoreActionsIcon,
  MovePageIcon,
  PublishKnowledgeIcon,
  OrganizationIcon,
  CreateTeamIcon as UsersRound,
  AddIcon,
  BackIcon,
} from '@velin/ui/icons/index.ts'
import type { CSSProperties } from 'react'
import type { SidebarController } from '../shell/useSidebar'
import { SidebarResizeHandle } from '../../components/SidebarResizeHandle'
import { Button } from '@velin/ui/Button.tsx'
import { TruncatedText } from '@velin/ui/TruncatedText.tsx'
import { ConfirmationDialog } from '@velin/ui/ConfirmationDialog.tsx'
import type {
  WorkspaceBase,
  WorkspaceDocument,
} from '@velin/contracts/knowledge-workspace'
import { ContextMenu } from '../../components/ContextMenu'
import type { ContextAction, ContextAnchor } from '../../components/ContextMenu'
import type { MouseEvent } from 'react'
import type { ResourceTarget } from './resource-target'
import {
  ResourceSidebarCollapseIcon as ResourceSidebarCollapse,
  ResourceSidebarExpandIcon as ResourceSidebarExpand,
} from '@velin/ui/icons/index.ts'
import { BaseDialog } from './BaseDialog'
import { AccessDialog } from './AccessDialog'
import { EntryDialog } from './EntryDialog'
import { SidebarToggle } from '../../components/SidebarToggle'
import { NoteEditor } from './NoteEditor'
import { PublicationDialog } from './PublicationDialog'
import { MovePageDialog } from './MovePageDialog'
import { TrashPage } from './TrashPage'
import { FilePreview } from './FilePreview'
import { ResourceTree } from './ResourceTree'
import { ResourceMenu, EntryActions } from './ResourceMenu'
import { documentPath } from './tree'
import { useKnowledgeWorkspace } from './useKnowledgeWorkspace'
import { sameLocation } from './workspace-state'
import type { Location } from './workspace-state'
import './knowledge-workspace.css'

const ignoreDirty = () => {}

function dateLabel(time: number) {
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(time)
}
export default function KnowledgeWorkspace({
  accountId,
  onSignIn,
  isActive,
  onDirtyChange,
  sidebar,
  requestedDocumentId,
  onRequestedDocumentHandled,
}: {
  sidebar: SidebarController
  accountId: string | null
  onSignIn: () => void
  isActive: boolean
  onDirtyChange: (dirty: boolean) => void
  requestedDocumentId?: string | null
  onRequestedDocumentHandled?: () => void
}) {
  const {
    state,
    execute,
    bootstrap,
    loadTree,
    navigate,
    completeNavigation,
    failNavigation,
    cancelNavigation,
    saved,
    savedBase,
    createDocument,
    retryNavigation,
    removed,
    updatedDocument,
  } = useKnowledgeWorkspace(accountId, isActive)
  const [indicatedNavigation, setIndicatedNavigation] = useState<number | null>(
    null,
  )
  const navigationVersion = state.navigation?.version
  useEffect(() => {
    if (navigationVersion === undefined) return
    // 快速切换不闪过加载图标；慢请求只在原图标位置反馈，不挤动目录和正文。
    const timer = window.setTimeout(
      () => setIndicatedNavigation(navigationVersion),
      200,
    )
    return () => window.clearTimeout(timer)
  }, [navigationVersion])
  const pendingId =
    state.navigation?.version === indicatedNavigation
      ? (state.navigation?.location?.noteId ??
        state.navigation?.location?.baseId ??
        null)
      : null
  const documentDirty = useRef(false)
  const setDirty = useCallback(
    (value: boolean) => {
      documentDirty.current = value
      onDirtyChange(value)
    },
    [onDirtyChange],
  )
  const [pending, setPending] = useState<(() => void) | null>(null)
  const [dialog, setDialog] = useState<
    | { kind: 'team' }
    | { kind: 'settings' | 'access'; base: WorkspaceBase }
    | null
  >(null)
  const [context, setContext] = useState<{
    anchor: ContextAnchor
    target: ResourceTarget
  } | null>(null)
  const closeContext = useCallback(() => setContext(null), [])
  const [teamExpanded, setTeamExpanded] = useState(true)
  // 切出工作区即作废菜单，避免 Portal 越过隐藏视图继续拦截输入。
  if (!isActive && context) setContext(null)
  function showContext(event: MouseEvent<HTMLElement>, target: ResourceTarget) {
    event.preventDefault()
    event.stopPropagation()
    const trigger =
      event.currentTarget instanceof HTMLButtonElement
        ? event.currentTarget
        : (event.currentTarget.querySelector<HTMLElement>('button') ??
          event.currentTarget)
    trigger.focus({ preventScroll: true })
    setContext({
      anchor:
        event.type === 'contextmenu'
          ? { kind: 'pointer', x: event.clientX, y: event.clientY, trigger }
          : { kind: 'element', trigger, align: 'end' },
      target,
    })
  }
  const [managementView, setManagementView] = useState<
    'organization' | 'trash' | null
  >(null)
  if (
    managementView &&
    (!isActive ||
      (managementView === 'organization' && !state.canManageOrganization) ||
      (managementView === 'trash' &&
        !state.bases.some((row) => row.role !== 'reader')))
  )
    setManagementView(null)
  const organizationChanged = useCallback(() => {
    void bootstrap(state.location?.baseId, true)
  }, [bootstrap, state.location?.baseId])
  const openRef = useRef<(location: Location) => void>(() => {})
  useEffect(() => {
    if (!requestedDocumentId || !isActive || !accountId) return
    let active = true
    const locate = async () => {
      for (const rows of Object.values(state.trees)) {
        const hit = rows.find((row) => row.id === requestedDocumentId)
        if (hit) {
          onRequestedDocumentHandled?.()
          openRef.current({ baseId: hit.baseId, noteId: hit.id })
          return
        }
      }
      const recentHit = state.recent.find(
        (row) => row.id === requestedDocumentId,
      )
      if (recentHit) {
        onRequestedDocumentHandled?.()
        openRef.current({ baseId: recentHit.baseId, noteId: recentHit.id })
        return
      }
      const result = await window.velin.knowledge
        .execute(accountId, {
          action: 'readNote',
          documentId: requestedDocumentId,
        })
        .catch(() => null)
      if (!active) return
      onRequestedDocumentHandled?.()
      if (result && result.action === 'readNote') {
        openRef.current({
          baseId: result.note.document.baseId,
          noteId: result.note.document.id,
        })
      }
    }
    void locate()
    return () => {
      active = false
    }
  }, [
    accountId,
    isActive,
    onRequestedDocumentHandled,
    requestedDocumentId,
    state.recent,
    state.trees,
  ])
  const [deleting, setDeleting] = useState<{
    entry: WorkspaceDocument
    mutationId: string
  } | null>(null)
  const deletingBusy = useRef(false)
  const saveCurrent = useRef<(() => Promise<boolean>) | null>(null)
  const registerSave = useCallback((save: (() => Promise<boolean>) | null) => {
    saveCurrent.current = save
  }, [])
  async function requestMove(entry: WorkspaceDocument) {
    if (
      documentDirty.current &&
      saveCurrent.current &&
      !(await saveCurrent.current())
    )
      return
    setMoving(entry)
  }
  const [publishing, setPublishing] = useState<WorkspaceDocument | null>(null)
  async function requestPublication(entry: WorkspaceDocument) {
    if (
      documentDirty.current &&
      saveCurrent.current &&
      !(await saveCurrent.current())
    )
      return
    setPublishing(entry)
  }
  const [moving, setMoving] = useState<WorkspaceDocument | null>(null)
  const [renaming, setRenaming] = useState<WorkspaceDocument | null>(null)
  const filterKey = state.location ? state.location.baseId : 'recent'
  const [filter, setFilter] = useState({ key: filterKey, value: '' })
  const query = filter.key === filterKey ? filter.value : ''
  const navigatorOpen = sidebar.isSidebarOpen
  const navigationPanel = useRef<HTMLDivElement>(null)
  const toggleNavigator = (
    <SidebarToggle
      inline
      expanded={navigatorOpen}
      controls="knowledge-resource-navigation"
      label={navigatorOpen ? '收起资料目录' : '展开资料目录'}
      icon={navigatorOpen ? ResourceSidebarCollapse : ResourceSidebarExpand}
      onToggle={sidebar.toggleSidebar}
    />
  )
  useLayoutEffect(() => () => onDirtyChange(false), [onDirtyChange])
  function go(action: () => void) {
    if (!documentDirty.current || state.navigation) {
      action()
      return
    }
    const flush = saveCurrent.current
    if (!flush) {
      setPending(() => action)
      return
    }
    // 切换页面前先静默触发一次即时保存，仅当保存失败或冲突时才弹出放弃确认。
    void flush().then((ok) => {
      if (ok) action()
      else setPending(() => action)
    })
  }
  function open(location: Location) {
    setManagementView(null)
    if (sameLocation(location, state.location)) {
      void navigate(location)
      return
    }
    go(() => void navigate(location))
  }
  useLayoutEffect(() => {
    openRef.current = open
  })
  function openEntry(entry: WorkspaceDocument) {
    open({
      baseId: entry.baseId,
      noteId: entry.id,
    })
  }
  function closeManagement() {
    setManagementView(null)
    requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>('[aria-label="知识库选项"]')
        ?.focus({ preventScroll: true })
    })
  }
  function createInBase(baseId: string) {
    setManagementView(null)
    go(() => void createDocument(baseId, null))
  }
  const base = state.bases.find((row) => row.id === state.location?.baseId)
  const destination = base ?? state.bases.find((row) => row.id === state.homeId)
  const tree = base ? (state.trees[base.id] ?? []) : []
  const parentId =
    state.note?.format === 'page'
      ? state.note.document.id
      : (state.note?.document.parentId ?? null)
  const childPages =
    state.note?.format === 'page'
      ? tree.filter((row) => row.parentId === state.note?.document.id)
      : []
  let path: WorkspaceDocument[] = []
  try {
    path = documentPath(tree, state.note?.document.id ?? null)
  } catch {
    /* 目录正在重新读取时，保留已知根位置。 */
  }
  const trimmedQuery = query.trim().toLocaleLowerCase()
  const visibleRows = state.location
    ? trimmedQuery
      ? tree
      : tree.filter((row) => row.parentId === null)
    : state.recent
  const filtered = trimmedQuery
    ? visibleRows.filter((row) =>
        row.title.toLocaleLowerCase().includes(trimmedQuery),
      )
    : visibleRows
  const rowActions = !!base && base.role !== 'reader' && !base.archived
  const writable =
    !state.documentUnavailable &&
    !!destination &&
    destination.role !== 'reader' &&
    !destination.archived &&
    !state.busy
  function newDocument() {
    if (destination) go(() => void createDocument(destination.id, parentId))
  }
  const menu = (placement: 'sidebar' | 'toolbar') => (
    <ResourceMenu
      isActive={isActive}
      placement={placement}
      canWrite={writable}
      canCreateTeam={state.canCreateTeam}
      nested={!!parentId}
      onDocument={newDocument}
      onTeam={() => setDialog({ kind: 'team' })}
      onContextMenu={(event) => showContext(event, { kind: 'new' })}
    />
  )
  function requestRename(entry: WorkspaceDocument) {
    if (state.note?.document.id === entry.id && entry.kind === 'note') {
      document
        .querySelector<HTMLInputElement>(
          '.resource-document-panel.is-active .knowledge-note-title',
        )
        ?.focus()
      return
    }
    setRenaming(entry)
  }
  function resourceActions(target: ResourceTarget): ContextAction[] {
    if (target.kind === 'utilities') {
      const actions: ContextAction[] = []
      if (state.canManageOrganization)
        actions.push({
          id: 'organization',
          label: '组织管理',
          icon: OrganizationIcon,
          run: () => setManagementView('organization'),
        })
      if (state.bases.some((row) => row.role !== 'reader'))
        actions.push({
          id: 'trash',
          label: '回收站',
          icon: DeleteIcon,
          run: () => setManagementView('trash'),
        })
      return actions
    }
    const entry =
      target.kind === 'entry' || target.kind === 'current' ? target.entry : null
    const targetBase =
      target.kind === 'base'
        ? state.bases.find((row) => row.id === target.base.id)
        : entry
          ? state.bases.find((row) => row.id === entry.baseId)
          : destination
    const targetParentId = entry
      ? entry.kind === 'note'
        ? entry.id
        : entry.parentId
      : target.kind === 'base'
        ? null
        : parentId
    const write =
      !!targetBase &&
      targetBase.role !== 'reader' &&
      !targetBase.archived &&
      !state.busy &&
      !(state.documentUnavailable && entry?.id === state.note?.document.id)
    const actions: ContextAction[] = []
    // 当前页工具栏不再提供“打开页面”，其余入口保持与侧栏一致。
    if (target.kind === 'entry')
      actions.push({
        id: 'open',
        label: '打开页面',
        icon: ArrowRight,
        run: () => openEntry(target.entry),
      })
    else if (target.kind === 'base')
      actions.push({
        id: 'open',
        label: '打开空间',
        icon: ArrowRight,
        run: () => open({ baseId: target.base.id, noteId: null }),
      })
    else if (target.kind === 'recent')
      actions.push({
        id: 'recent',
        label: '最近访问',
        icon: Clock3,
        run: () => open(null),
      })
    if (
      entry?.kind === 'note' &&
      targetBase?.scope === 'organization' &&
      targetBase.role === 'manager' &&
      !state.documentUnavailable
    )
      actions.push({
        id: 'publication',
        label: 'AI 引用版本',
        icon: PublishKnowledgeIcon,
        run: () => void requestPublication(entry),
      })
    if (entry && write)
      actions.push({
        id: 'move',
        label: '移动页面',
        icon: MovePageIcon,
        run: () => void requestMove(entry),
      })
    if (entry && write)
      actions.push({
        id: 'trash',
        label: '移入回收站',
        icon: DeleteIcon,
        tone: 'danger',
        run: () =>
          go(() => setDeleting({ entry, mutationId: crypto.randomUUID() })),
      })
    if (targetBase) {
      actions.push({
        id: 'document',
        label: targetParentId ? '新建子页面' : '新建页面',
        icon: FilePlus2,
        disabled: !write,
        run: () => go(() => void createDocument(targetBase.id, targetParentId)),
      })
      if (entry)
        actions.push({
          id: 'rename',
          label: '重命名',
          icon: Pencil,
          disabled: !write,
          run: () => requestRename(entry),
        })
      if (targetBase.role === 'manager')
        actions.push(
          {
            id: 'access',
            label: '共享与权限',
            icon: Shield,
            run: () => setDialog({ kind: 'access', base: targetBase }),
          },
          {
            id: 'settings',
            label: '空间设置',
            icon: Settings,
            run: () => setDialog({ kind: 'settings', base: targetBase }),
          },
        )
    }
    if (target.kind === 'new')
      actions.push({
        id: 'team',
        label: '新建团队空间',
        icon: UsersRound,
        disabled: !state.canCreateTeam,
        run: () => setDialog({ kind: 'team' }),
      })
    return actions
  }
  function updateBase(value: WorkspaceBase) {
    savedBase(value)
    void loadTree(value.id)
  }
  // 菜单构造只返回事件处理器；草稿 ref 仅在用户执行处理器时读取。
  // oxlint-disable-next-line react/refs
  const contextActions = context ? resourceActions(context.target) : []
  return (
    <div
      className={`knowledge-layout ${navigatorOpen ? '' : 'is-resource-collapsed'} ${sidebar.isSidebarAnimating ? 'is-resource-animating' : ''} ${sidebar.isSidebarResizing ? 'is-resource-resizing' : ''}`}
      style={
        {
          '--resource-sidebar-width': `${sidebar.preferredSidebarWidth}px`,
        } as CSSProperties
      }
    >
      <div className="resource-toggle-holder" data-navigation-surface>
        {toggleNavigator}
      </div>
      <div
        ref={navigationPanel}
        className="resource-sidebar-panel"
        id="knowledge-resource-navigation"
        data-navigation-surface
        aria-hidden={!navigatorOpen}
        inert={!navigatorOpen}
      >
        <aside
          onContextMenu={(event) => showContext(event, { kind: 'new' })}
          className="sidebar resource-navigation"
          aria-label="资料目录"
        >
          <header>
            <span className="resource-toggle-placeholder" aria-hidden="true" />
            <div
              className="resource-navigation-drag-surface"
              aria-hidden="true"
            />
            {state.canManageOrganization ||
            state.bases.some((row) => row.role !== 'reader') ? (
              <button
                type="button"
                className="panel-icon-action"
                aria-label="知识库选项"
                aria-haspopup="menu"
                aria-expanded={context?.target.kind === 'utilities'}
                onClick={(event) =>
                  context?.target.kind === 'utilities'
                    ? setContext(null)
                    : showContext(event, { kind: 'utilities' })
                }
              >
                <MoreActionsIcon aria-hidden="true" />
              </button>
            ) : null}
          </header>
          {menu('sidebar')}
          <button
            type="button"
            className={`new-conversation-button resource-recent ${!state.location ? 'is-selected' : ''}`}
            onContextMenu={(event) => showContext(event, { kind: 'recent' })}
            onClick={() => open(null)}
          >
            <Clock3 aria-hidden="true" />
            最近访问
          </button>
          <nav>
            {state.bases
              .filter((row) => row.scope === 'personal')
              .map((row) => (
                <section key={row.id}>
                  <ResourceTree
                    heading
                    base={row}
                    documents={state.trees[row.id]}
                    pendingId={pendingId}
                    selectedId={
                      state.location?.noteId ?? state.location?.baseId ?? null
                    }
                    onEntry={openEntry}
                    onContextMenu={showContext}
                    onExpand={() => void loadTree(row.id)}
                    canCreate={
                      row.role !== 'reader' && !row.archived && !state.busy
                    }
                    onCreate={() => createInBase(row.id)}
                  />
                </section>
              ))}
            <section className="resource-team-section">
              <div className="resource-tree-row resource-space-row resource-group-heading">
                <button
                  type="button"
                  className="resource-space-toggle resource-group-toggle"
                  aria-expanded={teamExpanded}
                  onClick={() => setTeamExpanded((value) => !value)}
                >
                  <TruncatedText>团队空间</TruncatedText>
                  <span className="resource-link-disclosure" aria-hidden="true">
                    {teamExpanded ? <ChevronDown /> : <ChevronRight />}
                  </span>
                </button>
                <span className="resource-tree-spacer" aria-hidden="true" />
                {state.canCreateTeam ? (
                  <button
                    type="button"
                    className="panel-icon-action resource-add-page"
                    aria-label="新建团队空间"
                    onClick={() => setDialog({ kind: 'team' })}
                  >
                    <AddIcon aria-hidden="true" />
                  </button>
                ) : null}
              </div>
              <div className="resource-team-bases" hidden={!teamExpanded}>
                {state.bases
                  .filter((row) => row.scope === 'organization')
                  .map((row) => (
                    <ResourceTree
                      key={row.id}
                      base={row}
                      documents={state.trees[row.id]}
                      pendingId={pendingId}
                      selectedId={
                        state.location?.noteId ?? state.location?.baseId ?? null
                      }
                      onEntry={openEntry}
                      onContextMenu={showContext}
                      onExpand={() => void loadTree(row.id)}
                      canCreate={
                        row.role !== 'reader' && !row.archived && !state.busy
                      }
                      onCreate={() => createInBase(row.id)}
                    />
                  ))}
              </div>
            </section>
          </nav>
        </aside>
      </div>
      <SidebarResizeHandle
        sidebar={sidebar}
        panelRef={navigationPanel}
        controls="knowledge-resource-navigation"
        label="调整资料目录宽度"
      />
      <main className="resource-main">
        {managementView ? (
          <header className="resource-location-bar is-management">
            <span
              className="resource-location-toggle-space"
              aria-hidden="true"
            />
            <button
              type="button"
              className="panel-icon-action"
              aria-label="返回知识库"
              onClick={closeManagement}
            >
              <BackIcon aria-hidden="true" />
            </button>
            <nav aria-label="当前位置">
              <span className="resource-location-context">
                {managementView === 'organization' ? '组织管理' : '回收站'}
              </span>
            </nav>
            <div
              className="resource-location-drag-surface"
              aria-hidden="true"
            />
          </header>
        ) : (
          <header className="resource-location-bar">
            <span
              className="resource-location-toggle-space"
              aria-hidden="true"
            />

            <nav aria-label="资料路径">
              <button
                type="button"
                className="text-action"
                data-tone="neutral"
                onClick={() =>
                  open(base ? { baseId: base.id, noteId: null } : null)
                }
              >
                {base?.name ?? '最近访问'}
              </button>
              {path.map((entry, index) => (
                <span key={entry.id}>
                  <ChevronRight aria-hidden="true" />
                  {index === path.length - 1 ? (
                    <TruncatedText>{entry.title}</TruncatedText>
                  ) : (
                    <button
                      type="button"
                      className="text-action"
                      data-tone="neutral"
                      onClick={() => openEntry(entry)}
                    >
                      {entry.title}
                    </button>
                  )}
                </span>
              ))}
            </nav>
            <div
              className="resource-location-drag-surface"
              aria-hidden="true"
            />
            {state.note || base?.role === 'manager' ? (
              <div className="resource-location-actions">
                {state.note ? (
                  <button
                    className="panel-icon-action"
                    type="button"
                    aria-label="页面操作"
                    onClick={(event) =>
                      showContext(event, {
                        kind: 'current',
                        entry: state.note!.document,
                      })
                    }
                  >
                    <MoreActionsIcon aria-hidden="true" />
                  </button>
                ) : null}
                {base?.role === 'manager' ? (
                  <>
                    <button
                      type="button"
                      className="panel-icon-action"
                      aria-label="共享与权限"
                      onClick={() => {
                        if (base) setDialog({ kind: 'access', base })
                      }}
                    >
                      <Shield aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="panel-icon-action"
                      aria-label="空间设置"
                      onClick={() => {
                        if (base) setDialog({ kind: 'settings', base })
                      }}
                    >
                      <Settings aria-hidden="true" />
                    </button>
                  </>
                ) : null}
              </div>
            ) : null}
          </header>
        )}
        {!accountId ? (
          <div className="knowledge-empty">
            <BookOpen aria-hidden="true" />
            <h2>登录后使用知识库</h2>
            <Button onClick={onSignIn}>登录</Button>
          </div>
        ) : (
          <>
            {state.error ? (
              <p className="knowledge-feedback is-error" role="alert">
                {state.error}
                <button
                  className="text-action"
                  type="button"
                  onClick={() => {
                    void bootstrap(base?.id)
                  }}
                >
                  重新读取
                </button>
              </p>
            ) : null}
            {state.navigationError ? (
              <p className="knowledge-feedback is-error" role="alert">
                {state.navigationError.message}
                <button
                  className="text-action"
                  type="button"
                  onClick={() => go(retryNavigation)}
                >
                  {state.navigationError.operation === 'create'
                    ? '重试新建'
                    : '重试打开'}
                </button>
                <button
                  className="text-action"
                  type="button"
                  onClick={cancelNavigation}
                >
                  关闭
                </button>
              </p>
            ) : null}
            {state.documentUnavailable ? (
              <div className="knowledge-feedback is-error" role="alert">
                当前页面已移入回收站或无法访问。未保存的内容仍保留，请复制后再重新打开。
                <Button
                  variant="secondary"
                  disabled={state.busy}
                  onClick={() => go(() => void navigate(state.location, true))}
                >
                  重新打开
                </Button>
              </div>
            ) : null}
            {base?.archived ? (
              <p className="knowledge-feedback">此空间已归档，当前仅可阅读。</p>
            ) : null}
            <div
              className="resource-content-stage"
              aria-busy={!!state.navigation}
            >
              {!state.note ? (
                <section
                  className="resource-overview"
                  aria-busy={state.busy}
                  aria-hidden={managementView !== null}
                  inert={managementView !== null}
                >
                  <div className="resource-overview-heading">
                    <h1>
                      {state.location ? (base?.name ?? '资料') : '最近访问'}
                    </h1>
                    {destination && state.location ? menu('toolbar') : null}
                  </div>
                  <input
                    className="field-input resource-filter"
                    type="search"
                    value={query}
                    onChange={(event) =>
                      setFilter({ key: filterKey, value: event.target.value })
                    }
                    aria-label="筛选当前资料"
                    placeholder="搜索当前列表"
                  />
                  {filtered.length || state.busy ? (
                    <table
                      className={`resource-table ${rowActions ? 'has-row-actions' : ''}`}
                    >
                      <thead>
                        <tr>
                          <th>名称</th>
                          <th>创建者</th>
                          <th>{state.location ? '最近修改' : '最近访问'}</th>
                          {rowActions ? <th aria-label="资料操作" /> : null}
                        </tr>
                      </thead>
                      <tbody>
                        {!filtered.length && state.busy
                          ? [0, 1, 2].map((row) => (
                              <tr
                                className="resource-placeholder-row"
                                aria-hidden="true"
                                key={row}
                              >
                                <td>
                                  <span />
                                </td>
                                <td>
                                  <span />
                                </td>
                                <td>
                                  <span />
                                </td>
                                {rowActions ? <td /> : null}
                              </tr>
                            ))
                          : null}
                        {filtered.map((entry) => (
                          <tr
                            key={entry.id}
                            onContextMenu={(event) =>
                              showContext(event, { kind: 'entry', entry })
                            }
                            onClick={() => openEntry(entry)}
                          >
                            <td>
                              <button
                                type="button"
                                className="resource-name"
                                onClick={(event) => {
                                  event.stopPropagation()
                                  openEntry(entry)
                                }}
                              >
                                <FileText aria-hidden="true" />
                                <TruncatedText>{entry.title}</TruncatedText>
                              </button>
                            </td>
                            <td>
                              <TruncatedText>
                                {entry.createdByName ?? '—'}
                              </TruncatedText>
                            </td>
                            <td>
                              <TruncatedText>
                                {dateLabel(
                                  'visitedAt' in entry
                                    ? Number(entry.visitedAt)
                                    : entry.updatedAt,
                                )}
                              </TruncatedText>
                            </td>
                            {rowActions ? (
                              <td>
                                <EntryActions
                                  isActive={isActive}
                                  onRename={() => requestRename(entry)}
                                  onTrash={() =>
                                    go(() =>
                                      setDeleting({
                                        entry,
                                        mutationId: crypto.randomUUID(),
                                      }),
                                    )
                                  }
                                />
                              </td>
                            ) : null}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <div className="knowledge-empty">
                      {!state.busy && !state.error ? (
                        <>
                          <BookOpen aria-hidden="true" />
                          <h2>
                            {query
                              ? '没有匹配的资料'
                              : state.location
                                ? '这里还没有内容'
                                : '还没有最近访问的页面'}
                          </h2>
                        </>
                      ) : null}
                    </div>
                  )}
                </section>
              ) : null}
              {[
                ...(state.note
                  ? [{ key: state.documentKey, note: state.note, active: true }]
                  : []),
                ...(state.navigation?.phase === 'preparing'
                  ? [
                      {
                        key: state.navigation.version,
                        note: state.navigation.note,
                        active: false,
                      },
                    ]
                  : []),
              ].map((panel) => {
                const panelBase = state.bases.find(
                  (row) => row.id === panel.note.document.baseId,
                )
                if (!panelBase) return null
                return (
                  <div
                    key={panel.key}
                    className={`resource-document-panel ${panel.active ? 'is-active' : ''}`}
                    aria-hidden={!panel.active || managementView !== null}
                    inert={!panel.active || managementView !== null}
                    data-document-id={panel.note.document.id}
                  >
                    {panel.note.format === 'text' ? (
                      <FilePreview note={panel.note} />
                    ) : (
                      <NoteEditor
                        accountId={accountId}
                        base={panelBase}
                        initial={{
                          ...panel.note.document,
                          content: panel.note.content,
                        }}
                        suspended={
                          !isActive ||
                          !panel.active ||
                          !!state.navigation ||
                          state.documentUnavailable
                        }
                        onSaved={saved}
                        onRegisterSave={panel.active ? registerSave : undefined}
                        onCreateChild={() =>
                          void createDocument(
                            panel.note.document.baseId,
                            panel.note.document.id,
                          )
                        }
                        onDirtyChange={panel.active ? setDirty : ignoreDirty}
                        onReady={
                          panel.active
                            ? undefined
                            : () => completeNavigation(panel.key)
                        }
                        onError={
                          panel.active
                            ? undefined
                            : () =>
                                failNavigation(
                                  panel.key,
                                  '文档编辑器未能准备，原内容仍保留。',
                                )
                        }
                      >
                        {panel.active ? (
                          <>
                            {childPages.map((child) => (
                              <button
                                key={child.id}
                                className="resource-tree-row resource-tree-link resource-child-link"
                                type="button"
                                onClick={() => openEntry(child)}
                              >
                                <FileText aria-hidden="true" />
                                <TruncatedText>{child.title}</TruncatedText>
                              </button>
                            ))}
                          </>
                        ) : null}
                      </NoteEditor>
                    )}
                  </div>
                )
              })}
              {managementView ? (
                <section
                  className="resource-management-page"
                  aria-label={
                    managementView === 'organization' ? '组织管理' : '回收站'
                  }
                >
                  <div className="resource-management-column">
                    {managementView === 'organization' && accountId ? (
                      <OrganizationPage
                        accountId={accountId}
                        onChanged={organizationChanged}
                      />
                    ) : managementView === 'trash' ? (
                      <TrashPage
                        execute={execute}
                        bases={state.bases}
                        onChanged={removed}
                      />
                    ) : null}
                  </div>
                </section>
              ) : null}
            </div>
          </>
        )}
      </main>
      {moving ? (
        <MovePageDialog
          entry={moving}
          execute={execute}
          onMoved={updatedDocument}
          onClose={() => setMoving(null)}
        />
      ) : null}
      {deleting ? (
        <ConfirmationDialog
          title="移入回收站"
          confirmLabel="移入回收站"
          onClose={() => {
            if (!deletingBusy.current) setDeleting(null)
          }}
          onConfirm={async () => {
            deletingBusy.current = true
            try {
              const result = await execute({
                action: 'trashPage',
                baseId: deleting.entry.baseId,
                documentId: deleting.entry.id,
                expectedRevision: deleting.entry.revision,
                mutationId: deleting.mutationId,
              })
              if (result.action !== 'trashPage')
                throw new Error('删除回执无效。')
              removed(result)
            } finally {
              deletingBusy.current = false
            }
          }}
        >
          “{deleting.entry.title}”及其子页面将移入回收站，可以恢复。
        </ConfirmationDialog>
      ) : null}
      {dialog?.kind === 'team' && accountId ? (
        <BaseDialog
          accountId={accountId}
          canCreateOrganization={state.canCreateTeam}
          initialScope="organization"
          onClose={() => setDialog(null)}
          onSaved={(value) => {
            savedBase(value)
            open({ baseId: value.id, noteId: null })
          }}
        />
      ) : null}
      {dialog?.kind === 'settings' && accountId ? (
        <BaseDialog
          accountId={accountId}
          base={dialog.base}
          canCreateOrganization={state.canCreateTeam}
          onClose={() => setDialog(null)}
          onSaved={updateBase}
        />
      ) : null}
      {dialog?.kind === 'access' && accountId ? (
        <AccessDialog
          accountId={accountId}
          base={dialog.base}
          onClose={() => setDialog(null)}
          onSaved={updateBase}
        />
      ) : null}
      {publishing ? (
        <PublicationDialog
          entry={publishing}
          execute={execute}
          onUpdated={updatedDocument}
          onClose={() => setPublishing(null)}
        />
      ) : null}
      {renaming ? (
        <EntryDialog
          title="重命名"
          maxLength={200}
          initialValue={renaming.title}
          onClose={() => setRenaming(null)}
          onSave={async (title) => {
            const result = await execute({
              action: 'renameEntry',
              documentId: renaming.id,
              title,
              expectedRevision: renaming.revision,
            })
            if (result.action !== 'renameEntry')
              throw new Error('重命名回执无效。')
            updatedDocument(result.document)
            await loadTree(renaming.baseId)
          }}
        />
      ) : null}
      {context ? (
        <ContextMenu
          anchor={context.anchor}
          actions={contextActions}
          onClose={closeContext}
        />
      ) : null}
      {pending ? (
        <ConfirmationDialog
          title="文档仍有未保存的修改"
          confirmLabel="放弃修改"
          onClose={() => setPending(null)}
          onConfirm={async () => {
            pending()
          }}
        >
          自动保存尚未完成。取消可返回文档，保存后再继续。
        </ConfirmationDialog>
      ) : null}
    </div>
  )
}
