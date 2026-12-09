import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hashPassword } from 'better-auth/crypto'
import { attachmentUploadHeaders } from '@velin/contracts/attachments'
import { pageFromMarkdown } from '@velin/contracts/page-markdown'
import { emptyPage, pageContentKey } from '@velin/contracts/page-content'
import {
  workspaceResultSchema,
  type WorkspaceCommand,
} from '@velin/contracts/knowledge-workspace'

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
    BETTER_AUTH_SECRET:
      'knowledge-workbench-fixture-secret-at-least-32-characters',
    DEEPSEEK_API_KEY: 'fixture',
  })
}

test(
  'structured page publication uses one authoring path, immutable snapshots and current library permissions',
  { skip: !databaseUrl, timeout: 60_000 },
  async (suite) => {
    const { databasePool: db } = await import(
      '../../src/lib/database/connection'
    )
    const { auth } = await import('../../src/lib/auth/server')
    const { createApiFixture } = await import('../request-api')
    const { retrieveKnowledgeContext } = await import(
      '../../src/lib/knowledge/retrieval'
    )
    const { executeKnowledgeWorkspace } = await import(
      '../../src/lib/knowledge/workspace'
    )
    const context = await auth.$context,
      api = await createApiFixture()
    const users = Array.from({ length: 5 }, () => crypto.randomUUID()),
      cookies: string[] = [],
      bases: string[] = []
    const baseId = crypto.randomUUID(),
      documentId = crypto.randomUUID(),
      groupId = crypto.randomUUID()
    const signal = new AbortController().signal
    function headers(index = 0) {
      return {
        cookie: cookies[index],
        origin: 'http://localhost:3000',
        'content-type': 'application/json',
        [attachmentUploadHeaders.accountId]: users[index],
      }
    }
    function request(
      command: unknown,
      index = 0,
      patch: Record<string, string> = {},
    ) {
      return api.request('/api/knowledge/workspace', {
        method: 'POST',
        headers: { ...headers(index), ...patch },
        body: JSON.stringify(command),
      })
    }
    async function execute(command: WorkspaceCommand, index = 0) {
      const response = await request(command, index)
      assert.equal(response.status, 200, await response.clone().text())
      return workspaceResultSchema.parse(await response.json())
    }
    async function read() {
      const result = await execute({ action: 'readNote', documentId })
      assert.equal(result.action, 'readNote')
      assert.equal(result.note.format, 'page')
      return result.note
    }
    async function publication() {
      const result = await execute({
        action: 'readPublication',
        baseId,
        documentId,
      })
      assert.equal(result.action, 'readPublication')
      return result.publication
    }
    async function search(index = 2) {
      return retrieveKnowledgeContext(
        users[index],
        '知识验收住宿标准',
        [],
        signal,
      )
    }
    function publishCommand(
      revision: string,
    ): Extract<WorkspaceCommand, { action: 'publishPage' }> {
      return {
        action: 'publishPage',
        baseId,
        documentId,
        expectedRevision: revision,
        mutationId: crypto.randomUUID(),
      }
    }
    try {
      for (const [index, id] of users.entries()) {
        await db.query(
          'insert into "user"(id,name,email,"emailVerified") values($1,$2,$3,true)',
          [id, `Publication fixture ${index}`, `${id}@example.test`],
        )
        await context.internalAdapter.createAccount({
          userId: id,
          accountId: id,
          providerId: 'credential',
          password: await hashPassword('Publication-fixture-1234!'),
        })
        const login = await api.request('/api/auth/sign-in/email', {
          method: 'POST',
          headers: {
            origin: 'http://localhost:3000',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            email: `${id}@example.test`,
            password: 'Publication-fixture-1234!',
          }),
        })
        assert.equal(login.status, 200)
        cookies.push(
          login.headers
            .getSetCookie()
            .map((value) => value.split(';', 1)[0])
            .join('; '),
        )
      }
      await db.query(
        "insert into enterprise_member(user_id,role) values($1,'member'),($2,'member'),($3,'member'),($4,'admin')",
        users.slice(0, 4),
      )
      await execute({
        action: 'createBase',
        id: baseId,
        name: '发布验收 ' + baseId,
        scope: 'organization',
      })
      bases.push(baseId)
      await db.query('insert into enterprise_group(id,name) values($1,$2)', [
        groupId,
        'Publication ' + groupId,
      ])
      await db.query(
        'insert into enterprise_group_member(group_id,user_id) values($1,$2)',
        [groupId, users[2]],
      )
      const access = await execute({ action: 'readAccess', baseId })
      assert.equal(access.action, 'readAccess')
      await execute({
        action: 'saveAccess',
        baseId,
        expectedRevision: access.access.base.revision,
        companyReadable: false,
        users: [{ userId: users[1], role: 'editor' }],
        groups: [{ groupId, role: 'reader' }],
      })
      suite.afterEach(async () => {
        await db.query('delete from "rateLimit" where key=any($1)', [
          users.flatMap((id) => [
            `workspace:write:${id}`,
            `knowledge:read:${id}`,
            `knowledge:write:${id}`,
          ]),
        ])
      })
      const body = pageFromMarkdown(
        '知识验收住宿标准为 688 元。\n\n|事项|状态|\n|---|---|\n|住宿|审批|',
      )
      body.document.content![1]!.content![0]!.content![0]!.attrs!.colwidth = [
        160,
      ]
      await execute({
        action: 'saveNote',
        baseId,
        documentId,
        title: '知识验收住宿标准',
        content: body,
        expectedRevision: '0',
        mutationId: crypto.randomUUID(),
      })
      await suite.test(
        'obsolete text APIs are removed instead of accepting old payloads',
        async () => {
          for (const path of [
            '/api/knowledge/notes',
            `/api/knowledge/notes/${documentId}`,
          ])
            for (const method of ['GET', 'PUT'])
              assert.equal(
                (
                  await api.request(path, {
                    method,
                    headers: headers(),
                    ...(method === 'PUT'
                      ? { body: JSON.stringify({ content: 'obsolete' }) }
                      : {}),
                  })
                ).status,
                404,
              )
          assert.equal(
            (
              await request({
                action: 'saveNote',
                baseId,
                documentId,
                title: 'invalid',
                content: 'plain text',
                expectedRevision: '1',
                mutationId: crypto.randomUUID(),
              })
            ).status,
            400,
          )
        },
      )
      await suite.test(
        'publication enforces authentication, manager role, origin, intended account and revision limits',
        async () => {
          const command = publishCommand((await read()).document.revision)
          assert.equal(
            (
              await api.request('/api/knowledge/workspace', {
                method: 'POST',
                headers: {
                  origin: 'http://localhost:3000',
                  'content-type': 'application/json',
                },
                body: JSON.stringify(command),
              })
            ).status,
            401,
          )
          for (const index of [1, 2, 3, 4])
            assert.equal((await request(command, index)).status, 404)
          assert.equal(
            (await request(command, 0, { origin: 'https://foreign.example' }))
              .status,
            403,
          )
          assert.equal(
            (
              await request(command, 0, {
                [attachmentUploadHeaders.accountId]: users[1],
              })
            ).status,
            409,
          )
          for (const patch of [
            { expectedRevision: '9223372036854775808' },
            { content: body },
            { force: true },
          ])
            assert.equal((await request({ ...command, ...patch })).status, 400)
          assert.equal((await search()).sources.length, 0)
        },
      )
      const first = publishCommand((await read()).document.revision)
      let versionId = ''
      await suite.test(
        'publishing snapshots all structured attributes and indexes only approved text exactly once',
        async () => {
          const result = await execute(first)
          assert.equal(result.action, 'publishPage')
          versionId = result.publication.currentVersionId!
          assert.ok(versionId)
          assert.equal(result.publication.draftChanged, false)
          assert.deepEqual(await execute(first), result)
          assert.equal(
            (await request({ ...first, expectedRevision: '999' })).status,
            409,
          )
          const stored = await db.query(
            'select body from knowledge_page_snapshot where version_id=$1',
            [versionId],
          )
          assert.equal(
            pageContentKey(stored.rows[0].body),
            pageContentKey(body),
          )
          assert.equal((await publication()).versions.length, 1)
          const hits = await search()
          assert.ok(
            hits.sources.some((source) => source.versionId === versionId),
          )
          const response = await api.request(
            `/api/knowledge/versions/${versionId}/source`,
            { headers: headers(2) },
          )
          assert.equal(response.status, 200)
          assert.ok(
            response.headers.get('content-disposition')?.endsWith('.page.json'),
          )
          assert.equal(
            pageContentKey(await response.json()),
            pageContentKey(body),
          )
        },
      )
      await suite.test(
        'draft edits do not mutate published snapshots or leak unpublished titles to retrieval',
        async () => {
          const note = await read()
          await execute({
            action: 'saveNote',
            baseId,
            documentId,
            title: '尚未发布的秘密标题',
            content: pageFromMarkdown('知识验收住宿标准为 888 元。'),
            expectedRevision: note.document.revision,
            mutationId: crypto.randomUUID(),
          })
          const state = await publication()
          assert.equal(state.draftChanged, true)
          assert.equal(state.currentVersionId, versionId)
          const hits = await search()
          assert.ok(hits.referenceText.includes('688'))
          assert.ok(!hits.referenceText.includes('888'))
          assert.ok(
            hits.sources.every(
              (source) => source.name !== '尚未发布的秘密标题',
            ),
          )
          const source = await execute(
            { action: 'readSource', versionId, page: null, after: null },
            2,
          )
          assert.equal(source.action, 'readSource')
          assert.ok(source.source.chunks[0].content.includes('688'))
        },
      )
      await suite.test(
        'new versions, reactivation and withdrawal never overwrite working content',
        async () => {
          const result = await execute(
            publishCommand((await publication()).document.revision),
          )
          assert.equal(result.action, 'publishPage')
          const next = result.publication.currentVersionId!
          assert.notEqual(next, versionId)
          assert.equal(
            (
              await request(
                { action: 'readSource', versionId, page: null, after: null },
                2,
              )
            ).status,
            404,
          )
          const rollback = {
            action: 'setPublication' as const,
            baseId,
            documentId,
            versionId,
            expectedRevision: result.publication.document.revision,
            mutationId: crypto.randomUUID(),
          }
          const restored = await execute(rollback)
          assert.equal(restored.action, 'setPublication')
          assert.equal(restored.publication.draftChanged, true)
          assert.ok((await search()).referenceText.includes('688'))
          assert.equal((await read()).document.title, '尚未发布的秘密标题')
          const withdraw = {
            ...rollback,
            versionId: null,
            expectedRevision: restored.publication.document.revision,
            mutationId: crypto.randomUUID(),
          }
          const withdrawn = await execute(withdraw)
          assert.equal(withdrawn.action, 'setPublication')
          assert.equal(withdrawn.publication.currentVersionId, null)
          assert.deepEqual(await execute(withdraw), withdrawn)
          assert.equal((await search()).sources.length, 0)
          assert.equal(
            (await request({ ...withdraw, versionId: next })).status,
            409,
          )
          assert.equal(
            (
              await request(
                { action: 'readSource', versionId, page: null, after: null },
                2,
              )
            ).status,
            404,
          )
        },
      )
      await suite.test(
        'cross-library versions, concurrent publishers and cancellation are contained',
        async () => {
          const revision = (await publication()).document.revision
          assert.equal(
            (
              await request({
                action: 'setPublication',
                baseId,
                documentId,
                versionId: crypto.randomUUID(),
                expectedRevision: revision,
                mutationId: crypto.randomUUID(),
              })
            ).status,
            404,
          )
          const results = await Promise.all([
            request(publishCommand(revision)),
            request(publishCommand(revision)),
          ])
          assert.deepEqual(
            results.map((response) => response.status).sort(),
            [200, 409],
          )
          const before = (await publication()).versions.length,
            controller = new AbortController()
          controller.abort()
          await assert.rejects(
            executeKnowledgeWorkspace(
              users[0],
              publishCommand((await publication()).document.revision),
              controller.signal,
            ),
            { name: 'AbortError' },
          )
          assert.equal((await publication()).versions.length, before)
        },
      )
      await suite.test(
        'publication version limits reject the next snapshot while preserving the working draft and approved version',
        async () => {
          const id = crypto.randomUUID()
          let revision = '0',
            currentVersionId: string | null = null
          for (let index = 1; index <= 20; index++) {
            const saved = await execute({
              action: 'saveNote',
              baseId,
              documentId: id,
              title: '版本预算',
              content: pageFromMarkdown('保留版本 ' + index),
              expectedRevision: revision,
              mutationId: crypto.randomUUID(),
            })
            assert.equal(saved.action, 'saveNote')
            const approved = await execute({
              ...publishCommand(saved.note.document.revision),
              documentId: id,
            })
            assert.equal(approved.action, 'publishPage')
            revision = approved.publication.document.revision
            currentVersionId = approved.publication.currentVersionId
          }
          const edited = await execute({
            action: 'saveNote',
            baseId,
            documentId: id,
            title: '保留最后工作稿',
            content: pageFromMarkdown('超出保留预算的编辑'),
            expectedRevision: revision,
            mutationId: crypto.randomUUID(),
          })
          assert.equal(edited.action, 'saveNote')
          assert.equal(
            (
              await request({
                ...publishCommand(edited.note.document.revision),
                documentId: id,
              })
            ).status,
            409,
          )
          const latest = await execute({
            action: 'readPublication',
            baseId,
            documentId: id,
          })
          assert.equal(latest.action, 'readPublication')
          assert.equal(latest.publication.versions.length, 20)
          assert.equal(latest.publication.currentVersionId, currentVersionId)
          assert.equal(latest.publication.draftChanged, true)
          assert.equal(latest.publication.document.title, '保留最后工作稿')
        },
      )
      await suite.test(
        'empty pages, personal libraries and unavailable resources cannot publish',
        async () => {
          const id = crypto.randomUUID()
          const saved = await execute({
            action: 'saveNote',
            baseId,
            documentId: id,
            title: '空页',
            content: emptyPage(),
            expectedRevision: '0',
            mutationId: crypto.randomUUID(),
          })
          assert.equal(saved.action, 'saveNote')
          assert.equal(
            (
              await request({
                ...publishCommand(saved.note.document.revision),
                documentId: id,
              })
            ).status,
            400,
          )
          const personal = await execute({ action: 'ensureHome' })
          assert.equal(personal.action, 'ensureHome')
          bases.push(personal.base.id)
          const privateNote = await execute({
            action: 'saveNote',
            baseId: personal.base.id,
            documentId: crypto.randomUUID(),
            title: '个人资料',
            content: body,
            expectedRevision: '0',
            mutationId: crypto.randomUUID(),
          })
          assert.equal(privateNote.action, 'saveNote')
          assert.equal(
            (
              await request({
                ...publishCommand(privateNote.note.document.revision),
                baseId: personal.base.id,
                documentId: privateNote.note.document.id,
              })
            ).status,
            400,
          )
          const current = await publication()
          await execute({
            action: 'trashPage',
            baseId,
            documentId,
            expectedRevision: current.document.revision,
            mutationId: crypto.randomUUID(),
          })
          assert.equal((await request(first)).status, 404)
          assert.equal((await search()).sources.length, 0)
          const trash = await execute({ action: 'listTrash' })
          assert.equal(trash.action, 'listTrash')
          const entry = trash.entries.find((row) => row.id === documentId)!
          await execute({
            action: 'restorePage',
            baseId,
            documentId,
            expectedRevision: entry.revision,
            mutationId: crypto.randomUUID(),
          })
        },
      )
      await suite.test(
        'group revocation and archived libraries apply to AI, source readers and publishing',
        async () => {
          const state = await publication()
          assert.ok((await search()).sources.length > 0)
          const access = await execute({ action: 'readAccess', baseId })
          assert.equal(access.action, 'readAccess')
          await execute({
            action: 'saveAccess',
            baseId,
            companyReadable: false,
            users: [],
            groups: [],
            expectedRevision: access.access.base.revision,
          })
          assert.equal((await search()).sources.length, 0)
          assert.equal(
            (
              await request(
                {
                  action: 'readSource',
                  versionId: state.currentVersionId,
                  page: null,
                  after: null,
                },
                2,
              )
            ).status,
            404,
          )
          const current = await execute({ action: 'readAccess', baseId })
          assert.equal(current.action, 'readAccess')
          await execute({
            action: 'updateBase',
            baseId,
            name: current.access.base.name,
            archived: true,
            expectedRevision: current.access.base.revision,
          })
          const latest = await publication()
          assert.equal(latest.archived, true)
          assert.equal(
            (await request(publishCommand(latest.document.revision))).status,
            409,
          )
          const withdraw = await execute({
            action: 'setPublication',
            baseId,
            documentId,
            versionId: null,
            expectedRevision: latest.document.revision,
            mutationId: crypto.randomUUID(),
          })
          assert.equal(withdraw.action, 'setPublication')
          assert.equal(withdraw.publication.currentVersionId, null)
        },
      )
    } finally {
      await db.query(
        'update knowledge_document set current_version_id=null where base_id=any($1::uuid[])',
        [bases],
      )
      await db.query(
        'delete from knowledge_document where base_id=any($1::uuid[])',
        [bases],
      )
      await db.query('delete from knowledge_base where id=any($1::uuid[])', [
        bases,
      ])
      await db.query('delete from enterprise_group where id=$1', [groupId])
      await db.query('delete from "user" where id=any($1)', [users])
      await db.end()
    }
  },
)
