import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { EnterpriseSnapshot } from '@velin/contracts/knowledge'
import { applyOrganizationMutation } from '../src/renderer/features/knowledge/organization-state'

test('confirmed organization writes update known rows without inventing revisions or mutating previous snapshots', () => {
  const groupId = crypto.randomUUID(),
    otherGroup = crypto.randomUUID()
  const snapshot: EnterpriseSnapshot = {
    revision: '8',
    groups: [
      { id: groupId, name: '研发' },
      { id: otherGroup, name: '项目' },
    ],
    members: [
      {
        userId: 'first',
        name: '员工',
        email: 'first@example.test',
        role: 'member',
        enabled: true,
        groupIds: [groupId, otherGroup],
      },
      {
        userId: 'second',
        name: '同事',
        email: 'second@example.test',
        role: 'member',
        enabled: true,
        groupIds: [],
      },
    ],
  }
  const saved = applyOrganizationMutation(snapshot, {
    action: 'saveMember',
    input: {
      email: 'FIRST@example.test',
      role: 'admin',
      enabled: false,
      groupIds: [otherGroup],
      expectedRevision: '8',
    },
  })
  assert.equal(saved.members[0].enabled, false)
  assert.equal(saved.revision, '8')
  assert.equal(snapshot.members[0].enabled, true)
  const updated = applyOrganizationMutation(snapshot, {
    action: 'saveGroup',
    groupId,
    input: {
      name: '新研发',
      memberIds: ['second'],
      baseGrants: [],
      expectedRevision: '8',
    },
  })
  assert.deepEqual(
    updated.members.map((member) => member.groupIds),
    [[otherGroup], [groupId]],
  )
  assert.equal(updated.groups[0].name, '新研发')
  const removed = applyOrganizationMutation(snapshot, {
    action: 'deleteGroup',
    groupId,
    input: { expectedRevision: '8' },
  })
  assert.deepEqual(removed.groups, [{ id: otherGroup, name: '项目' }])
  assert.deepEqual(removed.members[0].groupIds, [otherGroup])
  assert.equal(removed.members.length, 2)
  const created = applyOrganizationMutation(snapshot, {
    action: 'createGroup',
    input: { id: groupId, name: '研发', expectedRevision: '8' },
  })
  assert.equal(created.groups.length, 2)
})
