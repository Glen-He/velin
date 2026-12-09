import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { hashPassword } from 'better-auth/crypto'

const databaseUrl = process.env.VELIN_TEST_DATABASE_URL
if (databaseUrl) {
  assert.match(new URL(databaseUrl).pathname, /^\/velin_.*test$/)
  Object.assign(process.env, {
    DATABASE_URL: databaseUrl,
    NODE_ENV: 'test',
    APP_URL: 'http://localhost:3000',
    PASSKEY_RP_ID: 'localhost',
    BETTER_AUTH_SECRET: 'session-revocation-fixture-at-least-32-characters',
    EMAIL_TRANSPORT: 'console',
    DEEPSEEK_API_KEY: 'fixture',
    REGISTRATION_MODE: 'open',
  })
}

async function waitUntil(check: () => boolean | Promise<boolean>) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await check()) return
    await delay(10)
  }
  assert.fail('Expected lifecycle transition did not occur.')
}

test(
  'session revocation stops active HTTP generation and seals the persisted response',
  { skip: !databaseUrl, timeout: 45_000 },
  async (suite) => {
    const { auth } = await import('../src/lib/auth/server')
    const { databasePool: db } = await import('../src/lib/database/connection')
    const { createApiFixture } = await import('./request-api')
    const { setAccountEnabled, isSessionActive } = await import(
      '../src/lib/auth/account-access'
    )
    const { deepseek } = await import('../src/lib/chat/model')
    const { stopOcrQueue } = await import('../src/lib/ocr/queue')
    assert.ok(deepseek)
    const api = await createApiFixture()
    const context = await auth.$context
    const email = `session-revocation-${crypto.randomUUID()}@example.test`
    const user = await context.internalAdapter.createUser(
      { email, name: 'Fixture', emailVerified: true },
      { method: 'email-password' },
    )
    const password = 'Session-revocation-49163!'
    await context.internalAdapter.createAccount({
      userId: user.id,
      accountId: user.id,
      providerId: 'credential',
      password: await hashPassword(password),
    })
    const post = (path: string, body: unknown, cookie = '') =>
      api.request(path, {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          'content-type': 'application/json',
          cookie,
        },
        body: JSON.stringify(body),
      })
    async function login() {
      const response = await post('/api/auth/sign-in/email', {
        email,
        password,
      })
      assert.equal(response.status, 200)
      const cookie = response.headers
        .getSetCookie()
        .map((value) => value.split(';', 1)[0])
        .join('; ')
      const session = await auth.api.getSession({
        headers: new Headers({ cookie }),
      })
      assert.ok(session)
      return { cookie, session: session.session }
    }
    const original = deepseek.responses.create
    let starts = 0
    let stops = 0
    Object.defineProperty(deepseek.responses, 'create', {
      configurable: true,
      value: async (
        input: { stream?: boolean },
        options: { signal: AbortSignal },
      ) => {
        if (!input.stream)
          return {
            id: 'title',
            status: 'completed',
            output_text: '测试对话',
            output: [],
          }
        return (async function* () {
          try {
            yield {
              type: 'response.created',
              sequence_number: 0,
              response: { id: 'fixture' },
            }
            yield {
              type: 'response.output_text.delta',
              sequence_number: 1,
              delta: '已经生成的片段',
            }
            starts++
            await delay(60_000, undefined, { signal: options.signal })
            assert.fail('Revoked generation continued running.')
          } finally {
            stops++
          }
        })()
      },
    })
    try {
      assert.equal(
        (
          await api.request('/api/chat/stream', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
        ).status,
        401,
      )

      for (const reason of ['other-device', 'expired', 'suspended'] as const) {
        await suite.test(reason, async () => {
          const current = await login()
          const other = reason === 'other-device' ? await login() : null
          const before = starts
          const requestId = crypto.randomUUID()
          const response = await api.request('/api/chat/stream', {
            method: 'POST',
            headers: {
              cookie: current.cookie,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              requestId,
              conversationId: crypto.randomUUID(),
              userMessageId: crypto.randomUUID(),
              content: '你好',
              model: 'deepseek-flash',
            }),
          })
          assert.equal(response.status, 200)
          const body = response.text()
          await waitUntil(() => starts === before + 1)
          if (reason === 'other-device') {
            const revoked = await post(
              '/api/auth/revoke-session',
              { token: current.session.token },
              other!.cookie,
            )
            assert.equal(revoked.status, 200)
            assert.equal(
              await isSessionActive(user.id, other!.session.id),
              true,
            )
          } else if (reason === 'expired') {
            await db.query(
              'update "session" set "expiresAt"=now()-interval \'1 second\' where id=$1',
              [current.session.id],
            )
          } else {
            await setAccountEnabled(user.id, false)
          }
          const text = await body
          assert.match(text, /已经生成的片段/)
          assert.match(text, /SESSION_EXPIRED/)
          assert.match(text, /本次生成已停止/)
          assert.doesNotMatch(text, /message-complete/)
          assert.equal(stops, before + 1)
          const saved = await db.query<{
            status: string
            content: string
            usage_status: string
          }>(
            `select m.status,m.content,u.status as usage_status from chat_message m
           join chat_request_usage u on u.request_id=m.request_id where m.request_id=$1 and m.role='assistant'`,
            [requestId],
          )
          assert.equal(saved.rows[0].status, 'failed')
          assert.equal(saved.rows[0].usage_status, 'failed')
          assert.equal(saved.rows[0].content, '已经生成的片段')
          assert.equal(
            (
              await api.request('/api/chat/conversations', {
                headers: { cookie: current.cookie },
              })
            ).status,
            401,
          )
        })
      }

      await suite.test(
        'restoring an account does not revive its old sessions',
        async () => {
          assert.equal(
            (
              await db.query('select 1 from "session" where "userId"=$1', [
                user.id,
              ])
            ).rowCount,
            0,
          )
          assert.equal(
            (await post('/api/auth/sign-in/email', { email, password })).status,
            403,
          )
          await setAccountEnabled(user.id, true)
          const current = await login()
          assert.equal(await isSessionActive(user.id, current.session.id), true)
        },
      )

      await suite.test(
        'suspension serializes with an in-flight session insert',
        async () => {
          const connection = await db.connect()
          let suspension: Promise<void> | undefined
          try {
            await connection.query('begin')
            const pid = (
              await connection.query<{ pid: number }>(
                'select pg_backend_pid() as pid',
              )
            ).rows[0].pid
            await connection.query(
              'insert into "session"(id,token,"userId","expiresAt","updatedAt") values($1,$2,$3,now()+interval \'1 day\',now())',
              [crypto.randomUUID(), crypto.randomUUID(), user.id],
            )
            suspension = setAccountEnabled(user.id, false)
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
            await connection.query('commit')
            await suspension
            assert.equal(
              (
                await db.query('select 1 from "session" where "userId"=$1', [
                  user.id,
                ])
              ).rowCount,
              0,
            )
            await assert.rejects(
              db.query(
                'insert into "session"(id,token,"userId","expiresAt","updatedAt") values($1,$2,$3,now()+interval \'1 day\',now())',
                [crypto.randomUUID(), crypto.randomUUID(), user.id],
              ),
              { code: '28000' },
            )
          } finally {
            await connection.query('rollback')
            connection.release()
            await suspension
          }
        },
      )
    } finally {
      Object.defineProperty(deepseek.responses, 'create', {
        configurable: true,
        value: original,
      })
      await stopOcrQueue()
      await db.query('delete from "user" where id=$1', [user.id])
      await db.end()
    }
  },
)
