import { useState } from 'react'
import type { MouseEvent } from 'react'
import { Button } from '@velin/ui/Button.tsx'
import {
  CreateDocumentIcon,
  MoreActionsIcon,
  AddIcon,
  CreateTeamIcon,
  EditIcon,
  DeleteIcon,
} from '@velin/ui/icons/index.ts'
import { ContextMenu } from '../../components/ContextMenu'
import type { ContextAnchor } from '../../components/ContextMenu'

export function ResourceMenu({
  isActive,
  canWrite,
  canCreateTeam,
  onDocument,
  nested = false,
  onTeam,
  placement = 'sidebar',
  onContextMenu,
}: {
  isActive: boolean
  canWrite: boolean
  canCreateTeam: boolean
  onDocument: () => void
  nested?: boolean
  onTeam: () => void
  placement?: 'sidebar' | 'toolbar'
  onContextMenu?: (event: MouseEvent<HTMLElement>) => void
}) {
  const [anchor, setAnchor] = useState<ContextAnchor | null>(null)
  if (!isActive && anchor) setAnchor(null)
  const props = {
    'aria-haspopup': 'menu' as const,
    'aria-expanded': !!anchor,
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      setAnchor(null)
      onContextMenu?.(event)
    },
    onClick: (event: MouseEvent<HTMLButtonElement>) =>
      setAnchor(
        anchor
          ? null
          : {
              kind: 'element',
              trigger: event.currentTarget,
              align: placement === 'toolbar' ? 'end' : 'start',
            },
      ),
  }
  const content = (
    <>
      <AddIcon aria-hidden="true" />
      <span>新建</span>
    </>
  )
  return (
    <div className="resource-new">
      {placement === 'toolbar' ? (
        <Button variant="secondary" sizeLabel="新建内容" {...props}>
          {content}
        </Button>
      ) : (
        <button type="button" className="new-conversation-button" {...props}>
          {content}
        </button>
      )}
      {anchor ? (
        <ContextMenu
          anchor={anchor}
          onClose={() => setAnchor(null)}
          actions={[
            {
              id: 'document',
              label: nested ? '新建子页面' : '新建页面',
              icon: CreateDocumentIcon,
              disabled: !canWrite,
              run: onDocument,
            },
            {
              id: 'team',
              label: '新建团队空间',
              icon: CreateTeamIcon,
              disabled: !canCreateTeam,
              run: onTeam,
            },
          ]}
        />
      ) : null}
    </div>
  )
}

export function EntryActions({
  isActive,
  onRename,
  onTrash,
}: {
  isActive: boolean
  onRename: () => void
  onTrash: () => void
}) {
  const [anchor, setAnchor] = useState<ContextAnchor | null>(null)
  if (!isActive && anchor) setAnchor(null)
  return (
    <div
      className="resource-row-actions"
      onClick={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        className="panel-icon-action"
        aria-label="资料操作"
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onClick={(event) =>
          setAnchor(
            anchor
              ? null
              : { kind: 'element', trigger: event.currentTarget, align: 'end' },
          )
        }
      >
        <MoreActionsIcon aria-hidden="true" />
      </button>
      {anchor ? (
        <ContextMenu
          anchor={anchor}
          onClose={() => setAnchor(null)}
          actions={[
            { id: 'rename', label: '重命名', icon: EditIcon, run: onRename },
            {
              id: 'trash',
              label: '移入回收站',
              icon: DeleteIcon,
              tone: 'danger',
              run: onTrash,
            },
          ]}
        />
      ) : null}
    </div>
  )
}
