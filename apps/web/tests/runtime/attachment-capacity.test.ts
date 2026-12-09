import assert from 'node:assert/strict'
import { readdir, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { hashPassword } from 'better-auth/crypto'
import { chatAttachmentUploadResponseSchema } from '@velin/contracts/chat-validation'
import {
  attachmentLimits,
  attachmentUploadHeaders,
} from '@velin/contracts/attachments'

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
    BETTER_AUTH_SECRET: 'upload-capacity-fixture-secret-at-least-32-characters',
    ATTACHMENT_UPLOAD_CONCURRENCY: '3',
    ATTACHMENT_UPLOAD_BYTES: String(1024 ** 3),
  })
}

async function waitUntil(check: () => boolean | Promise<boolean>) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await check()) return
    await delay(5)
  }
  assert.fail('Upload state did not settle.')
}

test(
  'upload capacity is reserved before reception and recovered across termination paths',
  { skip: !databaseUrl, timeout: 30_000 },
  async (suite) => {
    const { databasePool: db } = await import(
      '../../src/lib/database/connection'
    )
    const { auth } = await import('../../src/lib/auth/server')
    const { createApiFixture } = await import('../request-api')
    const {
      reserveAttachmentUpload,
      releaseAttachmentUpload,
      claimAttachmentUpload,
      keepAttachmentUpload,
      uploadLeaseDurationMs,
    } = await import('../../src/lib/chat/attachment-upload-lease')
    const { ChatAttachmentQuotaError, AttachmentUploadUnavailableError } =
      await import('../../src/lib/chat/attachment-errors')
    const { receiveAttachmentStream, AttachmentUploadIncompleteError } =
      await import('../../src/lib/chat/attachment-upload')
    const {
      attachmentTempDirectory,
      createAttachmentUploadTempFile,
      removeAttachmentTempFile,
    } = await import('../../src/lib/chat/attachment-temp')
    const { runMaintenance } = await import('../../src/lib/maintenance')
    const { stopOcrQueue } = await import('../../src/lib/ocr/queue')
    const context = await auth.$context
    const api = await createApiFixture()
    const { POST: uploadRoute } = await import(
      '../../src/app/api/chat/attachments/route'
    )
    const users = Array.from({ length: 5 }, () => crypto.randomUUID())
    const password = 'Upload-fixture-49163!'
    const email = `${users[0]}@example.test`
    const clearLeases = () =>
      db.query('delete from attachment_upload_lease where user_id = any($1)', [
        users,
      ])
    const initialFiles = new Set(
      await readdir(attachmentTempDirectory).catch(() => []),
    )
    let cookie = ''
    function request(
      body: BodyInit,
      size: number,
      signal?: AbortSignal,
      conversationId?: string,
    ) {
      const init: RequestInit & { duplex: 'half' } = {
        method: 'POST',
        duplex: 'half',
        body,
        signal,
        headers: {
          cookie,
          'content-type': 'application/octet-stream',
          'content-length': String(size),
          [attachmentUploadHeaders.accountId]: users[0],
          [attachmentUploadHeaders.fileName]: 'fixture.txt',
          ...(conversationId
            ? { [attachmentUploadHeaders.conversationId]: conversationId }
            : {}),
        },
      }
      return new Request('http://localhost:3000/api/chat/attachments', init)
    }
    try {
      for (const userId of users)
        await db.query(
          'insert into "user"(id,name,email,"emailVerified") values($1,\'Upload fixture\',$2,true)',
          [userId, `${userId}@example.test`],
        )
      await context.internalAdapter.createAccount({
        userId: users[0],
        accountId: users[0],
        providerId: 'credential',
        password: await hashPassword(password),
      })
      const login = await api.request('/api/auth/sign-in/email', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ email, password }),
      })
      assert.equal(login.status, 200)
      cookie = login.headers
        .getSetCookie()
        .map((value) => value.split(';', 1)[0])
        .join('; ')
      suite.afterEach(async () => {
        await clearLeases()
        await db.query('delete from chat_attachment where user_id = any($1)', [
          users,
        ])
      })
      await suite.test(
        'global concurrency and byte limits are atomic across distinct connection pools',
        async () => {
          const { Pool } = await import('pg')
          const pools = [
            new Pool({ connectionString: databaseUrl, max: 2 }),
            new Pool({ connectionString: databaseUrl, max: 2 }),
          ]
          try {
            const attempts = await Promise.allSettled(
              users.map((userId, index) =>
                reserveAttachmentUpload(
                  userId,
                  10,
                  undefined,
                  pools[index % 2],
                ),
              ),
            )
            assert.equal(
              attempts.filter((result) => result.status === 'fulfilled').length,
              3,
            )
            for (const result of attempts)
              if (result.status === 'rejected')
                assert.ok(result.reason instanceof ChatAttachmentQuotaError)
            await clearLeases()
            await reserveAttachmentUpload(users[0], attachmentLimits.fileBytes)
            await reserveAttachmentUpload(users[1], attachmentLimits.fileBytes)
            await assert.rejects(
              reserveAttachmentUpload(users[2], 1),
              ChatAttachmentQuotaError,
            )
            await clearLeases()
            await reserveAttachmentUpload(users[0], 10)
            await reserveAttachmentUpload(users[0], 10)
            await assert.rejects(
              reserveAttachmentUpload(users[0], 10),
              ChatAttachmentQuotaError,
            )
          } finally {
            await clearLeases()
            await Promise.all(pools.map((pool) => pool.end()))
          }
        },
      )
      await suite.test(
        'waiting for one account does not hold the global upload gate',
        async () => {
          const blocker = await db.connect()
          let waiting:
            | Promise<Awaited<ReturnType<typeof reserveAttachmentUpload>>>
            | undefined
          let timer: ReturnType<typeof setTimeout> | undefined
          try {
            await blocker.query('begin')
            const pid = (
              await blocker.query<{ pid: number }>(
                'select pg_backend_pid() as pid',
              )
            ).rows[0].pid
            await blocker.query(
              'select id from "user" where id=$1 for update',
              [users[0]],
            )
            waiting = reserveAttachmentUpload(users[0], 10)
            await waitUntil(async () =>
              Boolean(
                (
                  await db.query(
                    'select 1 from pg_stat_activity where $1=any(pg_blocking_pids(pid))',
                    [pid],
                  )
                ).rowCount,
              ),
            )
            const other = await Promise.race([
              reserveAttachmentUpload(users[1], 10),
              new Promise<never>((_, reject) => {
                timer = setTimeout(
                  () => reject(new Error('An unrelated upload was blocked.')),
                  2000,
                )
              }),
            ])
            await releaseAttachmentUpload(other)
          } finally {
            clearTimeout(timer)
            await blocker.query('rollback')
            blocker.release()
            if (waiting) await releaseAttachmentUpload(await waiting)
          }
        },
      )
      await suite.test(
        'quota and foreign-conversation failures return before reading any body bytes',
        async () => {
          await db.query(
            `insert into chat_attachment(id,user_id,kind,name,mime_type,size_bytes,status,text_content)
        select gen_random_uuid(),$1,'file','pending.pdf','application/pdf',$2,'ready','fixture' from generate_series(1,5)`,
            [users[0], attachmentLimits.fileBytes],
          )
          let reads = 0
          const body = () =>
            new ReadableStream<Uint8Array>(
              {
                pull(controller) {
                  reads++
                  controller.enqueue(new Uint8Array([65]))
                  controller.close()
                },
              },
              { highWaterMark: 0 },
            )
          const quota = await uploadRoute(request(body(), 1), undefined)
          assert.equal(quota.status, 429)
          assert.equal(reads, 0)
          assert.equal(
            (
              await db.query(
                'select 1 from attachment_upload_lease where user_id=$1',
                [users[0]],
              )
            ).rowCount,
            0,
          )
          await db.query('delete from chat_attachment where user_id=$1', [
            users[0],
          ])
          const foreign = crypto.randomUUID()
          await db.query(
            "insert into chat_conversation(id,user_id,title,model) values($1,$2,'Foreign','deepseek-flash')",
            [foreign, users[1]],
          )
          assert.equal(
            (
              await uploadRoute(
                request(body(), 1, undefined, foreign),
                undefined,
              )
            ).status,
            404,
          )
          assert.equal(reads, 0)
          const unauthenticated = request(body(), 1)
          unauthenticated.headers.delete('cookie')
          assert.equal(
            (await uploadRoute(unauthenticated, undefined)).status,
            401,
          )
          assert.equal(reads, 0)
        },
      )
      await suite.test(
        'conversion into an attachment does not count reserved bytes or slots twice',
        async () => {
          await db.query(
            `insert into chat_attachment(id,user_id,kind,name,mime_type,size_bytes,status,text_content)
        select gen_random_uuid(),$1,'file','pending.txt','text/plain',10,'ready','fixture' from generate_series(1,18)`,
            [users[0]],
          )
          const first = await reserveAttachmentUpload(users[0], 10)
          const id = crypto.randomUUID()
          const client = await db.connect()
          try {
            await client.query('begin')
            await client.query('select id from "user" where id=$1 for update', [
              users[0],
            ])
            await client.query(
              `insert into chat_attachment(id,user_id,kind,name,mime_type,size_bytes,status,text_content) values($1,$2,'file','converted.txt','text/plain',10,'ready','fixture')`,
              [id, users[0]],
            )
            const foreignId = crypto.randomUUID()
            await client.query(
              `insert into chat_attachment(id,user_id,kind,name,mime_type,size_bytes,status,text_content) values($1,$2,'file','foreign.txt','text/plain',10,'ready','fixture')`,
              [foreignId, users[1]],
            )
            await assert.rejects(
              claimAttachmentUpload(client, first, foreignId),
              AttachmentUploadUnavailableError,
            )
            await claimAttachmentUpload(client, first, id)
            await client.query('commit')
          } finally {
            client.release()
          }
          const second = await reserveAttachmentUpload(users[0], 10)
          await releaseAttachmentUpload(first)
          await releaseAttachmentUpload(second)
          await db.query('delete from chat_attachment where user_id=$1', [
            users[0],
          ])
        },
      )
      await suite.test(
        'success and malformed streams release their reservations and temporary files',
        async () => {
          for (const [body, declared, status] of [
            ['正常文件内容', Buffer.byteLength('正常文件内容'), 200],
            ['oversized', 1, 413],
            ['short', 10, 400],
          ] as const) {
            const response = await api.request(request(body, declared))
            assert.equal(response.status, status)
            if (status === 200) {
              const result = chatAttachmentUploadResponseSchema.parse(
                await response.json(),
              )
              assert.equal(result.attachment.extractionStatus, 'complete')
              assert.equal(
                (
                  await api.request(
                    `/api/chat/attachments/${result.attachment.id}`,
                    { method: 'DELETE', headers: { cookie } },
                  )
                ).status,
                204,
              )
            }
            assert.equal(
              (
                await db.query(
                  'select 1 from attachment_upload_lease where user_id=$1',
                  [users[0]],
                )
              ).rowCount,
              0,
            )
          }
        },
      )
      await suite.test(
        'cancellation does not wait for an untrusted cancel callback and removes the received prefix',
        async () => {
          const controller = new AbortController()
          let sent = false
          const body = new ReadableStream<Uint8Array>(
            {
              pull(stream) {
                if (!sent) {
                  sent = true
                  stream.enqueue(new TextEncoder().encode('prefix'))
                }
              },
              cancel() {
                return new Promise<void>(() => {})
              },
            },
            { highWaterMark: 0 },
          )
          const pending = api.request(request(body, 50, controller.signal))
          let leaseId = ''
          await waitUntil(async () => {
            const result = await db.query<{ id: string }>(
              'select id::text from attachment_upload_lease where user_id=$1',
              [users[0]],
            )
            leaseId = result.rows[0]?.id ?? ''
            return sent && Boolean(leaseId)
          })
          controller.abort()
          assert.equal((await pending).status, 408)
          assert.equal(
            (
              await db.query(
                'select 1 from attachment_upload_lease where id=$1',
                [leaseId],
              )
            ).rowCount,
            0,
          )
          await assert.rejects(
            stat(join(attachmentTempDirectory, `${leaseId}.upload`)),
            { code: 'ENOENT' },
          )
        },
      )
      await suite.test(
        'expired reservations cannot be claimed or renewed and maintenance reclaims orphan files',
        async () => {
          const lease = await reserveAttachmentUpload(users[0], 10)
          const temporary = await createAttachmentUploadTempFile(lease.id)
          await temporary.handle.writeFile('prefix')
          await temporary.handle.close()
          const old = new Date(Date.now() - uploadLeaseDurationMs - 10_000)
          await utimes(temporary.path, old, old)
          await runMaintenance()
          assert.ok(await stat(temporary.path))
          await db.query(
            "update attachment_upload_lease set expires_at=now()-interval '1 second' where id=$1",
            [lease.id],
          )
          const active = keepAttachmentUpload(
            lease,
            new AbortController().signal,
            5,
          )
          try {
            await waitUntil(() => active.signal.aborted)
            assert.equal(active.signal.reason, 'upload-lease-unavailable')
            const client = await db.connect()
            try {
              await assert.rejects(
                claimAttachmentUpload(client, lease, crypto.randomUUID()),
                AttachmentUploadUnavailableError,
              )
            } finally {
              client.release()
            }
          } finally {
            await active.stop()
          }
          await runMaintenance()
          await assert.rejects(stat(temporary.path), { code: 'ENOENT' })
          assert.equal(
            (
              await db.query(
                'select 1 from attachment_upload_lease where id=$1',
                [lease.id],
              )
            ).rowCount,
            0,
          )
        },
      )
      await suite.test(
        'crash recovery removes incomplete records but preserves PDFs handed to OCR',
        async () => {
          for (const state of [
            'document',
            'partial-pdf',
            'complete-pdf',
          ] as const) {
            const lease = await reserveAttachmentUpload(users[0], 10)
            const id = crypto.randomUUID()
            await db.query(
              `insert into chat_attachment(id,user_id,kind,name,mime_type,size_bytes,status,text_content)
            values($1,$2,'file','recovery.txt',$3,10,'processing','')`,
              [
                id,
                users[0],
                state === 'document' ? 'text/plain' : 'application/pdf',
              ],
            )
            const client = await db.connect()
            try {
              await claimAttachmentUpload(client, lease, id)
            } finally {
              client.release()
            }
            if (state !== 'document') {
              await db.query(
                `insert into chat_attachment_source(attachment_id,user_id,sha256,size_bytes,chunk_count) values($1,$2,'fixture',10,$3)`,
                [id, users[0], state === 'complete-pdf' ? 1 : 0],
              )
              await db.query(
                'insert into chat_attachment_source_chunk(attachment_id,chunk_index,data) values($1,0,$2)',
                [id, Buffer.alloc(state === 'complete-pdf' ? 10 : 5)],
              )
            }
            await db.query(
              "update attachment_upload_lease set expires_at=now()-interval '1 second' where id=$1",
              [lease.id],
            )
            await runMaintenance()
            assert.equal(
              (
                await db.query('select 1 from chat_attachment where id=$1', [
                  id,
                ])
              ).rowCount,
              state === 'complete-pdf' ? 1 : 0,
            )
            assert.equal(
              (
                await db.query(
                  'select 1 from chat_attachment_source_chunk where attachment_id=$1',
                  [id],
                )
              ).rowCount,
              state === 'complete-pdf' ? 1 : 0,
            )
            assert.equal(
              (
                await db.query(
                  'select 1 from attachment_upload_lease where id=$1',
                  [lease.id],
                )
              ).rowCount,
              0,
            )
          }
        },
      )
      await suite.test(
        'a stalled raw stream reaches its own reception deadline',
        async () => {
          const temporary = await createAttachmentUploadTempFile(
            crypto.randomUUID(),
          )
          try {
            const input = request(new ReadableStream<Uint8Array>({}), 10)
            const waiting = receiveAttachmentStream(
              input,
              temporary.handle,
              10,
              input.signal,
              15,
            )
            await assert.rejects(
              Promise.race([
                waiting,
                delay(1000).then(() => {
                  throw new Error('Upload deadline did not stop reception.')
                }),
              ]),
              (error: unknown) =>
                error instanceof AttachmentUploadIncompleteError &&
                error.interrupted,
            )
          } finally {
            await temporary.handle.close()
            await removeAttachmentTempFile(temporary.path)
          }
        },
      )
      const remaining = await readdir(attachmentTempDirectory)
      assert.ok(
        remaining
          .filter((name) => name.endsWith('.upload'))
          .every((name) => initialFiles.has(name)),
        'Every test upload file must be removed.',
      )
    } finally {
      await clearLeases()
      await db.query('delete from "user" where id=any($1)', [users])
      await stopOcrQueue()
      await db.end()
    }
  },
)
