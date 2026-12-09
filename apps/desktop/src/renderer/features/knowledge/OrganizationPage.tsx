import { useState } from 'react'
import { Button } from '@velin/ui/Button.tsx'
import { PanelCard, PanelNavigationRow } from '@velin/ui/Panel.tsx'
import { SegmentedControl } from '@velin/ui/SegmentedControl.tsx'
import { ConfirmationDialog } from '@velin/ui/ConfirmationDialog.tsx'
import { MoreActionsIcon, EditIcon, DeleteIcon } from '@velin/ui/icons/index.ts'
import type { EnterpriseSnapshot } from '@velin/contracts/knowledge'
import { ContextMenu, type ContextAnchor } from '../../components/ContextMenu'
import { EntryDialog } from './EntryDialog'
import { GroupEditor, MemberEditor } from './OrganizationForms'
import { useOrganization } from './useOrganization'
import './organization.css'

// 组织管理属于长期、反复进入的列表任务，使用完整管理页而不是任务卡片。
export function OrganizationPage({
  accountId,
  onChanged,
}: {
  accountId: string
  onChanged: () => void
}) {
  const { state, execute, load, write } = useOrganization(accountId, onChanged)
  const [section, setSection] = useState<'members' | 'groups'>('members'),
    [query, setQuery] = useState('')
  const [editing, setEditing] = useState<
    | { kind: 'member'; member: EnterpriseSnapshot['members'][number] | null }
    | { kind: 'group'; groupId: string }
    | { kind: 'newGroup'; id: string }
    | null
  >(null)
  const [menu, setMenu] = useState<{
      group: { id: string; name: string }
      anchor: ContextAnchor
    } | null>(null),
    [deleting, setDeleting] = useState<{
      id: string
      name: string
      revision: string
    } | null>(null)
  const snapshot = state.snapshot,
    locked = state.writing || state.pending || state.stale,
    normalized = query.trim().toLocaleLowerCase()
  const members =
    snapshot?.members.filter((member) =>
      `${member.name} ${member.email}`.toLocaleLowerCase().includes(normalized),
    ) ?? []
  const groups =
    snapshot?.groups.filter((group) =>
      group.name.toLocaleLowerCase().includes(normalized),
    ) ?? []
  return (
    <>
      <div className="organization-page">
        <div className="resource-management-heading">
          <h2>成员与权限组</h2>
          <p>
            {snapshot
              ? `${snapshot.members.length} 位成员 · ${snapshot.groups.length} 个权限组`
              : '正在读取组织资料…'}
          </p>
        </div>
        <div className="organization-manager">
          <div className="organization-toolbar">
            <SegmentedControl
              label="管理对象"
              options={[
                { value: 'members', label: '成员' },
                { value: 'groups', label: '权限组' },
              ]}
              value={section}
              onChange={(value) => {
                setSection(value)
                setQuery('')
              }}
            />
            <Button
              variant="secondary"
              sizeLabel={section === 'members' ? '添加成员' : '新建权限组'}
              disabled={locked}
              onClick={() =>
                setEditing(
                  section === 'members'
                    ? { kind: 'member', member: null }
                    : { kind: 'newGroup', id: crypto.randomUUID() },
                )
              }
            >
              {section === 'members' ? '添加成员' : '新建权限组'}
            </Button>
          </div>
          <input
            className="field-input"
            type="search"
            aria-label="搜索组织成员或权限组"
            placeholder={
              section === 'members' ? '搜索姓名或邮箱' : '搜索权限组'
            }
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {state.error ? (
            <div role="alert" className="knowledge-feedback is-error">
              {state.error}
              <Button
                variant="secondary"
                disabled={state.writing || state.pending}
                onClick={() => void load()}
              >
                重新读取
              </Button>
            </div>
          ) : null}
          <div className="organization-list" aria-busy={state.pending}>
            {!snapshot && state.pending ? (
              <p role="status">正在读取组织资料…</p>
            ) : null}
            {snapshot &&
            (section === 'members' ? members.length : groups.length) > 0 ? (
              <PanelCard>
                {section === 'members'
                  ? members.map((member) => (
                      <PanelNavigationRow
                        key={member.userId}
                        title={`${member.name} · ${member.email}`}
                        description={`${member.role === 'admin' ? '公司管理员' : '普通成员'} · ${member.enabled ? '已启用' : '已停用'}${member.groupIds.length ? ' · ' + member.groupIds.map((id) => snapshot.groups.find((group) => group.id === id)?.name ?? '已移除权限组').join('、') : ''}`}
                        disabled={locked}
                        onClick={() => setEditing({ kind: 'member', member })}
                      />
                    ))
                  : groups.map((group) => (
                      <PanelNavigationRow
                        key={group.id}
                        title={group.name}
                        description={`${snapshot.members.filter((member) => member.groupIds.includes(group.id)).length} 位成员`}
                        disabled={locked}
                        onClick={() =>
                          setEditing({ kind: 'group', groupId: group.id })
                        }
                      >
                        <button
                          className="panel-icon-action"
                          type="button"
                          aria-label={`权限组操作：${group.name}`}
                          disabled={locked}
                          onClick={(event) => {
                            const trigger = event.currentTarget
                            setMenu({
                              group,
                              anchor: {
                                kind: 'element',
                                trigger,
                                align: 'end',
                              },
                            })
                          }}
                        >
                          <MoreActionsIcon aria-hidden="true" />
                        </button>
                      </PanelNavigationRow>
                    ))}
              </PanelCard>
            ) : null}
            {snapshot &&
            !(section === 'members' ? members.length : groups.length) ? (
              <p className="knowledge-feedback">
                {normalized
                  ? '没有匹配的结果'
                  : section === 'members'
                    ? '暂无成员'
                    : '暂无权限组'}
              </p>
            ) : null}
          </div>
        </div>
      </div>
      {editing?.kind === 'member' && snapshot ? (
        <MemberEditor
          snapshot={snapshot}
          member={editing.member}
          onWrite={write}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {editing?.kind === 'group' ? (
        <GroupEditor
          groupId={editing.groupId}
          execute={execute}
          onWrite={write}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {editing?.kind === 'newGroup' && snapshot ? (
        <EntryDialog
          title="新建权限组"
          initialValue=""
          onClose={() => setEditing(null)}
          onSave={(name) =>
            write({
              action: 'createGroup',
              input: {
                id: editing.id,
                name,
                expectedRevision: snapshot.revision,
              },
            })
          }
        />
      ) : null}
      {menu && snapshot ? (
        <ContextMenu
          anchor={menu.anchor}
          onClose={() => setMenu(null)}
          actions={[
            {
              id: 'edit',
              label: '编辑权限组',
              icon: EditIcon,
              run: () => setEditing({ kind: 'group', groupId: menu.group.id }),
            },
            {
              id: 'delete',
              label: '删除权限组',
              icon: DeleteIcon,
              tone: 'danger',
              run: () =>
                setDeleting({ ...menu.group, revision: snapshot.revision }),
            },
          ]}
        />
      ) : null}
      {deleting ? (
        <ConfirmationDialog
          title="删除权限组"
          confirmLabel="删除权限组"
          onClose={() => setDeleting(null)}
          onConfirm={() =>
            write({
              action: 'deleteGroup',
              groupId: deleting.id,
              input: { expectedRevision: deleting.revision },
            })
          }
        >
          删除“{deleting.name}
          ”后，成员通过此组获得的知识库访问权限将被收回，成员账号和文档保留。
        </ConfirmationDialog>
      ) : null}
    </>
  )
}
