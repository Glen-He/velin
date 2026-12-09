import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pageFromMarkdown } from '@velin/contracts/page-markdown'
import type {
  WorkspaceBase,
  WorkspacePage,
} from '@velin/contracts/knowledge-workspace'
import {
  initialWorkspaceState,
  sameLocation,
  workspaceReducer,
} from '../src/renderer/features/knowledge/workspace-state'
import {
  initialResourceExpansion,
  revealResourceSelection,
  toggleResourcePage,
} from '../src/renderer/features/knowledge/resource-expansion'

const base: WorkspaceBase = {
  id: 'personal',
  ownerUserId: 'user',
  scope: 'personal',
  name: '我的资料',
  role: 'manager',
  revision: '1',
  archived: false,
  companyReadable: false,
  documentCount: 2,
}
const team: WorkspaceBase = {
  ...base,
  id: 'team',
  scope: 'organization',
  name: '研发',
}
function note(id: string, baseId = base.id): WorkspacePage {
  return {
    format: 'page',
    document: {
      id,
      baseId,
      parentId: null,
      title: id,
      kind: 'note',
      revision: '1',
      createdByName: '用户',
      updatedAt: 1,
    },
    content: pageFromMarkdown(id),
  }
}
const current = note('current')
const target = note('target', team.id)
const location = (value: WorkspacePage) => ({
  baseId: value.document.baseId,
  noteId: value.document.id,
})
const displayed = {
  ...initialWorkspaceState,
  bases: [base, team],
  note: current,
  location: location(current),
  documentKey: 1,
}

test('navigation retains the current document until the replacement editor is ready', () => {
  const fetching = workspaceReducer(displayed, {
    type: 'navigation-started',
    version: 2,
    location: location(target),
  })
  const preparing = workspaceReducer(fetching, {
    type: 'navigation-loaded',
    version: 2,
    note: target,
  })
  for (const state of [fetching, preparing]) {
    assert.equal(state.note, current)
    assert.equal(state.location, displayed.location)
    assert.equal(state.documentKey, 1)
    assert.equal(state.busy, true)
  }
  const ready = workspaceReducer(preparing, {
    type: 'navigation-ready',
    version: 2,
  })
  assert.equal(ready.note, target)
  assert.deepEqual(ready.location, location(target))
  assert.equal(ready.documentKey, 2)
  assert.equal(ready.navigation, null)
  assert.equal(ready.busy, false)
})

test('superseded reads, editor completions and failures cannot replace the latest selection', () => {
  const first = workspaceReducer(displayed, {
    type: 'navigation-started',
    version: 2,
    location: location(target),
  })
  const last = workspaceReducer(first, {
    type: 'navigation-started',
    version: 3,
    location: null,
  })
  assert.equal(
    workspaceReducer(last, {
      type: 'navigation-loaded',
      version: 2,
      note: target,
    }),
    last,
  )
  assert.equal(
    workspaceReducer(last, { type: 'navigation-ready', version: 2 }),
    last,
  )
  assert.equal(
    workspaceReducer(last, {
      type: 'navigation-failed',
      message: '失败',
    }),
    last,
  )
  assert.equal(
    workspaceReducer(last, { type: 'navigation-ready', version: 3 }),
    last,
  )
  const recent = workspaceReducer(last, {
    type: 'navigation-loaded',
    version: 3,
    note: null,
    recent: [],
  })
  assert.equal(recent.location, null)
  assert.equal(recent.note, null)
})

test('failed or cancelled navigation preserves the mounted draft identity', () => {
  const fetching = workspaceReducer(displayed, {
    type: 'navigation-started',
    version: 2,
    location: location(target),
  })
  const failed = workspaceReducer(fetching, {
    type: 'navigation-failed',
    version: 2,
    message: '读取失败',
  })
  assert.equal(failed.note, current)
  assert.equal(failed.documentKey, 1)
  assert.deepEqual(failed.navigationError?.location, location(target))
  const cancelled = workspaceReducer(failed, { type: 'navigation-cancelled' })
  assert.equal(cancelled.note, current)
  assert.equal(cancelled.navigationError, null)
  assert.equal(cancelled.busy, false)
  assert.ok(sameLocation(location(current), displayed.location))
  assert.ok(!sameLocation(location(current), location(target)))
})

test('file previews commit directly and revoked target spaces cannot be displayed', () => {
  const fetching = workspaceReducer(displayed, {
    type: 'navigation-started',
    version: 2,
    location: location(target),
  })
  const file = {
    format: 'text' as const,
    content: '文件预览',
    document: { ...target.document, kind: 'file' as const },
  }
  assert.equal(
    workspaceReducer(fetching, {
      type: 'navigation-loaded',
      version: 2,
      note: file,
    }).note,
    file,
  )
  const prepared = workspaceReducer(fetching, {
    type: 'navigation-loaded',
    version: 2,
    note: target,
  })
  const revoked = workspaceReducer(prepared, {
    type: 'refreshed',
    bases: [base],
    homeId: base.id,
    recent: [],
    canCreateTeam: false,
    canManageOrganization: false,
  })
  assert.equal(revoked.navigation, null)
  const result = workspaceReducer(revoked, {
    type: 'navigation-ready',
    version: 2,
  })
  assert.equal(result.note, current)
  assert.ok(result.navigationError)
})

