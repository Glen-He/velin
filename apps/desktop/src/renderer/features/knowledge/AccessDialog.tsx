import { useEffect, useRef, useState } from 'react'
import { DeleteIcon as Trash2 } from '@velin/ui/icons/index.ts'
import { Button, ActionGroup } from '@velin/ui/Button.tsx'
import { Select } from '@velin/ui/Select.tsx'
import { TruncatedText } from '@velin/ui/TruncatedText.tsx'
import { errorMessage } from '@velin/contracts/error-copy'
import type {
  WorkspaceAccess,
  WorkspaceBase,
} from '@velin/contracts/knowledge-workspace'
import { CardDialog } from '../../components/CardDialog'
const roles = [
  { value: 'reader', label: '可阅读' },
  { value: 'editor', label: '可编辑' },
  { value: 'manager', label: '可管理' },
]
export function AccessDialog({
  accountId,
  base,
  onClose,
  onSaved,
}: {
  accountId: string
  base: WorkspaceBase
  onClose: () => void
  onSaved: (base: WorkspaceBase) => void
}) {
  const baseId = base.id
  const [data, setData] = useState<WorkspaceAccess | null>(null),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false)
  const mounted = useRef(false),
    occupied = useRef(false)
  const [retry, setRetry] = useState(0)
  // 读取完成前的结构与读取后一致，避免卡片先以矮高度出现再被内容撑开。
  const scope = data?.base.scope ?? base.scope
  const companyReadable = data?.base.companyReadable ?? base.companyReadable
  useEffect(() => {
    let active = true
    mounted.current = true
    void window.velin.knowledge
      .execute(accountId, { action: 'readAccess', baseId })
      .then((result) => {
        if (active && result.action === 'readAccess') {
          setData(result.access)
          setError(null)
        }
      })
      .catch((cause) => {
        if (active) setError(errorMessage(cause, '读取权限失败。'))
      })
    return () => {
      active = false
      mounted.current = false
    }
  }, [accountId, baseId, retry])
  async function save() {
    if (!data || occupied.current) return
    occupied.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await window.velin.knowledge.execute(accountId, {
        action: 'saveAccess',
        baseId,
        expectedRevision: data.base.revision,
        companyReadable: data.base.companyReadable,
        users: data.users,
        groups: data.groups,
      })
      if (result.action !== 'saveAccess') throw new Error('权限保存回执无效。')
      if (mounted.current) {
        onSaved(result.base)
        onClose()
      }
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause, '保存权限失败。'))
    } finally {
      occupied.current = false
      if (mounted.current) setBusy(false)
    }
  }
  return (
    <CardDialog
      closeDisabled={busy}
      title="共享与权限"
      width="list"
      onClose={() => {
        if (!occupied.current) onClose()
      }}
    >
      <div className="knowledge-form knowledge-access" aria-busy={!data}>
        {error ? (
          <p className="knowledge-feedback is-error" role="alert">
            {error}
            {data ? null : (
              <button
                className="text-action"
                type="button"
                onClick={() => setRetry((value) => value + 1)}
              >
                重新读取
              </button>
            )}
          </p>
        ) : null}
        {data || !error ? (
          <p className="knowledge-hint">
            {data
              ? '库内文档继承此处权限。移除成员或权限组后，其后续访问和编辑将重新校验。'
              : '正在读取权限…'}
          </p>
        ) : null}
        {scope === 'organization' ? (
          <label className="knowledge-checkbox">
            <input
              type="checkbox"
              disabled={!data || busy || !data.canShare}
              checked={companyReadable}
              onChange={(event) => {
                if (!data) return
                setData({
                  ...data,
                  base: {
                    ...data.base,
                    companyReadable: event.target.checked,
                  },
                })
              }}
            />
            所有有效公司成员可阅读
          </label>
        ) : null}
        <section>
          <h3>成员</h3>
          <Select
            label="添加共享成员"
            value=""
            disabled={
              !data || busy || !data.canShare || data.users.length >= 200
            }
            options={
              data
                ? [
                    { value: '', label: '添加成员' },
                    ...data.directory
                      .filter(
                        (user) =>
                          user.userId !== data.base.ownerUserId &&
                          !data.users.some((g) => g.userId === user.userId),
                      )
                      .map((user) => ({
                        value: user.userId,
                        label: `${user.name} · ${user.email}`,
                      })),
                  ]
                : [{ value: '', label: '添加成员' }]
            }
            onValueChange={(userId) => {
              if (!data || !userId) return
              setData({
                ...data,
                users: [...data.users, { userId, role: 'reader' }],
              })
            }}
          />
          {data
            ? data.users.map((grant) => (
                <div className="knowledge-grant" key={grant.userId}>
                  <TruncatedText>
                    {data.directory.find((user) => user.userId === grant.userId)
                      ?.email ?? '已停用成员'}
                  </TruncatedText>
                  <Select
                    disabled={busy || !data.canShare}
                    label="成员权限"
                    value={grant.role}
                    options={roles}
                    onValueChange={(role) =>
                      setData({
                        ...data,
                        users: data.users.map((row) =>
                          row.userId === grant.userId
                            ? {
                                ...row,
                                role:
                                  role === 'manager'
                                    ? 'manager'
                                    : role === 'editor'
                                      ? 'editor'
                                      : 'reader',
                              }
                            : row,
                        ),
                      })
                    }
                  />
                  <button
                    type="button"
                    className="panel-icon-action"
                    data-tone="danger"
                    aria-label="移除成员权限"
                    disabled={busy || !data.canShare}
                    onClick={() =>
                      setData({
                        ...data,
                        users: data.users.filter(
                          (row) => row.userId !== grant.userId,
                        ),
                      })
                    }
                  >
                    <Trash2 aria-hidden="true" />
                  </button>
                </div>
              ))
            : null}
        </section>
        <section>
          <h3>权限组</h3>
          <Select
            label="添加共享权限组"
            value=""
            disabled={
              !data || busy || !data.canShare || data.groups.length >= 100
            }
            options={
              data
                ? [
                    { value: '', label: '添加权限组' },
                    ...data.availableGroups
                      .filter(
                        (group) =>
                          !data.groups.some((g) => g.groupId === group.id),
                      )
                      .map((group) => ({ value: group.id, label: group.name })),
                  ]
                : [{ value: '', label: '添加权限组' }]
            }
            onValueChange={(groupId) => {
              if (!data || !groupId) return
              setData({
                ...data,
                groups: [...data.groups, { groupId, role: 'reader' }],
              })
            }}
          />
          {data
            ? data.groups.map((grant) => (
                <div className="knowledge-grant" key={grant.groupId}>
                  <TruncatedText>
                    {data.availableGroups.find(
                      (group) => group.id === grant.groupId,
                    )?.name ?? '已移除权限组'}
                  </TruncatedText>
                  <Select
                    disabled={busy || !data.canShare}
                    label="权限组权限"
                    value={grant.role}
                    options={roles.slice(0, 2)}
                    onValueChange={(role) =>
                      setData({
                        ...data,
                        groups: data.groups.map((row) =>
                          row.groupId === grant.groupId
                            ? {
                                ...row,
                                role: role === 'editor' ? 'editor' : 'reader',
                              }
                            : row,
                        ),
                      })
                    }
                  />
                  <button
                    type="button"
                    className="panel-icon-action"
                    data-tone="danger"
                    aria-label="移除权限组授权"
                    disabled={busy || !data.canShare}
                    onClick={() =>
                      setData({
                        ...data,
                        groups: data.groups.filter(
                          (row) => row.groupId !== grant.groupId,
                        ),
                      })
                    }
                  >
                    <Trash2 aria-hidden="true" />
                  </button>
                </div>
              ))
            : null}
        </section>
        {data && !data.canShare ? (
          <p className="knowledge-hint">加入公司后可向公司成员或权限组共享。</p>
        ) : null}
        <ActionGroup className="knowledge-dialog-actions">
          <Button variant="outline" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            sizeLabel="保存权限"
            disabled={!data || busy || !data.canShare}
            onClick={() => void save()}
          >
            {busy ? '保存中…' : '保存权限'}
          </Button>
        </ActionGroup>
      </div>
    </CardDialog>
  )
}
