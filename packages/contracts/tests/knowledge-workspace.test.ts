import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  workspaceCommandSchema,
  workspaceRequestSchema,
} from '../src/knowledge-workspace'

test('workspace commands reject owner impersonation, unbounded bodies and arbitrary privileged actions', () => {
  const base = {
    action: 'createBase',
    id: crypto.randomUUID(),
    name: '个人资料',
    scope: 'personal',
  }
  assert.equal(workspaceCommandSchema.safeParse(base).success, true)
  for (const value of [
    { ...base, ownerUserId: 'another-user' },
    { action: 'invoke', channel: 'filesystem' },
    { ...base, scope: 'public' },
  ])
    assert.equal(workspaceCommandSchema.safeParse(value).success, false)
  assert.equal(
    workspaceRequestSchema.safeParse({
      accountId: 'user',
      command: base,
      cookie: 'injected',
    }).success,
    false,
  )
  assert.equal(
    workspaceCommandSchema.safeParse({
      action: 'saveNote',
      documentId: crypto.randomUUID(),
      baseId: crypto.randomUUID(),
      title: '文档.md',
      content: 'a'.repeat(100001),
      expectedRevision: '0',
      mutationId: crypto.randomUUID(),
    }).success,
    false,
  )
})

test('page publication commands bind identity and revision without accepting client snapshots', () => {
  const command = {
    action: 'publishPage',
    baseId: crypto.randomUUID(),
    documentId: crypto.randomUUID(),
    expectedRevision: '1',
    mutationId: crypto.randomUUID(),
  }
  assert.equal(workspaceCommandSchema.safeParse(command).success, true)
  for (const patch of [
    { expectedRevision: '9223372036854775808' },
    { mutationId: undefined },
    { force: true },
    { content: { type: 'doc' } },
    { versionId: crypto.randomUUID() },
  ])
    assert.equal(
      workspaceCommandSchema.safeParse({ ...command, ...patch }).success,
      false,
    )
  assert.equal(
    workspaceCommandSchema.safeParse({
      ...command,
      action: 'setPublication',
      versionId: null,
    }).success,
    true,
  )
})
