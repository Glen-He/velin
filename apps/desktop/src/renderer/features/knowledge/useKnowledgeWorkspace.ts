import { useCallback, useEffect, useReducer, useRef } from 'react'
import type {
  WorkspaceBase,
  WorkspaceNote,
  WorkspaceCommand,
  WorkspaceResult,
  WorkspaceDocument,
} from '@velin/contracts/knowledge-workspace'
import { emptyPage } from '@velin/contracts/page-content'
import { errorMessage } from '@velin/contracts/error-copy'
import {
  initialWorkspaceState,
  workspaceReducer,
  sameLocation,
} from './workspace-state'
import type { Location } from './workspace-state'
export function useKnowledgeWorkspace(
  accountId: string | null,
  isActive: boolean,
) {
  const [state, dispatch] = useReducer(workspaceReducer, accountId, (id) => ({
      ...initialWorkspaceState,
      busy: !!id,
    })),
    generation = useRef(0),
    mounted = useRef(false),
    creating = useRef(false),
    synchronizing = useRef<number | null>(null),
    createAttempt = useRef<Extract<
      WorkspaceCommand,
      { action: 'saveNote' }
    > | null>(null)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      // oxlint-disable-next-line react-hooks/exhaustive-deps
      generation.current++
    }
  }, [])
  const execute = useCallback(
    async (command: Parameters<typeof window.velin.knowledge.execute>[1]) => {
      if (!accountId) throw new Error('请先登录。')
      return window.velin.knowledge.execute(accountId, command)
    },
    [accountId],
  )
  const bootstrap = useCallback(
    async (baseId?: string, background = false) => {
      if (!accountId || synchronizing.current === generation.current) return
      const version = background ? generation.current : ++generation.current
      synchronizing.current = version
      if (!background)
        dispatch({ type: 'patch', value: { busy: true, error: null } })
      try {
        const home = await execute({ action: 'ensureHome' })
        if (home.action !== 'ensureHome')
          throw new Error('个人资料回执不完整。')
        if (!mounted.current || version !== generation.current) return
        const bases = await execute({ action: 'listBases' })
        if (bases.action !== 'listBases')
          throw new Error('资料空间回执不完整。')
        if (!mounted.current || version !== generation.current) return
        const refreshedBaseId = bases.bases.some((base) => base.id === baseId)
          ? baseId!
          : home.base.id
        const [recent, tree] = await Promise.all([
          execute({ action: 'listRecent' }),
          execute({ action: 'listTree', baseId: refreshedBaseId }),
        ])
        if (!mounted.current || version !== generation.current) return
        if (
          bases.action !== 'listBases' ||
          recent.action !== 'listRecent' ||
          tree.action !== 'listTree'
        )
          throw new Error('资料目录回执不完整。')
        dispatch({
          type: 'refreshed',
          bases: bases.bases,
          homeId: home.base.id,
          recent: recent.documents,
          canCreateTeam: bases.canCreateOrganization,
          canManageOrganization: bases.canManageOrganization,
        })
        dispatch({
          type: 'tree',
          baseId: refreshedBaseId,
          documents: tree.documents,
        })
      } catch (cause) {
        if (mounted.current && version === generation.current)
          dispatch({
            type: 'patch',
            value: {
              busy: false,
              error: errorMessage(cause, '读取知识库失败。'),
            },
          })
      } finally {
        if (synchronizing.current === version) synchronizing.current = null
      }
    },
    [accountId, execute],
  )
  useEffect(() => {
    // 账号就绪即准备常驻工作区，首个点击不再启动整页初始化。
    // oxlint-disable-next-line react/set-state-in-effect
    void bootstrap()
  }, [bootstrap])
  useEffect(() => {
    if (isActive) {
      // 切回时后台校验授权和目录，保留已显示的文档、列表及编辑状态。
      // oxlint-disable-next-line react/set-state-in-effect
      void bootstrap(state.location?.baseId, true)
    }
    // 位置变化由导航处理，不因打开文档重新准备整个工作区。
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, bootstrap])
  useEffect(() => {
    if (!isActive || !accountId || state.busy) return
    // 写入回执立即更新目录；窗口恢复与有界后台同步处理其他设备的变更。
    const synchronize = () => {
      if (document.visibilityState === 'visible')
        void bootstrap(state.location?.baseId, true)
    }
    window.addEventListener('focus', synchronize)
    document.addEventListener('visibilitychange', synchronize)
    const interval = window.setInterval(synchronize, 30_000)
    return () => {
      window.removeEventListener('focus', synchronize)
      document.removeEventListener('visibilitychange', synchronize)
      window.clearInterval(interval)
    }
  }, [isActive, accountId, state.busy, state.location?.baseId, bootstrap])
  const loadTree = useCallback(
    async (baseId: string) => {
      const version = generation.current
      try {
        const result = await execute({ action: 'listTree', baseId })
        if (
          mounted.current &&
          version === generation.current &&
          result.action === 'listTree'
        )
          dispatch({ type: 'tree', baseId, documents: result.documents })
      } catch (cause) {
        if (mounted.current && version === generation.current)
          dispatch({
            type: 'patch',
            value: { error: errorMessage(cause, '读取目录失败。') },
          })
      }
    },
    [execute],
  )
  const completeNavigation = useCallback((version: number) => {
    if (mounted.current && version === generation.current)
      dispatch({ type: 'navigation-ready', version })
  }, [])
  const failNavigation = useCallback((version: number, message: string) => {
    if (mounted.current && version === generation.current)
      dispatch({ type: 'navigation-failed', version, message })
  }, [])
  const cancelNavigation = useCallback(() => {
    generation.current++
    dispatch({ type: 'navigation-cancelled' })
  }, [])
  const navigate = useCallback(
    async (location: Location, force = false) => {
      if (!force && sameLocation(location, state.location)) {
        if (state.navigation || state.navigationError) cancelNavigation()
        return
      }
      if (state.navigation && sameLocation(location, state.navigation.location))
        return
      const version = ++generation.current
      dispatch({ type: 'navigation-started', version, location })
      try {
        if (!location) {
          const recent = await execute({ action: 'listRecent' })
          if (recent.action !== 'listRecent')
            throw new Error('最近访问回执无效。')
          if (mounted.current && version === generation.current)
            dispatch({
              type: 'navigation-loaded',
              version,
              note: null,
              recent: recent.documents,
            })
        } else {
          // 独立授权的目录与正文并行读取，不以清空当前文档作为加载反馈。
          const [tree, note] = await Promise.all([
            execute({ action: 'listTree', baseId: location.baseId }),
            location.noteId
              ? execute({ action: 'readNote', documentId: location.noteId })
              : Promise.resolve(null),
          ])
          if (!mounted.current || version !== generation.current) return
          if (
            tree.action !== 'listTree' ||
            tree.documents.some(
              (document) => document.baseId !== location.baseId,
            )
          )
            throw new Error('资料目录回执无效。')
          if (
            location.noteId &&
            (note?.action !== 'readNote' ||
              note.note.document.id !== location.noteId ||
              note.note.document.baseId !== location.baseId)
          )
            throw new Error('文档回执无效。')
          dispatch({
            type: 'navigation-loaded',
            version,
            note: note?.action === 'readNote' ? note.note : null,
            tree: { baseId: location.baseId, documents: tree.documents },
          })
        }
      } catch (cause) {
        failNavigation(
          version,
          errorMessage(cause, '打开资料失败，原内容仍保留。'),
        )
      }
    },
    [
      execute,
      state.location,
      state.navigation,
      state.navigationError,
      cancelNavigation,
      failNavigation,
    ],
  )
  const saved = useCallback((note: WorkspaceNote) => {
    if (mounted.current) dispatch({ type: 'saved', note })
  }, [])
  const savedBase = useCallback((base: WorkspaceBase) => {
    if (mounted.current) dispatch({ type: 'base', base })
  }, [])
  const createDocument = useCallback(
    async (baseId: string, parentId: string | null) => {
      if (creating.current || state.busy) return
      creating.current = true
      const version = ++generation.current
      const previous = createAttempt.current
      const command =
        previous?.baseId === baseId && previous.parentId === parentId
          ? previous
          : {
              action: 'saveNote' as const,
              baseId,
              parentId,
              documentId: crypto.randomUUID(),
              title: '未命名文档',
              content: emptyPage(),
              expectedRevision: '0',
              mutationId: crypto.randomUUID(),
            }
      createAttempt.current = command
      dispatch({
        type: 'navigation-started',
        version,
        operation: 'create',
        location: { baseId, noteId: command.documentId },
      })
      try {
        const result = await execute(command)
        if (result.action !== 'saveNote') throw new Error('文档创建回执无效。')
        createAttempt.current = null
        if (mounted.current) dispatch({ type: 'saved', note: result.note })
        if (mounted.current && version === generation.current)
          dispatch({ type: 'navigation-loaded', version, note: result.note })
      } catch (cause) {
        failNavigation(
          version,
          errorMessage(cause, '新建文档失败，原内容仍保留。'),
        )
      } finally {
        creating.current = false
      }
    },
    [execute, state.busy, failNavigation],
  )
  const retryNavigation = useCallback(() => {
    const failure = state.navigationError
    if (!failure) return
    const attempt = createAttempt.current
    if (failure.operation === 'create' && attempt)
      void createDocument(attempt.baseId, attempt.parentId ?? null)
    else void navigate(failure.location)
  }, [state.navigationError, createDocument, navigate])
  const removed = useCallback(
    (
      result: Extract<
        WorkspaceResult,
        { action: 'trashPage' | 'restorePage' | 'purgePage' }
      >,
    ) => {
      generation.current++
      if (mounted.current)
        dispatch({
          type: 'removed',
          documentIds:
            result.action === 'restorePage' ? [] : result.documentIds,
        })
      void loadTree(result.baseId)
    },
    [loadTree],
  )
  const updatedDocument = useCallback((document: WorkspaceDocument) => {
    generation.current++
    if (mounted.current) dispatch({ type: 'document-updated', document })
  }, [])
  return {
    updatedDocument,
    removed,
    retryNavigation,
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
  }
}
