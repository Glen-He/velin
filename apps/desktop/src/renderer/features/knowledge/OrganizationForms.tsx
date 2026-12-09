import { useEffect, useId, useRef, useState } from 'react'
import { ActionGroup, Button } from '@velin/ui/Button.tsx'
import { Select } from '@velin/ui/Select.tsx'
import { TruncatedText } from '@velin/ui/TruncatedText.tsx'
import { errorMessage } from '@velin/contracts/error-copy'
import {
  enterpriseMemberInputSchema,
  enterpriseGroupUpdateSchema,
} from '@velin/contracts/knowledge'
import type {
  EnterpriseSnapshot,
  EnterpriseGroupDetails,
  EnterpriseGroupUpdate,
} from '@velin/contracts/knowledge'
import type {
  OrganizationCommand,
  OrganizationResult,
} from '@velin/contracts/organization'
import { CardDialog } from '../../components/CardDialog'
import type { OrganizationMutation } from './organization-state'

function useOrganizationTask(onClose: () => void) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null)
  const active = useRef(false),
    occupied = useRef(false)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  async function submit(task: () => Promise<void>) {
    if (occupied.current) return
    occupied.current = true
    setBusy(true)
    setError(null)
    try {
      await task()
      if (active.current) onClose()
    } catch (cause) {
      if (active.current) setError(errorMessage(cause, '操作失败，请重试。'))
    } finally {
      occupied.current = false
      if (active.current) setBusy(false)
    }
  }
  return {
    busy,
    error,
    submit,
    close: () => {
      if (!occupied.current) onClose()
    },
  }
}

export function MemberEditor({
  snapshot,
  member,
  onWrite,
  onClose,
}: {
  snapshot: EnterpriseSnapshot
  member: EnterpriseSnapshot['members'][number] | null
  onWrite: (command: OrganizationMutation) => Promise<void>
  onClose: () => void
}) {
  const [email, setEmail] = useState(member?.email ?? ''),
    [role, setRole] = useState<'admin' | 'member'>(member?.role ?? 'member'),
    [enabled, setEnabled] = useState(member?.enabled ?? true),
    [groupIds, setGroupIds] = useState(member?.groupIds ?? [])
  const [revision] = useState(snapshot.revision)
  const [emailError, setEmailError] = useState<string | null>(null)
  const emailErrorId = useId()
  const task = useOrganizationTask(onClose)
  return (
    <CardDialog
      closeDisabled={task.busy}
      title={member ? '编辑成员' : '添加成员'}
      onClose={task.close}
    >
      <form
        className="knowledge-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          if (
            !enterpriseMemberInputSchema.shape.email.safeParse(email.trim())
              .success
          ) {
            setEmailError('请填写有效的员工邮箱。')
            return
          }
          setEmailError(null)
          void task.submit(async () => {
            const parsed = enterpriseMemberInputSchema.safeParse({
              email: email.trim(),
              role,
              enabled,
              groupIds,
              expectedRevision: revision,
            })
            if (!parsed.success)
              throw new Error('请填写有效的员工邮箱，并核对成员设置。')
            await onWrite({ action: 'saveMember', input: parsed.data })
          })
        }}
      >
        <label>
          员工邮箱
          <input
            className="field-input"
            type="email"
            aria-invalid={!!emailError}
            aria-describedby={emailError ? emailErrorId : undefined}
            autoComplete="email"
            aria-required="true"
            value={email}
            readOnly={!!member}
            disabled={task.busy}
            maxLength={320}
            onChange={(event) => {
              setEmail(event.target.value)
              setEmailError(null)
            }}
          />
        </label>
        {emailError ? (
          <p
            id={emailErrorId}
            role="alert"
            className="knowledge-feedback is-error"
          >
            {emailError}
          </p>
        ) : null}
        {!member ? (
          <p className="knowledge-hint">
            员工需先完成注册和邮箱验证，添加后才能访问已授权的公司资料。
          </p>
        ) : null}
        <label>
          成员角色
          <Select
            label="成员角色"
            value={role}
            disabled={task.busy}
            options={[
              { value: 'member', label: '普通成员' },
              { value: 'admin', label: '公司管理员' },
            ]}
            onValueChange={(value) =>
              setRole(value === 'admin' ? 'admin' : 'member')
            }
          />
        </label>
        {role === 'admin' ? (
          <p className="knowledge-hint">
            公司管理员可以维护成员、权限组和公司管理的知识库。
          </p>
        ) : null}
        <label className="knowledge-checkbox">
          <input
            type="checkbox"
            checked={enabled}
            disabled={task.busy}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          启用公司资料访问权限
        </label>
        {!enabled ? (
          <p className="knowledge-hint">
            停用后收回公司资料访问权限。个人账号的停用由账号管理单独处理。
          </p>
        ) : null}
        <fieldset className="organization-options" disabled={task.busy}>
          <legend>权限组</legend>
          {snapshot.groups.map((group) => (
            <label className="knowledge-checkbox" key={group.id}>
              <input
                type="checkbox"
                checked={groupIds.includes(group.id)}
                onChange={(event) =>
                  setGroupIds((previous) =>
                    event.target.checked
                      ? [...previous, group.id]
                      : previous.filter((id) => id !== group.id),
                  )
                }
              />
              <TruncatedText>{group.name}</TruncatedText>
            </label>
          ))}
          {!snapshot.groups.length ? (
            <p className="knowledge-hint">暂无权限组，可先保存成员。</p>
          ) : null}
        </fieldset>
        {task.error ? (
          <p className="knowledge-feedback is-error" role="alert">
            {task.error}
          </p>
        ) : null}
        <ActionGroup>
          <Button variant="outline" disabled={task.busy} onClick={task.close}>
            取消
          </Button>
          <Button
            type="submit"
            sizeLabel="保存成员"
            disabled={task.busy || !email.trim()}
          >
            {task.busy ? '保存中…' : '保存成员'}
          </Button>
        </ActionGroup>
      </form>
    </CardDialog>
  )
}

