import type {
  WorkspaceBase,
  WorkspaceDocument,
  WorkspaceNote,
} from '@velin/contracts/knowledge-workspace'

export type RecentDocument = WorkspaceDocument & { visitedAt: number }
export type Location = {
  baseId: string
  noteId: string | null
} | null
export type Navigation = {
  version: number
  location: Location
  operation: 'open' | 'create'
} & (
  | { phase: 'fetching'; note: null }
  | { phase: 'preparing'; note: WorkspaceNote }
)
export type WorkspaceData = {
  bases: WorkspaceBase[]
  homeId: string | null
  trees: Record<string, WorkspaceDocument[]>
  recent: RecentDocument[]
  canManageOrganization: boolean
  canCreateTeam: boolean
  location: Location
  note: WorkspaceNote | null
  documentUnavailable: boolean
  documentKey: number
  navigation: Navigation | null
  navigationError: {
    location: Location
    operation: 'open' | 'create'
    message: string
  } | null
  busy: boolean
  error: string | null
}

export const initialWorkspaceState: WorkspaceData = {
  bases: [],
  homeId: null,
  trees: {},
  recent: [],
  canCreateTeam: false,
  canManageOrganization: false,
  location: null,
  note: null,
  documentUnavailable: false,
  documentKey: 0,
  navigation: null,
  navigationError: null,
  busy: false,
  error: null,
}
export type WorkspaceAction =
  | { type: 'patch'; value: Partial<WorkspaceData> }
  | {
      type: 'refreshed'
      bases: WorkspaceBase[]
      homeId: string
      recent: RecentDocument[]
      canManageOrganization: boolean
      canCreateTeam: boolean
    }
  | { type: 'tree'; baseId: string; documents: WorkspaceDocument[] }
  | { type: 'saved'; note: WorkspaceNote }
  | { type: 'base'; base: WorkspaceBase }
  | { type: 'document-updated'; document: WorkspaceDocument }
  | { type: 'removed'; documentIds: readonly string[] }
  | {
      type: 'navigation-started'
      version: number
      location: Location
      operation?: 'open' | 'create'
    }
  | {
      type: 'navigation-loaded'
      version: number
      note: WorkspaceNote | null
      tree?: { baseId: string; documents: WorkspaceDocument[] }
      recent?: RecentDocument[]
    }
  | { type: 'navigation-ready'; version: number }
  | { type: 'navigation-failed'; version: number; message: string }
  | { type: 'navigation-cancelled' }

export function sameLocation(left: Location, right: Location) {
  return (
    left === right ||
    (!!left &&
      !!right &&
      left.baseId === right.baseId &&
      left.noteId === right.noteId)
  )
}

function replaceDocument(
  documents: WorkspaceDocument[],
  document: WorkspaceDocument,
) {
  return documents.some((row) => row.id === document.id)
    ? documents.map((row) => (row.id === document.id ? document : row))
    : [...documents, document]
}

function commitNavigation(
  state: WorkspaceData,
  note: WorkspaceNote | null,
): WorkspaceData {
  const navigation = state.navigation
  if (!navigation) return state
  if (note && !state.bases.some((base) => base.id === note.document.baseId))
    return {
      ...state,
      navigation: null,
      busy: false,
      navigationError: {
        location: navigation.location,
        operation: navigation.operation,
        message: '资料空间的访问权限已变化，原内容仍保留。',
      },
    }
  const location = note
    ? {
        baseId: note.document.baseId,
        noteId: note.document.id,
      }
    : navigation.location
  return {
    ...state,
    location,
    note,
    documentUnavailable: false,
    documentKey: navigation.version,
    navigation: null,
    navigationError: null,
    busy: false,
  }
}

