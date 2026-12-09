import type { EnterpriseSnapshot } from '@velin/contracts/knowledge'
import type { OrganizationCommand } from '@velin/contracts/organization'

export type OrganizationMutation = Exclude<
  OrganizationCommand,
  { action: 'readOrganization' | 'readGroup' }
>

// 已确认的写入先反映在列表；修订仍以重新读取为准，不自行推测服务器修订号。
export function applyOrganizationMutation(
  snapshot: EnterpriseSnapshot,
  command: OrganizationMutation,
): EnterpriseSnapshot {
  switch (command.action) {
    case 'saveMember':
      return {
        ...snapshot,
        members: snapshot.members.map((member) =>
          member.email.toLowerCase() === command.input.email.toLowerCase()
            ? {
                ...member,
                role: command.input.role,
                enabled: command.input.enabled,
                groupIds: command.input.groupIds,
              }
            : member,
        ),
      }
    case 'createGroup':
      return {
        ...snapshot,
        groups: snapshot.groups.some((group) => group.id === command.input.id)
          ? snapshot.groups
          : [
              ...snapshot.groups,
              { id: command.input.id, name: command.input.name },
            ],
      }
    case 'saveGroup':
      return {
        ...snapshot,
        groups: snapshot.groups.map((group) =>
          group.id === command.groupId
            ? { ...group, name: command.input.name }
            : group,
        ),
        members: snapshot.members.map((member) => ({
          ...member,
          groupIds: command.input.memberIds.includes(member.userId)
            ? [...new Set([...member.groupIds, command.groupId])]
            : member.groupIds.filter((id) => id !== command.groupId),
        })),
      }
    case 'deleteGroup':
      return {
        ...snapshot,
        groups: snapshot.groups.filter((group) => group.id !== command.groupId),
        members: snapshot.members.map((member) => ({
          ...member,
          groupIds: member.groupIds.filter((id) => id !== command.groupId),
        })),
      }
  }
}
