import { useMemo, useState } from 'react'
import type { ReactNode, MouseEvent } from 'react'
import {
  KnowledgeIcon as BookOpen,
  LoadingIcon,
  DisclosureDownIcon as ChevronDown,
  DisclosureRightIcon as ChevronRight,
  DocumentIcon as FileText,
  AddIcon,
} from '@velin/ui/icons/index.ts'
import type { ResourceTarget } from './resource-target'
import { documentPath } from './tree'
import {
  initialResourceExpansion,
  revealResourceSelection,
  toggleResourcePage,
} from './resource-expansion'
import { TruncatedText } from '@velin/ui/TruncatedText.tsx'
import type {
  WorkspaceBase,
  WorkspaceDocument,
} from '@velin/contracts/knowledge-workspace'
export function ResourceTree({
  base,
  documents,
  selectedId,
  pendingId,
  heading = false,
  onEntry,
  onExpand,
  onContextMenu,
  canCreate,
  onCreate,
}: {
  base: WorkspaceBase
  documents: readonly WorkspaceDocument[] | undefined
  pendingId: string | null
  selectedId: string | null
  heading?: boolean
  onEntry: (entry: WorkspaceDocument) => void
  onExpand: () => void
  onContextMenu: (
    event: MouseEvent<HTMLElement>,
    target: ResourceTarget,
  ) => void
  canCreate: boolean
  onCreate: () => void
}) {
  const [choice, setChoice] = useState(() =>
    initialResourceExpansion(base.scope === 'personal'),
  )
  const children = useMemo(() => {
    const byParent = new Map<string | null, WorkspaceDocument[]>()
    for (const document of documents ?? []) {
      const siblings = byParent.get(document.parentId) ?? []
      siblings.push(document)
      byParent.set(document.parentId, siblings)
    }
    return byParent
  }, [documents])
  let ancestors: string[] = []
  const selected = documents?.some((document) => document.id === selectedId)
  if (selected) {
    try {
      ancestors = documentPath(documents ?? [], selectedId)
        .slice(0, -1)
        .map((document) => document.id)
    } catch {
      /* 损坏目录由主区域提供重新读取入口。 */
    }
  }
  const expansion = revealResourceSelection(
    choice,
    selectedId,
    selectedId === base.id || !!selected,
    ancestors,
  )
  if (expansion !== choice) setChoice(expansion)
  const expanded = expansion.expanded
  const pageOpen = (id: string) => expansion.expandedPages.get(id) ?? false

  function toggle() {
    setChoice((previous) => ({ ...previous, expanded: !previous.expanded }))
    if (!expanded) onExpand()
  }
  function rows(parentId: string | null, depth = 0): ReactNode {
    if (depth > 32) return null
    return children.get(parentId)?.map((document) => (
      <div key={document.id} className="resource-tree-entry">
        <div
          data-resource-id={document.id}
          onContextMenu={(event) =>
            onContextMenu(event, { kind: 'entry', entry: document })
          }
          className={`resource-tree-row ${document.id === selectedId ? 'is-selected' : ''}`}
          style={{
            paddingInlineStart: `calc(var(--sidebar-item-inline-padding) + ${12 + depth * 14}px)`,
          }}
          onClick={() => onEntry(document)}
        >
          <button
            className="resource-tree-link"
            type="button"
            aria-busy={document.id === pendingId}
            aria-current={document.id === selectedId ? 'page' : undefined}
            onClick={(event) => {
              event.stopPropagation()
              onEntry(document)
            }}
          >
            {document.id === pendingId ? (
              <LoadingIcon
                className="resource-navigation-spinner"
                aria-hidden="true"
              />
            ) : (
              <FileText aria-hidden="true" />
            )}
            <TruncatedText>{document.title}</TruncatedText>
          </button>
          {children.has(document.id) ? (
            <button
              className="resource-link-disclosure"
              type="button"
              aria-label={`${pageOpen(document.id) ? '收起' : '展开'}${document.title}`}
              aria-expanded={pageOpen(document.id)}
              onClick={(event) => {
                event.stopPropagation()
                setChoice((previous) =>
                  toggleResourcePage(previous, document.id),
                )
              }}
            >
              {pageOpen(document.id) ? <ChevronDown /> : <ChevronRight />}
            </button>
          ) : null}
          <span className="resource-tree-spacer" aria-hidden="true" />
        </div>
        {pageOpen(document.id) ? (
          <div className="resource-tree-children">
            {rows(document.id, depth + 1)}
          </div>
        ) : null}
      </div>
    ))
  }
  return (
    <div className="resource-tree">
      <div
        data-resource-id={base.id}
        onContextMenu={(event) => onContextMenu(event, { kind: 'base', base })}
        className={`resource-tree-row resource-space-row ${heading ? 'resource-group-heading' : ''} ${selectedId === base.id ? 'is-selected' : ''}`}
        onClick={toggle}
      >
        <button
          className={`resource-space-toggle ${heading ? 'resource-group-toggle' : ''}`}
          type="button"
          aria-expanded={expanded}
          aria-busy={base.id === pendingId}
          onClick={(event) => {
            event.stopPropagation()
            toggle()
          }}
        >
          {heading ? null : <BookOpen aria-hidden="true" />}
          <TruncatedText>{base.name}</TruncatedText>
          {base.archived ? <small>已归档</small> : null}
        </button>
        {base.id === pendingId ? (
          <span
            className="resource-space-disclosure is-pending"
            aria-hidden="true"
          >
            <LoadingIcon className="resource-navigation-spinner" />
          </span>
        ) : (
          <button
            className="resource-space-disclosure"
            type="button"
            aria-label={`${expanded ? '收起' : '展开'}${base.name}`}
            aria-expanded={expanded}
            onClick={(event) => {
              event.stopPropagation()
              toggle()
            }}
          >
            {expanded ? (
              <ChevronDown aria-hidden="true" />
            ) : (
              <ChevronRight aria-hidden="true" />
            )}
          </button>
        )}
        <span className="resource-tree-spacer" aria-hidden="true" />
        {canCreate ? (
          <button
            className="panel-icon-action resource-add-page"
            type="button"
            aria-label={`在${base.name}中新建页面`}
            onClick={(event) => {
              event.stopPropagation()
              onCreate()
            }}
          >
            <AddIcon aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {expanded ? (
        <div className="resource-tree-children">{rows(null)}</div>
      ) : null}
    </div>
  )
}