export function workspaceReducer(
  state: WorkspaceData,
  action: WorkspaceAction,
): WorkspaceData {
  if (action.type === 'patch') return { ...state, ...action.value }
  if (action.type === 'navigation-started')
    return {
      ...state,
      navigation: {
        version: action.version,
        location: action.location,
        operation: action.operation ?? 'open',
        phase: 'fetching',
        note: null,
      },
      navigationError: null,
      busy: true,
      error: null,
    }
  if (action.type === 'navigation-cancelled')
    return { ...state, navigation: null, navigationError: null, busy: false }
  if (action.type === 'navigation-failed') {
    if (state.navigation?.version !== action.version) return state
    return {
      ...state,
      navigationError: {
        location: state.navigation.location,
        operation: state.navigation.operation,
        message: action.message,
      },
      navigation: null,
      busy: false,
    }
  }
  if (action.type === 'navigation-loaded') {
    if (state.navigation?.version !== action.version) return state
    const next: WorkspaceData = {
      ...state,
      trees: action.tree
        ? { ...state.trees, [action.tree.baseId]: action.tree.documents }
        : state.trees,
      recent: action.recent ?? state.recent,
    }
    // 文本编辑器准备完成前保持原页面；文件预览和列表没有异步编辑实例，可直接提交。
    if (
      action.note?.document.kind === 'note' &&
      state.bases.some((base) => base.id === action.note?.document.baseId)
    )
      return {
        ...next,
        navigation: {
          ...state.navigation,
          phase: 'preparing',
          note: action.note,
        },
      }
    return commitNavigation(next, action.note)
  }
  if (action.type === 'navigation-ready') {
    if (
      state.navigation?.version !== action.version ||
      state.navigation.phase !== 'preparing'
    )
      return state
    return commitNavigation(state, state.navigation.note)
  }
  if (action.type === 'refreshed') {
    const previousBase = state.bases.find(
      (base) => base.id === state.location?.baseId,
    )
    const revoked =
      previousBase && !action.bases.some((base) => base.id === previousBase.id)
    const recovering = revoked && state.note
    const bases = recovering
      ? [...action.bases, { ...previousBase, role: 'reader' as const }]
      : action.bases
    const unavailableTarget =
      state.navigation?.location &&
      !action.bases.some(
        (base) => base.id === state.navigation?.location?.baseId,
      )
    const navigation = unavailableTarget ? null : state.navigation
    const navigationError =
      unavailableTarget && state.navigation
        ? {
            location: state.navigation.location,
            operation: state.navigation.operation,
            message: '资料空间的访问权限已变化，原内容仍保留。',
          }
        : state.navigationError
    return {
      ...state,
      bases,
      homeId: action.homeId,
      recent: action.recent,
      canCreateTeam: action.canCreateTeam,
      canManageOrganization: action.canManageOrganization,
      navigation,
      navigationError,
      busy: navigation !== null,
      trees: Object.fromEntries(
        Object.entries(state.trees).filter(([id]) =>
          action.bases.some((base) => base.id === id),
        ),
      ),
      location: revoked && !recovering ? null : state.location,
      error: recovering
        ? '当前空间权限已收回。未保存的内容仍在此处，请复制保留。'
        : null,
    }
  }
  if (action.type === 'document-updated') {
    const metadata = {
      title: action.document.title,
      parentId: action.document.parentId,
      revision: action.document.revision,
      updatedAt: action.document.updatedAt,
    }
    const note = state.note
    const current = note?.document.id === action.document.id
    const updated = current
      ? note.format === 'page'
        ? { ...note, document: { ...note.document, ...metadata } }
        : { ...note, document: { ...note.document, ...metadata } }
      : note
    return {
      ...state,
      trees: {
        ...state.trees,
        [action.document.baseId]: replaceDocument(
          state.trees[action.document.baseId] ?? [],
          action.document,
        ),
      },
      recent: state.recent.map((row) =>
        row.id === action.document.id ? { ...row, ...action.document } : row,
      ),
      note: updated,
      documentKey: state.documentKey,
    }
  }
  if (action.type === 'removed') {
    const ids = new Set(action.documentIds)
    const currentRemoved = !!state.note && ids.has(state.note.document.id)
    return {
      ...state,
      trees: Object.fromEntries(
        Object.entries(state.trees).map(([id, rows]) => [
          id,
          rows.filter((row) => !ids.has(row.id)),
        ]),
      ),
      recent: state.recent.filter((row) => !ids.has(row.id)),
      note: currentRemoved ? null : state.note,
      documentUnavailable: currentRemoved ? false : state.documentUnavailable,
      location: currentRemoved
        ? { baseId: state.note!.document.baseId, noteId: null }
        : state.location,
      navigation: null,
      navigationError: null,
      busy: false,
    }
  }
  if (action.type === 'tree')
    return {
      ...state,
      trees: { ...state.trees, [action.baseId]: action.documents },
      documentUnavailable:
        state.documentUnavailable ||
        (!!state.note &&
          state.note.document.baseId === action.baseId &&
          !action.documents.some((row) => row.id === state.note!.document.id)),
    }
  if (action.type === 'base')
    return {
      ...state,
      bases: state.bases.some((base) => base.id === action.base.id)
        ? state.bases.map((base) =>
            base.id === action.base.id ? action.base : base,
          )
        : [...state.bases, action.base],
    }
  const note = action.note
  return {
    ...state,
    trees: {
      ...state.trees,
      [note.document.baseId]: replaceDocument(
        state.trees[note.document.baseId] ?? [],
        note.document,
      ),
    },
    note: state.note?.document.id === note.document.id ? note : state.note,
  }
}