export function GroupEditor({
  groupId,
  execute,
  onWrite,
  onClose,
}: {
  groupId: string
  execute: (command: OrganizationCommand) => Promise<OrganizationResult>
  onWrite: (command: OrganizationMutation) => Promise<void>
  onClose: () => void
}) {
  const [data, setData] = useState<EnterpriseGroupDetails | null>(null),
    [draft, setDraft] = useState<EnterpriseGroupUpdate | null>(null),
    [readError, setReadError] = useState<string | null>(null),
    [attempt, setAttempt] = useState(0),
    [query, setQuery] = useState('')
  const task = useOrganizationTask(onClose)
  useEffect(() => {
    let active = true
    void execute({ action: 'readGroup', groupId })
      .then((result) => {
        if (result.action !== 'readGroup')
          throw new Error(
            result.action === 'accessDenied'
              ? '组织管理权限已变化。'
              : '权限组回执无效。',
          )
        if (active) {
          setData(result.group)
          setDraft({
            name: result.group.name,
            expectedRevision: result.group.revision,
            memberIds: result.group.members
              .filter((member) => member.assigned)
              .map((member) => member.userId),
            baseGrants: result.group.bases.flatMap((base) =>
              base.role ? [{ baseId: base.id, role: base.role }] : [],
            ),
          })
          setReadError(null)
        }
      })
      .catch((cause) => {
        if (active)
          setReadError(errorMessage(cause, '读取权限组失败，请重试。'))
      })
    return () => {
      active = false
    }
  }, [execute, groupId, attempt])
  const normalized = query.trim().toLocaleLowerCase()
  return (
    <CardDialog
      closeDisabled={task.busy}
      title="编辑权限组"
      width="list"
      onClose={task.close}
    >
      <form
        className="knowledge-form"
        aria-busy={!draft}
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          void task.submit(async () => {
            const input = enterpriseGroupUpdateSchema.safeParse(draft)
            if (!input.success)
              throw new Error('请填写权限组名称，并核对授权设置。')
            await onWrite({ action: 'saveGroup', groupId, input: input.data })
          })
        }}
      >
        <label>
          权限组名称
          <input
            className="field-input"
            autoComplete="off"
            aria-required="true"
            disabled={!draft || task.busy}
            placeholder={
              draft
                ? undefined
                : readError
                  ? '未能读取权限组'
                  : '正在读取权限组…'
            }
            value={draft?.name ?? ''}
            maxLength={80}
            onChange={(event) => {
              if (draft) setDraft({ ...draft, name: event.target.value })
            }}
          />
        </label>
        <input
          className="field-input"
          aria-label="筛选权限组成员和知识库"
          placeholder="搜索成员或知识库"
          value={query}
          disabled={!draft}
          onChange={(event) => setQuery(event.target.value)}
        />
        {readError ? (
          <div role="alert" className="knowledge-feedback is-error">
            {readError}
            {data ? null : (
              <Button
                variant="secondary"
                onClick={() => setAttempt((value) => value + 1)}
              >
                重新读取
              </Button>
            )}
          </div>
        ) : null}
        <fieldset
          className="organization-options group-editor-options"
          disabled={!draft || task.busy}
        >
          <legend>组内成员</legend>
          {data && draft ? (
            <>
              {data.members
                .filter((member) =>
                  `${member.name} ${member.email}`
                    .toLocaleLowerCase()
                    .includes(normalized),
                )
                .map((member) => (
                  <label key={member.userId} className="knowledge-checkbox">
                    <input
                      type="checkbox"
                      checked={draft.memberIds.includes(member.userId)}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          memberIds: event.target.checked
                            ? [...draft.memberIds, member.userId]
                            : draft.memberIds.filter(
                                (id) => id !== member.userId,
                              ),
                        })
                      }
                    />
                    <TruncatedText>
                      {`${member.name} · ${member.email}${member.enabled ? '' : ' · 已停用'}`}
                    </TruncatedText>
                  </label>
                ))}
              {!data.members.some((member) =>
                `${member.name} ${member.email}`
                  .toLocaleLowerCase()
                  .includes(normalized),
              ) ? (
                <p className="knowledge-hint">没有匹配的成员</p>
              ) : null}
            </>
          ) : readError ? null : (
            <p className="knowledge-hint" role="status">
              正在读取权限组…
            </p>
          )}
        </fieldset>
        <fieldset
          className="organization-options group-editor-options"
          disabled={!draft || task.busy}
        >
          <legend>公司知识库授权</legend>
          {data && draft ? (
            <>
              {data.bases
                .filter((base) =>
                  base.name.toLocaleLowerCase().includes(normalized),
                )
                .map((base) => (
                  <label className="organization-grant" key={base.id}>
                    <TruncatedText>
                      {`${base.name}${base.archived ? ' · 已归档' : ''}`}
                    </TruncatedText>
                    <Select
                      label={`知识库权限：${base.name}`}
                      disabled={task.busy}
                      value={
                        draft.baseGrants.find(
                          (grant) => grant.baseId === base.id,
                        )?.role ?? ''
                      }
                      options={[
                        { value: '', label: '无权限' },
                        { value: 'reader', label: '可阅读' },
                        { value: 'editor', label: '可编辑' },
                      ]}
                      onValueChange={(value) =>
                        setDraft({
                          ...draft,
                          baseGrants: [
                            ...draft.baseGrants.filter(
                              (grant) => grant.baseId !== base.id,
                            ),
                            ...(value === 'reader' || value === 'editor'
                              ? [
                                  {
                                    baseId: base.id,
                                    role:
                                      value === 'editor'
                                        ? ('editor' as const)
                                        : ('reader' as const),
                                  },
                                ]
                              : []),
                          ],
                        })
                      }
                    />
                  </label>
                ))}
              {!data.bases.some((base) =>
                base.name.toLocaleLowerCase().includes(normalized),
              ) ? (
                <p className="knowledge-hint">没有匹配的公司知识库</p>
              ) : null}
            </>
          ) : null}
        </fieldset>
        <p className="knowledge-hint">
          团队自建空间的共享权限由空间管理者在空间内设置。
        </p>
        {task.error ? (
          <p className="knowledge-feedback is-error" role="alert">
            {task.error}
          </p>
        ) : null}
        <ActionGroup>
          <Button variant="outline" disabled={task.busy} onClick={task.close}>
            取消
          </Button>
          <Button
            type="submit"
            sizeLabel="保存设置"
            disabled={task.busy || !draft?.name.trim()}
          >
            {task.busy ? '保存中…' : '保存设置'}
          </Button>
        </ActionGroup>
      </form>
    </CardDialog>
  )
}