test('save and permission receipts preserve sidebar row order', () => {
  const state = {
    ...displayed,
    trees: { [base.id]: [current.document, note('second').document] },
  }
  const saved = workspaceReducer(state, {
    type: 'saved',
    note: {
      ...current,
      document: { ...current.document, title: '更新.md', revision: '2' },
    },
  })
  assert.deepEqual(
    saved.trees[base.id]?.map((row) => row.id),
    ['current', 'second'],
  )
  assert.deepEqual(
    workspaceReducer(saved, {
      type: 'base',
      base: { ...base, name: '重命名' },
    }).bases.map((row) => row.id),
    [base.id, team.id],
  )
})

test('switching from team to personal retains open ancestor pages and root', () => {
  const opened = revealResourceSelection(
    initialResourceExpansion(false),
    'team-note',
    true,
    ['parent-page', 'nested'],
  )
  const left = revealResourceSelection(opened, 'personal-note', false, [])
  assert.equal(left.expanded, true)
  assert.equal(left.expandedPages.get('nested'), true)
  const returned = revealResourceSelection(left, 'team-sibling', true, [
    'other',
  ])
  assert.equal(returned.expandedPages.get('parent-page'), true)
  assert.equal(returned.expandedPages.get('other'), true)
})

test('explicit page collapse survives rerenders and new data reveals an unresolved selection', () => {
  const opened = revealResourceSelection(
    initialResourceExpansion(false),
    'document',
    true,
    ['parent-page'],
  )
  const collapsed = toggleResourcePage(
    { ...opened, expanded: false },
    'parent-page',
  )
  assert.equal(
    revealResourceSelection(collapsed, 'document', true, ['parent-page']),
    collapsed,
  )
  assert.equal(collapsed.expandedPages.get('parent-page'), false)
  const unresolved = revealResourceSelection(
    initialResourceExpansion(false),
    'document',
    false,
    [],
  )
  const resolved = revealResourceSelection(unresolved, 'document', true, [
    'parent-page',
  ])
  assert.equal(resolved.expanded, true)
  assert.equal(resolved.expandedPages.get('parent-page'), true)
})

test('background deletion freezes an open document without destroying its draft source', () => {
  const current = note('current')
  const state = {
    ...initialWorkspaceState,
    bases: [base],
    location: { baseId: base.id, noteId: current.document.id },
    note: current,
    trees: { [base.id]: [current.document] },
  }
  const deleted = workspaceReducer(state, {
    type: 'tree',
    baseId: base.id,
    documents: [],
  })
  assert.equal(deleted.note, current)
  assert.equal(deleted.documentUnavailable, true)
  const restored = workspaceReducer(deleted, {
    type: 'tree',
    baseId: base.id,
    documents: [current.document],
  })
  assert.equal(restored.documentUnavailable, true)
  const removed = workspaceReducer(state, {
    type: 'removed',
    documentIds: [current.document.id],
  })
  assert.equal(removed.note, null)
  assert.equal(removed.location?.noteId, null)
  assert.equal(removed.documentUnavailable, false)
})

test('moving an open page replaces only its parent metadata and preserves the editor generation', () => {
  const current = note('moving')
  const state = {
    ...initialWorkspaceState,
    bases: [base],
    location: { baseId: base.id, noteId: current.document.id },
    note: current,
    documentKey: 1,
    trees: { [base.id]: [current.document] },
  }
  const updated = workspaceReducer(state, {
    type: 'document-updated',
    document: { ...current.document, parentId: 'parent', revision: '2' },
  })
  assert.equal(updated.note?.document.parentId, 'parent')
  assert.equal(updated.note?.document.revision, '2')
  assert.deepEqual(updated.note?.content, current.content)
  assert.equal(updated.documentKey, 1)
  const started = workspaceReducer(updated, {
    type: 'navigation-started',
    version: 3,
    location: null,
  })
  assert.notEqual(started.documentKey, started.navigation?.version)
})

test('moving the selected page reveals its new ancestor path without collapsing the old location', () => {
  const initial = revealResourceSelection(
    initialResourceExpansion(true),
    'page',
    true,
    ['old-parent'],
  )
  const moved = revealResourceSelection(initial, 'page', true, ['new-parent'])
  assert.equal(moved.expandedPages.get('new-parent'), true)
  assert.equal(moved.expandedPages.get('old-parent'), true)
  const collapsed = toggleResourcePage(moved, 'new-parent')
  assert.equal(
    revealResourceSelection(collapsed, 'page', true, ['new-parent']),
    collapsed,
  )
})
