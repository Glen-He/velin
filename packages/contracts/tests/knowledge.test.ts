import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  enterpriseGroupInputSchema,
  enterpriseGroupUpdateSchema,
  enterpriseGroupDeleteSchema,
  enterpriseMemberInputSchema,
  knowledgeImportSchema,
  knowledgeRetrievalInputSchema,
  knowledgeBaseInputSchema,
  knowledgePublicationSchema,
} from '../src/knowledge'
import { workspaceCommandSchema } from '../src/knowledge-workspace'

test('enterprise revisions reject malformed and out of range values without throwing', () => {
  for (const expectedRevision of [
    '0',
    '-1',
    'abc',
    '1.5',
    '9223372036854775808',
    '9'.repeat(100),
  ])
    assert.equal(
      enterpriseGroupInputSchema.safeParse({
        id: crypto.randomUUID(),
        name: '财务资料',
        expectedRevision,
      }).success,
      false,
    )
  assert.equal(
    knowledgeImportSchema.safeParse({
      baseId: crypto.randomUUID(),
      documentId: crypto.randomUUID(),
      versionId: crypto.randomUUID(),
      attachmentId: crypto.randomUUID(),
      expectedRevision: '0',
    }).success,
    true,
  )
})
test('enterprise assignments reject unknown roles, duplicate groups and hidden credential fields', () => {
  const groupId = crypto.randomUUID()
  const member = {
    email: 'Employee@Example.test',
    role: 'member',
    enabled: true,
    groupIds: [groupId],
    expectedRevision: '1',
  }
  assert.equal(
    enterpriseMemberInputSchema.parse(member).email,
    'employee@example.test',
  )
  assert.equal(
    enterpriseMemberInputSchema.safeParse({ ...member, role: 'owner' }).success,
    false,
  )
  assert.equal(
    enterpriseMemberInputSchema.safeParse({
      ...member,
      groupIds: [groupId, groupId],
    }).success,
    false,
  )
  assert.equal(
    enterpriseMemberInputSchema.safeParse({ ...member, token: 'not-accepted' })
      .success,
    false,
  )
})
test('desktop source requests only carry fixed resource identities and bounded pages', () => {
  const input = {
    action: 'readSource',
    versionId: crypto.randomUUID(),
    page: 1,
    after: null,
  }
  assert.deepEqual(workspaceCommandSchema.parse(input), input)
  assert.equal(
    workspaceCommandSchema.safeParse({
      ...input,
      url: 'https://foreign.example',
    }).success,
    false,
  )
  for (const page of [0, 1001, Infinity, 1.5])
    assert.equal(
      workspaceCommandSchema.safeParse({ ...input, page }).success,
      false,
    )
  assert.equal(
    workspaceCommandSchema.safeParse({
      ...input,
      versionId: '../../account',
    }).success,
    false,
  )
})

test('group changes reject duplicate assignments, invalid resources and stale revision formats', () => {
  const baseId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const input = {
    name: '财务资料',
    memberIds: ['employee'],
    baseGrants: [{ baseId: baseId, role: 'reader' }],
    expectedRevision: '2',
  }
  assert.equal(enterpriseGroupUpdateSchema.safeParse(input).success, true)
  assert.deepEqual(
    enterpriseGroupUpdateSchema.parse({
      ...input,
      baseGrants: [{ baseId: baseId.toUpperCase(), role: 'reader' }],
    }).baseGrants,
    [{ baseId, role: 'reader' }],
  )
  for (const invalid of [
    { ...input, memberIds: ['employee', 'employee'] },
    {
      ...input,
      baseGrants: [
        { baseId: baseId, role: 'reader' },
        { baseId: baseId, role: 'reader' },
      ],
    },
    {
      ...input,
      baseGrants: [
        { baseId: baseId, role: 'reader' },
        { baseId: baseId.toUpperCase(), role: 'reader' },
      ],
    },
    { ...input, baseGrants: [{ baseId: '../document', role: 'reader' }] },
    { ...input, name: '' },
    { ...input, expectedRevision: '0' },
    { ...input, role: 'admin' },
  ])
    assert.equal(enterpriseGroupUpdateSchema.safeParse(invalid).success, false)
  assert.equal(
    enterpriseGroupDeleteSchema.safeParse({
      expectedRevision: '1',
      force: true,
    }).success,
    false,
  )
})

test('knowledge bases validate bounded settings and reject legacy document grants', () => {
  const input = {
    id: crypto.randomUUID(),
    name: '产品手册',
    description: '',
    archived: false,
    groupIds: [],
    expectedRevision: '0',
  }
  assert.equal(knowledgeBaseInputSchema.safeParse(input).success, true)
  for (const patch of [
    { name: '' },
    { description: 'x'.repeat(1001) },
    { expectedRevision: '-1' },
    { groupIds: [input.id, input.id] },
    { enabled: true },
  ]) {
    assert.equal(
      knowledgeBaseInputSchema.safeParse({ ...input, ...patch }).success,
      false,
    )
  }
  assert.equal(
    knowledgePublicationSchema.safeParse({
      documentId: crypto.randomUUID(),
      versionId: null,
      groupIds: [],
      expectedRevision: '1',
    }).success,
    false,
  )
  assert.equal(
    knowledgeImportSchema.safeParse({
      documentId: crypto.randomUUID(),
      versionId: crypto.randomUUID(),
      attachmentId: crypto.randomUUID(),
      expectedRevision: '0',
    }).success,
    false,
  )
})

test('knowledge retrieval rejects arbitrary account identities', () => {
  const input = { baseId: crypto.randomUUID() }
  assert.equal(
    knowledgeRetrievalInputSchema.safeParse({
      baseId: input.baseId,
      query: '差旅住宿标准',
    }).success,
    true,
  )
  assert.equal(
    knowledgeRetrievalInputSchema.safeParse({
      baseId: input.baseId,
      query: '住宿',
      userId: 'other',
    }).success,
    false,
  )
})
