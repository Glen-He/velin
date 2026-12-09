import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  organizationCommandSchema,
  organizationRequestSchema,
  organizationEndpoint,
  organizationResultSchema,
} from '../src/organization'

test('organization IPC only accepts bounded business commands and fixed HTTP targets', () => {
  const groupId = crypto.randomUUID()
  const command = {
    action: 'saveGroup',
    groupId,
    input: {
      name: '研发',
      memberIds: ['employee'],
      baseGrants: [{ baseId: crypto.randomUUID(), role: 'editor' }],
      expectedRevision: '1',
    },
  }
  const parsed = organizationCommandSchema.parse(command)
  assert.equal(
    organizationEndpoint(parsed).path,
    `/api/enterprise/groups/${groupId}`,
  )
  assert.equal(organizationEndpoint(parsed).method, 'PATCH')
  for (const patch of [
    { url: 'https://foreign.example' },
    { headers: { Cookie: 'injected' } },
    { groupId: '../security' },
    { input: { ...command.input, baseIds: [] } },
    {
      input: {
        ...command.input,
        baseGrants: [{ baseId: crypto.randomUUID(), role: 'manager' }],
      },
    },
  ])
    assert.equal(
      organizationCommandSchema.safeParse({ ...command, ...patch }).success,
      false,
    )
  assert.equal(
    organizationRequestSchema.safeParse({
      accountId: 'employee',
      command,
      cookie: 'injected',
    }).success,
    false,
  )
  assert.equal(
    organizationResultSchema.safeParse({ action: 'accessDenied' }).success,
    true,
  )
  assert.equal(
    organizationResultSchema.safeParse({ action: 'saveGroup', ok: false })
      .success,
    false,
  )
})
