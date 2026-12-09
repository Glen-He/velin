import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { hashPassword } from 'better-auth/crypto'
import { attachmentUploadHeaders } from '@velin/contracts/attachments'
import { chatAttachmentUploadResponseSchema } from '@velin/contracts/chat-validation'
import {
  enterpriseSnapshotSchema,
  enterpriseGroupDetailsSchema,
  knowledgeDocumentPageSchema,
  knowledgeBaseListSchema,
} from '@velin/contracts/knowledge'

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
    BETTER_AUTH_SECRET: 'knowledge-fixture-secret-at-least-32-characters',
    DEEPSEEK_API_KEY: 'fixture',
  })
}
async function waitUntil(read: () => Promise<boolean>) {
  for (let i = 0; i < 250; i++) {
    if (await read()) return
    await delay(25)
  }
  assert.fail('Knowledge state did not settle.')
}

test(
  'company knowledge enforces publication, membership, lineage and durable original sources',
  { skip: !databaseUrl, timeout: 90_000 },
  async (suite) => {
    const { databasePool: db } = await import(
      '../../src/lib/database/connection'
    )
    const { auth } = await import('../../src/lib/auth/server')
    const { createApiFixture } = await import('../request-api')
    const { retrieveKnowledgeContext } = await import(
      '../../src/lib/knowledge/retrieval'
    )
    const { readKnowledgeSource } = await import(
      '../../src/lib/knowledge/sources'
    )
    const { deepseek } = await import('../../src/lib/chat/model')
    const { stopOcrQueue } = await import('../../src/lib/ocr/queue')
    const { loadConversation, listConversations } = await import(
      '../../src/lib/chat/history'
    )
    const { searchRecallCandidates } = await import('../../src/lib/chat/recall')
    const { processPdfAttachment } = await import('../../src/lib/ocr/process')
    const { enterpriseRevision } = await import(
      '../../src/lib/enterprise/access'
    )
    const context = await auth.$context
    const api = await createApiFixture()
    const ids = Array.from({ length: 5 }, () => crypto.randomUUID())
    const cookies: string[] = []
    const groups = [crypto.randomUUID(), crypto.randomUUID()]
    const bases = [crypto.randomUUID()]
    const baseId = bases[0]
    const documents: string[] = []
    const versions: string[] = []
    const captured: string[] = []
    const original = deepseek!.responses.create
    const secret = '公司差旅住宿标准为499元。内部证据 TRAVEL499。'
    let stall = false,
      started = false,
      stopped = false
    Object.assign(deepseek!.responses, {
      create: async (
        input: { stream?: boolean; instructions?: string; input?: unknown },
        options: { signal: AbortSignal },
      ) => {
        captured.push(JSON.stringify(input))
        if (!input.stream) {
          const instructions = input.instructions ?? ''
          const text = instructions.includes('改写历史')
            ? JSON.stringify({
                queries: ['差旅住宿标准'],
                after: null,
                before: null,
              })
            : instructions.includes('从历史原文')
              ? JSON.stringify({ evidence: [] })
              : instructions.includes('压缩对话历史')
                ? JSON.stringify({ summary: '测试摘要' })
                : '公司资料测试'
          return {
            id: crypto.randomUUID(),
            status: 'completed',
            output_text: text,
            output: [],
          }
        }
        return (async function* () {
          yield {
            type: 'response.created',
            sequence_number: 0,
            response: { id: 'knowledge-response' },
          }
          yield {
            type: 'response.output_text.delta',
            sequence_number: 1,
            delta: secret + '[公司1]',
          }
          if (stall) {
            started = true
            try {
              await delay(60_000, undefined, { signal: options.signal })
            } finally {
              stopped = true
            }
          }
          yield {
            type: 'response.completed',
            sequence_number: 2,
            response: {
              id: 'knowledge-response',
              status: 'completed',
              model: 'deepseek-flash',
              usage: { input_tokens: 10, output_tokens: 10 },
            },
          }
        })()
      },
    })
    function headers(index = 0) {
      return {
        cookie: cookies[index],
        origin: 'http://localhost:3000',
        'content-type': 'application/json',
        [attachmentUploadHeaders.accountId]: ids[index],
      }
    }
    async function snapshot() {
      const response = await api.request('/api/enterprise', {
        headers: headers(),
      })
      assert.equal(response.status, 200)
      return enterpriseSnapshotSchema.parse(await response.json())
    }
    async function member(
      index: number,
      groupIds: string[],
      role: 'admin' | 'member' = 'member',
      enabled = true,
      actor = 0,
    ) {
      const revision = await enterpriseRevision()
      return api.request('/api/enterprise', {
        method: 'PUT',
        headers: headers(actor),
        body: JSON.stringify({
          email: `${ids[index]}@example.test`,
          role,
          enabled,
          groupIds,
          expectedRevision: revision,
        }),
      })
    }
    async function list() {
      const response = await api.request('/api/knowledge/documents', {
        headers: headers(),
      })
      assert.equal(response.status, 200)
      return knowledgeDocumentPageSchema.parse(await response.json())
    }
    async function upload(name: string, bytes: Uint8Array) {
      const response = await api.request('/api/knowledge/uploads', {
        method: 'POST',
        headers: {
          ...headers(),
          'content-type': 'application/octet-stream',
          'content-length': String(bytes.byteLength),
          [attachmentUploadHeaders.fileName]: encodeURIComponent(name),
        },
        body: bytes,
      })
      assert.equal(response.status, 200, await response.clone().text())
      return chatAttachmentUploadResponseSchema.parse(await response.json())
        .attachment
    }
    async function importFile(
      attachmentId: string,
      documentId = crypto.randomUUID(),
    ) {
      const doc = (await list()).documents.find(
        (item) => item.id === documentId,
      )
      const versionId = crypto.randomUUID()
      const payload = {
        baseId,
        documentId,
        versionId,
        attachmentId,
        expectedRevision: doc?.revision ?? '0',
      }
      const response = await api.request('/api/knowledge/documents', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify(payload),
      })
      assert.equal(response.status, 200, await response.clone().text())
      if (!documents.includes(documentId)) documents.push(documentId)
      versions.push(versionId)
      return { documentId, versionId, payload }
    }
    async function publish(documentId: string, versionId: string | null) {
      const doc = (await list()).documents.find(
        (item) => item.id === documentId,
      )!
      return api.request('/api/knowledge/documents', {
        method: 'PATCH',
        headers: headers(),
        body: JSON.stringify({
          documentId,
          versionId,
          expectedRevision: doc.revision,
        }),
      })
    }
    const signal = new AbortController().signal
    async function retrieve(index: number, question = '差旅住宿标准') {
      return retrieveKnowledgeContext(ids[index], question, [question], signal)
    }
    async function chat(
      index: number,
      conversationId = crypto.randomUUID(),
      userMessageId = crypto.randomUUID(),
      content = '公司差旅住宿标准是多少？',
    ) {
      const response = await api.request('/api/chat/stream', {
        method: 'POST',
        headers: { cookie: cookies[index], 'content-type': 'application/json' },
        body: JSON.stringify({
          conversationId,
          userMessageId,
          requestId: crypto.randomUUID(),
          model: 'deepseek-flash',
          content,
        }),
      })
      if (response.status !== 200) assert.fail(await response.text())
      return { response, conversationId, userMessageId }
    }
    try {
      for (const id of ids) {
        await db.query(
          'insert into "user"(id,name,email,"emailVerified") values($1,\'Knowledge fixture\',$2,true)',
          [id, `${id}@example.test`],
        )
        await context.internalAdapter.createAccount({
          userId: id,
          accountId: id,
          providerId: 'credential',
          password: await hashPassword('Knowledge-fixture-1234!'),
        })
        const login = await api.request('/api/auth/sign-in/email', {
          method: 'POST',
          headers: {
            origin: 'http://localhost:3000',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            email: `${id}@example.test`,
            password: 'Knowledge-fixture-1234!',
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
      suite.afterEach(async () => {
        await db.query(
          "update chat_request_usage set created_at=now()-interval '2 minutes' where user_id=any($1) and status<>'running'",
          [ids],
        )
        await db.query('delete from "rateLimit" where key=any($1)', [
          ids.flatMap((id) => [
            `knowledge:read:${id}`,
            `knowledge:write:${id}`,
          ]),
        ])
      })
      await suite.test(
        'administrator bootstrap requires a verified account and creates no implicit employee memberships',
        async () => {
          const child = spawn(
            process.execPath,
            [
              '--conditions=react-server',
              '--import',
              'tsx',
              'scripts/enterprise-admin.ts',
              ids[0],
            ],
            { env: { ...process.env }, stdio: 'pipe' },
          )
          let error = ''
          child.stderr.on('data', (data: Buffer) => {
            error += data.toString()
          })
          const [code] = await once(child, 'exit')
          assert.equal(code, 0, error)
          assert.equal((await snapshot()).members.length, 1)
          assert.equal(
            (
              await api.request('/api/enterprise', {
                headers: { cookie: cookies[3] },
              })
            ).status,
            403,
          )
          assert.equal((await api.request('/api/enterprise')).status, 401)
        },
      )
      for (let i = 0; i < groups.length; i++) {
        const payload = {
          id: groups[i],
          name: `Knowledge fixture ${ids[0]} ${i}`,
          expectedRevision: (await snapshot()).revision,
        }
        const response = await api.request('/api/enterprise', {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify(payload),
        })
        assert.equal(response.status, 200)
        const committedRevision = (await snapshot()).revision
        const replay = await api.request('/api/enterprise', {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify(payload),
        })
        assert.equal(replay.status, 200)
        assert.equal((await snapshot()).revision, committedRevision)
        assert.equal(
          (
            await db.query(
              "select 1 from enterprise_audit where action='group.created' and target_id=$1",
              [groups[i]],
            )
          ).rowCount,
          1,
        )
      }
      assert.equal(
        (
          await api.request('/api/knowledge/bases', {
            method: 'PUT',
            headers: headers(),
            body: JSON.stringify({
              id: baseId,
              name: `知识库 ${ids[0]}`,
              description: '差旅制度',
              archived: false,
              groupIds: [groups[0]],
              expectedRevision: '0',
            }),
          })
        ).status,
        200,
      )
      assert.equal((await member(1, [groups[0]])).status, 200)
      assert.equal((await member(2, [groups[1]])).status, 200)
      let first: Awaited<ReturnType<typeof importFile>>
      await suite.test(
        'origin, account intent and upload size are checked before consuming the raw file stream',
        async () => {
          const { POST } = await import(
            '../../src/app/api/knowledge/uploads/route'
          )
          let reads = 0
          const body = () =>
            new ReadableStream<Uint8Array>(
              {
                pull(c) {
                  reads++
                  c.enqueue(new Uint8Array([65]))
                  c.close()
                },
              },
              { highWaterMark: 0 },
            )
          for (const [override, status] of [
            [{ origin: 'https://foreign.example' }, 403],
            [{ [attachmentUploadHeaders.accountId]: ids[1] }, 409],
            [{ 'content-length': String(50 * 1024 ** 2 + 1) }, 413],
          ] as const) {
            const response = await POST(
              new Request('http://localhost:3000/api/knowledge/uploads', {
                method: 'POST',
                headers: {
                  ...headers(),
                  'content-type': 'application/octet-stream',
                  'content-length': '1',
                  [attachmentUploadHeaders.fileName]: 'fixture.txt',
                  ...override,
                },
                body: body(),
                duplex: 'half',
              } as RequestInit),
              undefined,
            )
            assert.equal(response.status, status)
          }
          assert.equal(reads, 0)
        },
      )
      await suite.test(
        'draft import retains the original, is idempotent and remains invisible until publication',
        async () => {
          const bytes = new TextEncoder().encode(secret)
          const staged = await upload('公司差旅制度.txt', bytes)
          const pending = await api.request('/api/chat/attachments', {
            headers: { cookie: cookies[0] },
          })
          assert.ok(!JSON.stringify(await pending.json()).includes(staged.id))
          first = await importFile(staged.id)
          const repeat = await api.request('/api/knowledge/documents', {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify(first.payload),
          })
          assert.equal(repeat.status, 200)
          assert.equal(
            (
              await db.query(
                'select 1 from knowledge_version where staging_id=$1',
                [staged.id],
              )
            ).rowCount,
            1,
          )
          assert.equal(
            (
              await db.query('select 1 from chat_attachment where id=$1', [
                staged.id,
              ])
            ).rowCount,
            0,
          )
          assert.deepEqual((await retrieve(1)).sources, [])
          const source = await api.request(
            `/api/knowledge/versions/${first.versionId}/source`,
            { headers: { cookie: cookies[0] } },
          )
          assert.equal(source.status, 200)
          assert.deepEqual(new Uint8Array(await source.arrayBuffer()), bytes)
          assert.match(
            source.headers.get('content-disposition')!,
            /^attachment;/,
          )
          assert.equal(
            (await publish(first.documentId, first.versionId)).status,
            200,
          )
        },
      )
      await suite.test(
        'authorized retrieval and original download reject other groups, outsiders and stale sessions',
        async () => {
          assert.ok(
            (await retrieve(1)).sources.some(
              (source) => source.versionId === first.versionId,
            ),
          )
          for (const index of [2, 3]) {
            assert.deepEqual((await retrieve(index)).sources, [])
            assert.equal(
              (
                await api.request(
                  `/api/knowledge/versions/${first.versionId}/source`,
                  { headers: { cookie: cookies[index] } },
                )
              ).status,
              404,
            )
            await assert.rejects(
              readKnowledgeSource(ids[index], first.versionId, null),
              /无权访问/,
            )
          }
          const source = await api.request(
            `/api/knowledge/versions/${first.versionId}/source`,
            { headers: { cookie: cookies[1] } },
          )
          assert.equal(source.status, 200)
          assert.equal(await source.text(), secret)
          const text = await readKnowledgeSource(ids[1], first.versionId, null)
          assert.match(text.chunks[0].content, /499/)
          assert.equal(
            (
              await api.request(
                `/api/knowledge/versions/${first.versionId}/source`,
              )
            ).status,
            401,
          )
        },
      )
      await suite.test(
        'knowledge bases enforce scoped administration, idempotency, revision conflicts and archival',
        async () => {
          const path = '/api/knowledge/bases'
          const readBase = async () =>
            knowledgeBaseListSchema
              .parse(
                await (await api.request(path, { headers: headers() })).json(),
              )
              .bases.find((base) => base.id === baseId)!
          const initial = await readBase()
          const settings = {
            id: baseId,
            name: initial.name,
            description: initial.description,
            groupIds: initial.groupIds,
            archived: false,
            expectedRevision: initial.revision,
          }
          assert.equal((await api.request(path)).status, 401)
          assert.equal(
            (await api.request(path, { headers: headers(1) })).status,
            403,
          )
          for (const [patch, status] of [
            [{ origin: 'https://foreign.example' }, 403],
            [{ [attachmentUploadHeaders.accountId]: ids[1] }, 409],
          ] as const) {
            assert.equal(
              (
                await api.request(path, {
                  method: 'PUT',
                  headers: { ...headers(), ...patch },
                  body: JSON.stringify(settings),
                })
              ).status,
              status,
            )
          }
          const revision = await enterpriseRevision()
          assert.equal(
            (
              await api.request(path, {
                method: 'PUT',
                headers: headers(),
                body: JSON.stringify(settings),
              })
            ).status,
            200,
          )
          assert.equal(await enterpriseRevision(), revision)
          assert.equal(initial.documentCount, 1)
          assert.equal(initial.publishedCount, 1)
          const secondId = crypto.randomUUID()
          bases.push(secondId)
          const create = {
            ...settings,
            id: secondId,
            name: `第二知识库 ${ids[0]}`,
            groupIds: [groups[1]],
            expectedRevision: '0',
          }
          for (let i = 0; i < 2; i++)
            assert.equal(
              (
                await api.request(path, {
                  method: 'PUT',
                  headers: headers(),
                  body: JSON.stringify(create),
                })
              ).status,
              200,
            )
          assert.equal(
            (
              await db.query(
                "select 1 from enterprise_audit where action='knowledge.base_created' and target_id=$1",
                [secondId],
              )
            ).rowCount,
            1,
          )
          assert.equal(
            (
              await api.request(path, {
                method: 'PUT',
                headers: headers(),
                body: JSON.stringify({ ...create, id: crypto.randomUUID() }),
              })
            ).status,
            409,
          )
          assert.equal(
            (
              await api.request(path, {
                method: 'PUT',
                headers: headers(),
                body: JSON.stringify({ ...create, name: '' }),
              })
            ).status,
            400,
          )
          const filtered = await api.request(
            `/api/knowledge/documents?baseId=${secondId}`,
            { headers: headers() },
          )
          assert.equal(filtered.status, 200)
          assert.deepEqual(
            knowledgeDocumentPageSchema.parse(await filtered.json()).documents,
            [],
          )
          const staged = await upload(
            '跨库版本.txt',
            new TextEncoder().encode(secret),
          )
          const invalidImport = {
            baseId: secondId,
            documentId: first.documentId,
            versionId: crypto.randomUUID(),
            attachmentId: staged.id,
            expectedRevision: (await list()).documents[0].revision,
          }
          assert.equal(
            (
              await api.request('/api/knowledge/documents', {
                method: 'POST',
                headers: headers(),
                body: JSON.stringify(invalidImport),
              })
            ).status,
            409,
          )
          const changes = await Promise.all(
            ['first change', 'second change'].map((description) =>
              api.request(path, {
                method: 'PUT',
                headers: headers(),
                body: JSON.stringify({ ...settings, description }),
              }),
            ),
          )
          assert.equal(
            changes.filter((response) => response.status === 200).length,
            1,
          )
          assert.equal(
            changes.filter((response) => response.status === 409).length,
            1,
          )
          const current = await readBase()
          const archive = {
            ...settings,
            description: current.description,
            archived: true,
            expectedRevision: current.revision,
          }
          assert.equal(
            (
              await api.request(path, {
                method: 'PUT',
                headers: headers(),
                body: JSON.stringify({
                  ...archive,
                  archived: false,
                  groupIds: [groups[1]],
                }),
              })
            ).status,
            200,
          )
          assert.deepEqual((await retrieve(1)).sources, [])
          assert.ok(
            (await retrieve(2)).sources.some(
              (source) => source.versionId === first.versionId,
            ),
          )
          const reassigned = await readBase()
          archive.expectedRevision = reassigned.revision
          const beforeArchive = await enterpriseRevision()
          assert.equal(
            (
              await api.request(path, {
                method: 'PUT',
                headers: headers(),
                body: JSON.stringify(archive),
              })
            ).status,
            200,
          )
          assert.notEqual(await enterpriseRevision(), beforeArchive)
          for (const index of [0, 1, 2])
            assert.deepEqual((await retrieve(index)).sources, [])
          assert.equal(
            (
              await api.request(
                `/api/knowledge/versions/${first.versionId}/source`,
                { headers: headers(1) },
              )
            ).status,
            404,
          )
          assert.equal(
            (
              await api.request(
                `/api/knowledge/versions/${first.versionId}/source`,
                { headers: headers() },
              )
            ).status,
            200,
          )
          assert.equal(
            (
              await api.request('/api/knowledge/documents', {
                method: 'POST',
                headers: headers(),
                body: JSON.stringify({
                  ...invalidImport,
                  baseId,
                  documentId: crypto.randomUUID(),
                  expectedRevision: '0',
                }),
              })
            ).status,
            409,
          )
          const restored = await readBase()
          assert.equal(
            (
              await api.request(path, {
                method: 'PUT',
                headers: headers(),
                body: JSON.stringify({
                  ...settings,
                  expectedRevision: restored.revision,
                }),
              })
            ).status,
            200,
          )
          assert.ok(
            (await retrieve(1)).sources.some(
              (source) => source.versionId === first.versionId,
            ),
          )
          await api.request(`/api/knowledge/uploads/${staged.id}`, {
            method: 'DELETE',
            headers: headers(),
          })
        },
      )
      await suite.test(
        'Chinese evidence cases reject ungrounded and unauthorized evidence',
        async () => {
          for (const question of [
            '差旅住宿标准',
            '住宿上限是多少',
            '差旅制度',
            '499元住宿',
            '公司差旅',
            '差旅住宿费用',
            '出差住宿标准',
            '差旅上限',
            '住宿制度',
            '差旅报销住宿',
            '差旅标准499',
            '公司住宿规定',
            '差旅安排的住宿',
            '住宿差旅费用',
            '差旅住宿预算',
          ]) {
            const result = await retrieve(1, question)
            assert.ok(
              result.sources.some(
                (source) => source.versionId === first.versionId,
              ),
              question,
            )
            assert.deepEqual(
              (await retrieve(2, question)).sources,
              [],
              question,
            )
          }
          for (const question of [
            '火星矿石密度',
            '量子引力弦理论',
            '第999页差旅',
            '第0页住宿',
            `第${'9'.repeat(400)}页差旅`,
          ])
            assert.deepEqual(
              (await retrieve(1, question)).sources,
              [],
              question,
            )
        },
      )
      await suite.test(
        'group editing atomically changes members and base grants, fences stale settings and rejects unauthorized input',
        async () => {
          const groupId = crypto.randomUUID()
          groups.push(groupId)
          const name = `Group editing ${ids[0]}`
          assert.equal(
            (
              await api.request('/api/enterprise', {
                method: 'POST',
                headers: headers(),
                body: JSON.stringify({
                  id: groupId,
                  name,
                  expectedRevision: await enterpriseRevision(),
                }),
              })
            ).status,
            200,
          )
          const path = `/api/enterprise/groups/${groupId}`
          for (const init of [{}, { headers: headers(1) }])
            assert.equal(
              (await api.request(path, init)).status,
              init.headers ? 403 : 401,
            )
          const details = enterpriseGroupDetailsSchema.parse(
            await (await api.request(path, { headers: headers() })).json(),
          )
          assert.ok(details.bases.some((base) => base.id === baseId))
          const input = {
            name,
            memberIds: [ids[2]],
            baseGrants: [{ baseId: baseId.toUpperCase(), role: 'reader' }],
            expectedRevision: details.revision,
          }
          for (const index of [1, 3])
            assert.equal(
              (
                await api.request(path, {
                  method: 'PATCH',
                  headers: headers(index),
                  body: JSON.stringify(input),
                })
              ).status,
              403,
            )
          assert.equal(
            (
              await api.request(path, {
                method: 'PATCH',
                headers: { ...headers(), origin: 'https://foreign.example' },
                body: JSON.stringify(input),
              })
            ).status,
            403,
          )
          assert.equal(
            (
              await api.request(path, {
                method: 'PATCH',
                headers: {
                  ...headers(),
                  [attachmentUploadHeaders.accountId]: ids[1],
                },
                body: JSON.stringify(input),
              })
            ).status,
            409,
          )
          const beforeBase = knowledgeBaseListSchema
            .parse(
              await (
                await api.request('/api/knowledge/bases', {
                  headers: headers(),
                })
              ).json(),
            )
            .bases.find((base) => base.id === baseId)!
          assert.equal(
            (
              await api.request(path, {
                method: 'PATCH',
                headers: headers(),
                body: JSON.stringify(input),
              })
            ).status,
            200,
          )
          assert.ok(
            (await retrieve(2)).sources.some(
              (source) => source.versionId === first.versionId,
            ),
          )
          assert.equal(
            (
              await api.request(
                `/api/knowledge/versions/${first.versionId}/source`,
                { headers: { cookie: cookies[2] } },
              )
            ).status,
            200,
          )
          const revision = await enterpriseRevision()
          assert.equal(
            (
              await api.request(path, {
                method: 'PATCH',
                headers: headers(),
                body: JSON.stringify(input),
              })
            ).status,
            200,
          )
          assert.equal(await enterpriseRevision(), revision)
          assert.equal(
            (
              await api.request('/api/knowledge/bases', {
                method: 'PUT',
                headers: headers(),
                body: JSON.stringify({
                  ...beforeBase,
                  documentCount: undefined,
                  publishedCount: undefined,
                  revision: undefined,
                  description: 'stale change',
                  expectedRevision: beforeBase.revision,
                }),
              })
            ).status,
            409,
          )
          for (const invalid of [
            { ...input, name: '', expectedRevision: revision },
            {
              ...input,
              memberIds: [ids[2], ids[2]],
              expectedRevision: revision,
            },
          ])
            assert.equal(
              (
                await api.request(path, {
                  method: 'PATCH',
                  headers: headers(),
                  body: JSON.stringify(invalid),
                })
              ).status,
              400,
            )
          assert.equal(
            (
              await api.request(path, {
                method: 'PATCH',
                headers: headers(),
                body: JSON.stringify({
                  ...input,
                  name: 'changed',
                  baseGrants: [{ baseId: crypto.randomUUID(), role: 'reader' }],
                  expectedRevision: revision,
                }),
              })
            ).status,
            409,
          )
          assert.equal(await enterpriseRevision(), revision)
          assert.equal(
            (
              await api.request(path, {
                method: 'PATCH',
                headers: headers(),
                body: JSON.stringify({ ...input, name: 'changed' }),
              })
            ).status,
            409,
          )
          const remove = {
            ...input,
            name: name + ' renamed',
            baseGrants: [],
            expectedRevision: revision,
          }
          assert.equal(
            (
              await api.request(path, {
                method: 'PATCH',
                headers: headers(),
                body: JSON.stringify(remove),
              })
            ).status,
            200,
          )
          assert.deepEqual((await retrieve(2)).sources, [])
          assert.equal(
            (
              await api.request(
                `/api/knowledge/versions/${first.versionId}/source`,
                { headers: { cookie: cookies[2] } },
              )
            ).status,
            404,
          )
          assert.ok(
            (await retrieve(1)).sources.some(
              (source) => source.versionId === first.versionId,
            ),
          )
          // 恢复一次授权，随后由删除路径验证撤权；其他组的授权必须保留。
          assert.equal(
            (
              await api.request(path, {
                method: 'PATCH',
                headers: headers(),
                body: JSON.stringify({
                  ...input,
                  expectedRevision: await enterpriseRevision(),
                }),
              })
            ).status,
            200,
          )
          const deletion = { expectedRevision: await enterpriseRevision() }
          assert.equal(
            (
              await api.request(path, {
                method: 'DELETE',
                headers: headers(2),
                body: JSON.stringify(deletion),
              })
            ).status,
            403,
          )
          assert.equal(
            (
              await api.request(path, {
                method: 'DELETE',
                headers: headers(),
                body: JSON.stringify({ expectedRevision: details.revision }),
              })
            ).status,
            409,
          )
          assert.equal(
            (
              await api.request(path, {
                method: 'DELETE',
                headers: headers(),
                body: JSON.stringify(deletion),
              })
            ).status,
            200,
          )
          const afterDelete = await enterpriseRevision()
          assert.equal(
            (
              await api.request(path, {
                method: 'DELETE',
                headers: headers(),
                body: JSON.stringify(deletion),
              })
            ).status,
            200,
          )
          assert.equal(await enterpriseRevision(), afterDelete)
          assert.equal(
            (await api.request(path, { headers: headers() })).status,
            404,
          )
          assert.deepEqual((await retrieve(2)).sources, [])
          assert.ok(
            (await retrieve(1)).sources.some(
              (source) => source.versionId === first.versionId,
            ),
          )
          assert.equal(
            (
              await db.query('select 1 from knowledge_document where id=$1', [
                first.documentId,
              ])
            ).rowCount,
            1,
          )
          assert.equal(
            (
              await db.query(
                'select 1 from knowledge_base_group_access where base_id=$1 and group_id=$2',
                [baseId, groups[0]],
              )
            ).rowCount,
            1,
          )
          assert.equal(
            (
              await db.query(
                "select 1 from enterprise_audit where action='group.deleted' and target_id=$1",
                [groupId],
              )
            ).rowCount,
            1,
          )
        },
      )
      await suite.test(
        'ordinary chat receives company citations and all later assistant replies inherit their provenance',
        async () => {
          const firstChat = await chat(1)
          const stream = await firstChat.response.text()
          assert.match(stream, /knowledgeSources/)
          assert.match(stream, new RegExp(first.versionId))
          assert.match(stream, /message-complete/)
          const reply = (await loadConversation(
            ids[1],
            firstChat.conversationId,
          ))!.messages.find((message) => message.role === 'assistant')!
          assert.equal(
            reply.context!.knowledgeSources[0].versionId,
            first.versionId,
          )
          const follow = await chat(
            1,
            firstChat.conversationId,
            crypto.randomUUID(),
            '继续解释',
          )
          await follow.response.text()
          const rows = await db.query<{ knowledge_revision: string }>(
            "select knowledge_revision::text from chat_message where conversation_id=$1 and role='assistant'",
            [firstChat.conversationId],
          )
          const revision = await enterpriseRevision()
          assert.ok(
            rows.rows.every((row) => row.knowledge_revision === revision),
          )
        },
      )
      await suite.test(
        'group revocation filters stored replies, summaries, recall and restored snapshots',
        async () => {
          const item = await chat(1)
          await item.response.text()
          const before = (await loadConversation(ids[1], item.conversationId))!
          const edited = await chat(
            1,
            item.conversationId,
            item.userMessageId,
            '补充解释差旅住宿',
          )
          await edited.response.text()
          const branch = await db.query<{ id: string }>(
            'select id::text from chat_branch where conversation_id=$1 order by created_at limit 1',
            [item.conversationId],
          )
          const c = await db.query<{ revision: string }>(
            'select context_revision::text as revision from chat_conversation where id=$1',
            [item.conversationId],
          )
          await db.query(
            'insert into chat_context_summary(conversation_id,revision,through_sequence,content) values($1,$2,0,$3) on conflict(conversation_id) do update set content=excluded.content',
            [item.conversationId, c.rows[0].revision, secret],
          )
          assert.equal((await member(1, [])).status, 200)
          assert.deepEqual((await retrieve(1)).sources, [])
          const after = (await loadConversation(ids[1], item.conversationId))!
          assert.ok(
            after.messages
              .filter((message) => message.role === 'assistant')
              .every(
                (message) =>
                  !message.content.includes('TRAVEL499') && !message.context,
              ),
          )
          assert.equal(
            (
              await db.query(
                'select 1 from chat_context_summary where conversation_id=$1',
                [item.conversationId],
              )
            ).rowCount,
            0,
          )
          const candidates = await searchRecallCandidates(
            {
              userId: ids[1],
              conversationId: crypto.randomUUID(),
              before: '9223372036854775807',
              question: 'TRAVEL499',
              recentMessages: [],
              referenceHistory: true,
              signal,
            },
            'TRAVEL499',
            null,
            false,
          )
          assert.ok(
            candidates.every(
              (candidate) => !candidate.content.includes('TRAVEL499'),
            ),
          )
          assert.equal(
            (await listConversations(ids[1], { search: 'TRAVEL499' }))
              .conversations.length,
            0,
          )
          const restored = await api.request(
            `/api/chat/conversations/${item.conversationId}/versions`,
            {
              method: 'POST',
              headers: {
                cookie: cookies[1],
                'content-type': 'application/json',
              },
              body: JSON.stringify({ versionId: branch.rows[0].id }),
            },
          )
          assert.equal(restored.status, 204)
          assert.ok(
            !(await loadConversation(
              ids[1],
              item.conversationId,
            ))!.messages.some((message) =>
              message.content.includes('TRAVEL499'),
            ),
          )
          captured.length = 0
          const plain = await chat(
            1,
            item.conversationId,
            crypto.randomUUID(),
            '你好',
          )
          await plain.response.text()
          assert.ok(!captured.some((value) => value.includes('TRAVEL499')))
          assert.ok(
            before.messages.some((message) =>
              message.content.includes('TRAVEL499'),
            ),
          )
          assert.equal((await member(1, [groups[0]])).status, 200)
        },
      )
      await suite.test(
        'a publication change cancels running generation without invalidating the personal login',
        async () => {
          stall = true
          started = false
          stopped = false
          const item = await chat(1)
          const body = item.response.text()
          await waitUntil(async () => started)
          assert.equal((await publish(first.documentId, null)).status, 200)
          const text = await body
          assert.match(text, /公司资料或权限已变化/)
          assert.ok(!text.includes('message-complete'))
          assert.ok(stopped)
          assert.equal(
            (
              await api.request('/api/auth/get-session', {
                headers: { cookie: cookies[1] },
              })
            ).status,
            200,
          )
          assert.equal(
            (
              await db.query(
                "select status from chat_message where conversation_id=$1 and role='assistant'",
                [item.conversationId],
              )
            ).rows[0].status,
            'failed',
          )
          stall = false
          assert.equal(
            (await publish(first.documentId, first.versionId)).status,
            200,
          )
        },
      )
      await suite.test(
        'new versions replace old evidence atomically and withdraw original access',
        async () => {
          const staged = await upload(
            '公司差旅制度第二版.txt',
            new TextEncoder().encode(
              '公司差旅住宿标准为699元。新版制度 NEW699。',
            ),
          )
          const next = await importFile(staged.id, first.documentId)
          assert.equal(
            (await publish(next.documentId, next.versionId)).status,
            200,
          )
          assert.ok(
            (await retrieve(1)).sources.every(
              (source) => source.versionId === next.versionId,
            ),
          )
          assert.equal(
            (
              await api.request(
                `/api/knowledge/versions/${first.versionId}/source`,
                { headers: { cookie: cookies[1] } },
              )
            ).status,
            404,
          )
          assert.equal((await publish(next.documentId, null)).status, 200)
          assert.deepEqual((await retrieve(1)).sources, [])
          assert.equal(
            (
              await api.request(
                `/api/knowledge/versions/${next.versionId}/source`,
                { headers: { cookie: cookies[1] } },
              )
            ).status,
            404,
          )
        },
      )
      await suite.test(
        'PDF staging reuses actual processing and publishes structured pages with intact original bytes',
        async () => {
          const bytes = await readFile(
            new URL('../fixtures/sample.pdf', import.meta.url),
          )
          const staged = await upload('公司PDF.pdf', bytes)
          const generation = (
            await db.query<{ ocr_generation: string }>(
              'select ocr_generation from chat_attachment where id=$1',
              [staged.id],
            )
          ).rows[0].ocr_generation
          await processPdfAttachment(staged.id, generation)
          const imported = await importFile(staged.id)
          assert.equal(
            (await publish(imported.documentId, imported.versionId)).status,
            200,
          )
          const pages = await db.query<{ page: number }>(
            'select page from knowledge_chunk where version_id=$1',
            [imported.versionId],
          )
          assert.ok(pages.rows.length > 0)
          assert.ok(pages.rows.every((row) => row.page > 0))
          const source = await api.request(
            `/api/knowledge/versions/${imported.versionId}/source`,
            { headers: { cookie: cookies[1] } },
          )
          assert.deepEqual(
            new Uint8Array(await source.arrayBuffer()),
            new Uint8Array(bytes),
          )
        },
      )
      await suite.test(
        'conflicting administration, last administrator and request rate limits fail safely',
        async () => {
          await db.query('update "user" set email=$2 where id=$1', [
            ids[3],
            `${ids[1]}@example.test`.toUpperCase(),
          ])
          try {
            assert.equal((await member(1, [groups[0]], 'admin')).status, 409)
            assert.equal(
              (
                await db.query(
                  'select role from enterprise_member where user_id=$1',
                  [ids[1]],
                )
              ).rows[0].role,
              'member',
            )
          } finally {
            await db.query('update "user" set email=$2 where id=$1', [
              ids[3],
              `${ids[3]}@example.test`,
            ])
          }
          const revision = (await snapshot()).revision
          const conflict = await api.request('/api/enterprise', {
            method: 'PUT',
            headers: headers(),
            body: JSON.stringify({
              email: `${ids[1]}@example.test`,
              role: 'member',
              enabled: false,
              groupIds: [groups[0]],
              expectedRevision: String(BigInt(revision) - 1n),
            }),
          })
          assert.equal(conflict.status, 409)
          assert.equal((await member(0, [], 'member')).status, 409)
          assert.equal((await member(4, [], 'admin')).status, 200)
          const expected = await enterpriseRevision()
          const changes = await Promise.all(
            [0, 4].map((actor, i) =>
              api.request('/api/enterprise', {
                method: 'PUT',
                headers: headers(actor),
                body: JSON.stringify({
                  email: `${ids[[4, 0][i]]}@example.test`,
                  role: 'member',
                  enabled: true,
                  groupIds: [],
                  expectedRevision: expected,
                }),
              }),
            ),
          )
          assert.equal(
            changes.filter((response) => response.status === 200).length,
            1,
          )
          assert.equal(
            (
              await db.query(
                "select 1 from enterprise_member where role='admin' and enabled and user_id=any($1)",
                [ids],
              )
            ).rowCount,
            1,
          )
          const actor = (
            await db.query<{ user_id: string }>(
              "select user_id from enterprise_member where role='admin' and enabled and user_id=any($1)",
              [ids],
            )
          ).rows[0].user_id
          const actorIndex = ids.indexOf(actor)
          await db.query(
            'insert into "rateLimit"(id,key,count,"lastRequest") values($1,$2,30,floor(extract(epoch from now())*1000)) on conflict(key) do update set count=30,"lastRequest"=excluded."lastRequest"',
            [crypto.randomUUID(), `knowledge:write:${actor}`],
          )
          assert.equal(
            (await member(1, [], 'member', false, actorIndex)).status,
            429,
          )
        },
      )
    } finally {
      Object.assign(deepseek!.responses, { create: original })
      await db.query(
        'update knowledge_document set current_version_id=null where id=any($1::uuid[])',
        [documents],
      )
      await db.query(
        'delete from knowledge_document where id=any($1::uuid[])',
        [documents],
      )
      await db.query('delete from knowledge_base where id=any($1::uuid[])', [
        bases,
      ])
      await db.query('delete from enterprise_group where id=any($1::uuid[])', [
        groups,
      ])
      await db.query('delete from "user" where id=any($1)', [ids])
      await stopOcrQueue()
      await db.end()
    }
  },
)
