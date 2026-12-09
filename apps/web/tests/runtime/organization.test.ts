import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hashPassword } from 'better-auth/crypto'
import { attachmentUploadHeaders } from '@velin/contracts/attachments'
import {
  organizationEndpoint,
  type OrganizationCommand,
} from '@velin/contracts/organization'
import {
  enterpriseSnapshotSchema,
  enterpriseGroupDetailsSchema,
} from '@velin/contracts/knowledge'
import {
  workspaceResultSchema,
  type WorkspaceCommand,
} from '@velin/contracts/knowledge-workspace'
import { pageFromMarkdown } from '@velin/contracts/page-markdown'

const databaseUrl = process.env.VELIN_TEST_DATABASE_URL
if (databaseUrl) {
  assert.match(new URL(databaseUrl).pathname, /^\/velin_.*test$/)
  Object.assign(process.env, {
    DATABASE_URL: databaseUrl,
    NODE_ENV: 'test',
    EMAIL_TRANSPORT: 'console',
    APP_URL: 'http://localhost:3000',
    PASSKEY_RP_ID: 'localhost',
    REGISTRATION_MODE: 'open',
    BETTER_AUTH_SECRET: 'organization-fixture-secret-at-least-32-characters',
  })
}
test(
  'desktop organization management uses real administrator, role and concurrent-write boundaries',
  { skip: !databaseUrl, timeout: 60_000 },
  async (suite) => {
    const { databasePool: db } = await import(
        '../../src/lib/database/connection'
      ),
      { auth } = await import('../../src/lib/auth/server'),
      { createApiFixture } = await import('../request-api')
    const api = await createApiFixture(),
      context = await auth.$context
    const users = Array.from({ length: 4 }, () => crypto.randomUUID()),
      cookies: string[] = [],
      baseId = crypto.randomUUID(),
      teamId = crypto.randomUUID(),
      groupId = crypto.randomUUID(),
      documentId = crypto.randomUUID()
    function headers(index = 0) {
      return {
        cookie: cookies[index],
        origin: 'http://localhost:3000',
        'content-type': 'application/json',
        [attachmentUploadHeaders.accountId]: users[index],
      }
    }
    function request(
      command: OrganizationCommand,
      index = 0,
      patch: Record<string, string> = {},
    ) {
      const endpoint = organizationEndpoint(command)
      return api.request(endpoint.path, {
        method: endpoint.method,
        headers: { ...headers(index), ...patch },
        ...('body' in endpoint ? { body: JSON.stringify(endpoint.body) } : {}),
      })
    }
    async function snapshot(index = 0) {
      const response = await request({ action: 'readOrganization' }, index)
      assert.equal(response.status, 200, await response.clone().text())
      return enterpriseSnapshotSchema.parse(await response.json())
    }
    async function group() {
      const response = await request({ action: 'readGroup', groupId })
      assert.equal(response.status, 200, await response.clone().text())
      return enterpriseGroupDetailsSchema.parse(await response.json())
    }
    async function workspace(command: WorkspaceCommand, index = 0) {
      const response = await api.request('/api/knowledge/workspace', {
        method: 'POST',
        headers: headers(index),
        body: JSON.stringify(command),
      })
      assert.equal(response.status, 200, await response.clone().text())
      return workspaceResultSchema.parse(await response.json())
    }
    try {
      for (const [index, id] of users.entries()) {
        await db.query(
          'insert into "user"(id,name,email,"emailVerified") values($1,$2,$3,true)',
          [id, `Organization ${index}`, `${id}@example.test`],
        )
        await context.internalAdapter.createAccount({
          userId: id,
          accountId: id,
          providerId: 'credential',
          password: await hashPassword('Organization-fixture-1234!'),
        })
        const response = await api.request('/api/auth/sign-in/email', {
          method: 'POST',
          headers: {
            origin: 'http://localhost:3000',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            email: `${id}@example.test`,
            password: 'Organization-fixture-1234!',
          }),
        })
        assert.equal(response.status, 200)
        cookies.push(
          response.headers
            .getSetCookie()
            .map((value) => value.split(';', 1)[0])
            .join('; '),
        )
      }
      await db.query(
        "insert into enterprise_member(user_id,role) values($1,'admin'),($2,'member'),($3,'admin')",
        [users[0], users[1], users[3]],
      )
      await db.query('insert into knowledge_base(id,name) values($1,$2)', [
        baseId,
        'Organization ' + baseId,
      ])
      suite.afterEach(async () => {
        await db.query('delete from "rateLimit" where key=any($1)', [
          users.flatMap((id) => [
            `knowledge:read:${id}`,
            `knowledge:write:${id}`,
            `workspace:write:${id}`,
          ]),
        ])
      })
      await suite.test(
        'only actual administrators receive the entry capability or organization directory',
        async () => {
          assert.equal((await api.request('/api/enterprise')).status, 401)
          for (const index of [1, 2])
            assert.equal(
              (await request({ action: 'readOrganization' }, index)).status,
              403,
            )
          for (const [index, expected] of [
            [0, true],
            [1, false],
            [2, false],
          ] as const) {
            const result = await workspace({ action: 'listBases' }, index)
            assert.equal(result.action, 'listBases')
            assert.equal(result.canManageOrganization, expected)
          }
        },
      )
      await suite.test(
        'group creation enforces origin, intended account and repeat identity',
        async () => {
          const input = {
            id: groupId,
            name: '研发组 ' + groupId,
            expectedRevision: (await snapshot()).revision,
          }
          assert.equal(
            (
              await request({ action: 'createGroup', input }, 0, {
                origin: 'https://foreign.example',
              })
            ).status,
            403,
          )
          assert.equal(
            (
              await request({ action: 'createGroup', input }, 0, {
                [attachmentUploadHeaders.accountId]: users[1],
              })
            ).status,
            409,
          )
          assert.equal(
            (await request({ action: 'createGroup', input }, 1)).status,
            403,
          )
          for (let index = 0; index < 2; index++)
            assert.equal(
              (await request({ action: 'createGroup', input })).status,
              200,
            )
          assert.equal(
            (await snapshot()).groups.filter((row) => row.id === groupId)
              .length,
            1,
          )
        },
      )
      await suite.test(
        'group roles are explicit and a company administrator cannot rewrite employee-owned space grants',
        async () => {
          await workspace(
            {
              action: 'createBase',
              id: teamId,
              name: '独立团队 ' + teamId,
              scope: 'organization',
            },
            1,
          )
          const access = await workspace(
            { action: 'readAccess', baseId: teamId },
            1,
          )
          assert.equal(access.action, 'readAccess')
          await workspace(
            {
              action: 'saveAccess',
              baseId: teamId,
              expectedRevision: access.access.base.revision,
              companyReadable: false,
              users: [],
              groups: [{ groupId, role: 'editor' }],
            },
            1,
          )
          const before = await group()
          assert.ok(!before.bases.some((base) => base.id === teamId))
          const input = {
            name: before.name,
            memberIds: [users[1]],
            baseGrants: [{ baseId, role: 'editor' as const }],
            expectedRevision: before.revision,
          }
          assert.equal(
            (
              await request({
                action: 'saveGroup',
                groupId,
                input: {
                  ...input,
                  baseGrants: [{ baseId: teamId, role: 'reader' }],
                },
              })
            ).status,
            409,
          )
          const forged = await api.request(
            `/api/enterprise/groups/${groupId}`,
            {
              method: 'PATCH',
              headers: headers(),
              body: JSON.stringify({ ...input, baseIds: [baseId] }),
            },
          )
          assert.equal(forged.status, 400)
          assert.equal(
            (await request({ action: 'saveGroup', groupId, input })).status,
            200,
          )
          const changed = await group()
          assert.equal(
            changed.bases.find((base) => base.id === baseId)?.role,
            'editor',
          )
          const retained = await db.query(
            'select role from knowledge_base_group_access where base_id=$1 and group_id=$2',
            [teamId, groupId],
          )
          assert.equal(retained.rows[0].role, 'editor')
          const saved = await workspace(
            {
              action: 'saveNote',
              baseId,
              documentId,
              title: '团队编辑',
              content: pageFromMarkdown('可以编辑'),
              expectedRevision: '0',
              mutationId: crypto.randomUUID(),
            },
            1,
          )
          assert.equal(saved.action, 'saveNote')
          const previousRevision = (
            await db.query(
              'select revision::text from knowledge_base where id=$1',
              [baseId],
            )
          ).rows[0].revision
          assert.equal(
            (
              await request({
                action: 'saveGroup',
                groupId,
                input: {
                  ...input,
                  baseGrants: [{ baseId, role: 'reader' }],
                  expectedRevision: changed.revision,
                },
              })
            ).status,
            200,
          )
          assert.notEqual(
            (
              await db.query(
                'select revision::text from knowledge_base where id=$1',
                [baseId],
              )
            ).rows[0].revision,
            previousRevision,
          )
          const denied = await api.request('/api/knowledge/workspace', {
            method: 'POST',
            headers: headers(1),
            body: JSON.stringify({
              action: 'saveNote',
              baseId,
              documentId,
              title: '越权编辑',
              content: pageFromMarkdown('不应写入'),
              expectedRevision: saved.note.document.revision,
              mutationId: crypto.randomUUID(),
            }),
          })
          assert.equal(denied.status, 404)
          assert.equal(
            (
              await request({
                action: 'saveGroup',
                groupId,
                input: { ...input, name: '过期覆盖' },
              })
            ).status,
            409,
          )
        },
      )
      await suite.test(
        'disabled accounts can have company access revoked but cannot be re-enabled as members',
        async () => {
          await db.query('update "user" set disabled_at=now() where id=$1', [
            users[1],
          ])
          const input = {
            email: `${users[1]}@example.test`,
            role: 'member' as const,
            enabled: false,
            groupIds: [],
            expectedRevision: (await snapshot()).revision,
          }
          assert.equal(
            (await request({ action: 'saveMember', input })).status,
            200,
          )
          assert.equal(
            (
              await request({
                action: 'saveMember',
                input: {
                  ...input,
                  enabled: true,
                  expectedRevision: (await snapshot()).revision,
                },
              })
            ).status,
            400,
          )
          await db.query('update "user" set disabled_at=null where id=$1', [
            users[1],
          ])
        },
      )
      await suite.test(
        'self-demotion removes the capability and last usable administrator protection is enforced',
        async () => {
          const input = {
            email: `${users[0]}@example.test`,
            role: 'member' as const,
            enabled: true,
            groupIds: [],
            expectedRevision: (await snapshot()).revision,
          }
          assert.equal(
            (await request({ action: 'saveMember', input })).status,
            200,
          )
          assert.equal(
            (await request({ action: 'readOrganization' })).status,
            403,
          )
          const capabilities = await workspace({ action: 'listBases' })
          assert.equal(capabilities.action, 'listBases')
          assert.equal(capabilities.canManageOrganization, false)
          assert.equal(
            (
              await request(
                {
                  action: 'saveMember',
                  input: {
                    ...input,
                    role: 'admin',
                    expectedRevision: (await snapshot(3)).revision,
                  },
                },
                3,
              )
            ).status,
            200,
          )
          await db.query(
            'update "user" set "emailVerified"=false where id=$1',
            [users[3]],
          )
          assert.equal(
            (
              await request({
                action: 'saveMember',
                input: {
                  ...input,
                  expectedRevision: (await snapshot()).revision,
                },
              })
            ).status,
            409,
          )
          await db.query('update "user" set "emailVerified"=true where id=$1', [
            users[3],
          ])
        },
      )
      await suite.test(
        'group removal cleans grants and membership without deleting accounts or documents',
        async () => {
          const details = await group(),
            command = {
              action: 'deleteGroup' as const,
              groupId,
              input: { expectedRevision: details.revision },
            }
          assert.equal((await request(command)).status, 200)
          assert.equal((await request(command)).status, 200)
          assert.equal(
            (
              await db.query(
                'select 1 from knowledge_base_group_access where group_id=$1',
                [groupId],
              )
            ).rowCount,
            0,
          )
          assert.equal(
            (
              await db.query(
                'select 1 from enterprise_group_member where group_id=$1',
                [groupId],
              )
            ).rowCount,
            0,
          )
          assert.equal(
            (
              await db.query('select 1 from knowledge_document where id=$1', [
                documentId,
              ])
            ).rowCount,
            1,
          )
          assert.equal(
            (await db.query('select 1 from "user" where id=any($1)', [users]))
              .rowCount,
            4,
          )
        },
      )
    } finally {
      await db.query(
        'update knowledge_document set current_version_id=null where base_id=any($1::uuid[])',
        [[baseId, teamId]],
      )
      await db.query(
        'delete from knowledge_document where base_id=any($1::uuid[])',
        [[baseId, teamId]],
      )
      await db.query('delete from knowledge_base where id=any($1::uuid[])', [
        [baseId, teamId],
      ])
      await db.query('delete from enterprise_group where id=$1', [groupId])
      await db.query('delete from "user" where id=any($1)', [users])
      await db.end()
    }
  },
)
