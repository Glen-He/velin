import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hashPassword } from 'better-auth/crypto'

const enabled = Boolean(process.env.VELIN_TEST_DATABASE_URL)
if (enabled) {
  const url = new URL(process.env.VELIN_TEST_DATABASE_URL!)
  assert.match(url.pathname, /^\/velin_.*test$/)
  Object.assign(process.env, {
    DATABASE_URL: url.href,
    NODE_ENV: 'test',
    BETTER_AUTH_SECRET: 'search-fixture-secret-at-least-32-characters',
    APP_URL: 'http://localhost:3000',
    PASSKEY_RP_ID: 'localhost',
    EMAIL_TRANSPORT: 'console',
  })
}

test(
  'conversation search covers saved content, account isolation and stable pagination',
  { skip: !enabled, timeout: 30_000 },
  async (suite) => {
    const { databasePool: db } = await import('../src/lib/database/connection')
    const { listConversations } = await import('../src/lib/chat/history')
    const { auth } = await import('../src/lib/auth/server')
    const { createApiFixture } = await import('./request-api')
    const users: string[] = []
    async function identity() {
      const id = crypto.randomUUID()
      await db.query(
        'insert into "user"(id,name,email,"emailVerified") values($1,\'Search fixture\',$2,true)',
        [id, `${id}@example.test`],
      )
      users.push(id)
      return id
    }
    async function conversation(
      userId: string,
      content: string,
      title = '一般标题',
      status = 'completed',
      active = true,
    ) {
      const id = crypto.randomUUID(),
        messageId = crypto.randomUUID()
      await db.query(
        "insert into chat_conversation(id,user_id,title,model) values($1,$2,$3,'deepseek-flash')",
        [id, userId, title],
      )
      await db.query(
        "insert into chat_message(id,conversation_id,role,content,status,active) values($1,$2,'assistant',$3,$4,$5)",
        [messageId, id, content, status, active],
      )
      return { id, messageId }
    }
    try {
      const owner = await identity(),
        other = await identity()
      const target = await conversation(
        owner,
        '正文含有旅行预算、𠮷野家和 Emoji 😀。Literal 50%_\\path',
      )
      await conversation(other, '旅行预算仅属于其他账号')
      await conversation(owner, '旅行预算旧分支', '旧标题', 'completed', false)
      const streaming = await conversation(
        owner,
        '旅行预算流式片段',
        '生成中',
        'streaming',
      )
      const incomplete = await conversation(
        owner,
        '保存的部分回答',
        '未完整完成',
        'incomplete',
      )
      await suite.test(
        'content-only matches are literal, Unicode aware and never cross account or branch',
        async () => {
          for (const search of [
            '旅行预算',
            '𠮷野家',
            '😀',
            '50%_\\path',
            '%',
            '_',
            '\\',
            'literal',
          ]) {
            assert.deepEqual(
              (await listConversations(owner, { search })).conversations.map(
                (item) => item.id,
              ),
              [target.id],
            )
          }
          assert.deepEqual(
            (
              await listConversations(owner, { search: '一般标题' })
            ).conversations.map((item) => item.id),
            [target.id],
          )
          assert.deepEqual(
            (await listConversations(owner, { search: '不存在' }))
              .conversations,
            [],
          )
          assert.deepEqual(
            (
              await listConversations(owner, { search: '保存的部分回答' })
            ).conversations.map((item) => item.id),
            [incomplete.id],
          )
          await db.query(
            "update chat_message set status='completed' where id=$1",
            [streaming.messageId],
          )
          assert.equal(
            (await listConversations(owner, { search: '旅行预算' }))
              .conversations.length,
            2,
          )
          await db.query(
            "update chat_message set content='已更正的新内容' where id=$1",
            [target.messageId],
          )
          assert.deepEqual(
            (await listConversations(owner, { search: '𠮷野家' }))
              .conversations,
            [],
          )
        },
      )
      await suite.test(
        'search pagination returns every conversation once regardless of repeated matching messages',
        async () => {
          await db.query(
            "insert into chat_conversation(id,user_id,title,model) select gen_random_uuid(),$1,'分页标题','deepseek-flash' from generate_series(1,103)",
            [owner],
          )
          await db.query(
            "insert into chat_message(id,conversation_id,role,content,status) select gen_random_uuid(),c.id,'user','分页正文唯一词','completed' from chat_conversation c cross join generate_series(1,2) n where c.user_id=$1 and c.title='分页标题'",
            [owner],
          )
          const first = await listConversations(owner, {
            search: '分页正文唯一词',
          })
          assert.equal(first.conversations.length, 100)
          assert.ok(first.nextCursor)
          const last = await listConversations(owner, {
            search: '分页正文唯一词',
            before: first.nextCursor,
          })
          assert.equal(last.conversations.length, 3)
          assert.equal(last.nextCursor, null)
          assert.equal(
            new Set(
              [...first.conversations, ...last.conversations].map(
                (item) => item.id,
              ),
            ).size,
            103,
          )
        },
      )
      await suite.test(
        'real Route Handlers enforce login, origin, input and content search',
        async () => {
          const context = await auth.$context
          const password = 'Search-fixture-293842!'
          await context.internalAdapter.createAccount({
            userId: owner,
            accountId: owner,
            providerId: 'credential',
            password: await hashPassword(password),
          })
          const app = await createApiFixture()
          const login = await app.request('/api/auth/sign-in/email', {
            method: 'POST',
            headers: {
              origin: 'http://localhost:3000',
              'content-type': 'application/json',
            },
            body: JSON.stringify({ email: `${owner}@example.test`, password }),
          })
          assert.equal(login.status, 200)
          const cookie = login.headers
            .getSetCookie()
            .map((item) => item.split(';', 1)[0])
            .join('; ')
          assert.equal(
            (await app.request('/api/chat/conversations?search=test')).status,
            401,
          )
          assert.equal(
            (
              await app.request('/api/chat/conversations?search=test', {
                headers: { cookie, origin: 'http://localhost:3000' },
              })
            ).status,
            403,
          )
          assert.equal(
            (
              await app.request('/api/chat/conversations?search=a&search=b', {
                headers: { cookie },
              })
            ).status,
            400,
          )
          const response = await app.request(
            `/api/chat/conversations?${new URLSearchParams({ search: '已更正的新内容' })}`,
            { headers: { cookie } },
          )
          assert.equal(response.status, 200)
          assert.deepEqual(
            (await response.json()).conversations.map(
              (item: { id: string }) => item.id,
            ),
            [target.id],
          )
          await db.query('update "rateLimit" set count=179 where key=$1', [
            `velin:chat:search:${owner}`,
          ])
          const attempts = await Promise.all(
            Array.from({ length: 4 }, () =>
              app.request('/api/chat/conversations?search=anything', {
                headers: { cookie },
              }),
            ),
          )
          assert.equal(attempts.filter((item) => item.status === 200).length, 1)
          assert.equal(attempts.filter((item) => item.status === 429).length, 3)
          const limited = attempts.find((item) => item.status === 429)!
          assert.equal((await limited.json()).code, 'RATE_LIMITED')
          assert.ok(Number(limited.headers.get('retry-after')) > 0)
          assert.ok(Number(limited.headers.get('retry-after')) <= 60)
          const { createRequestLimiter } = await import(
            '../src/lib/http/rate-limit'
          )
          const limiter = createRequestLimiter(db)
          const key = `velin:chat:search:test:${owner}`
          const burst = await Promise.all(
            Array.from({ length: 20 }, () =>
              limiter(key, { max: 3, windowMs: 60000 }),
            ),
          )
          assert.equal(burst.filter((item) => item.allowed).length, 3)
          assert.equal(
            (
              await db.query('select count from "rateLimit" where key=$1', [
                key,
              ])
            ).rows[0].count,
            4,
          )
          await db.query(
            'update "rateLimit" set "lastRequest"=0 where key=$1',
            [key],
          )
          assert.equal(
            (await limiter(key, { max: 3, windowMs: 60000 })).allowed,
            true,
          )
        },
      )
    } finally {
      await db.query('delete from "rateLimit" where key=any($1::text[])', [
        users.flatMap((id) => [
          `velin:chat:search:${id}`,
          `velin:chat:search:test:${id}`,
        ]),
      ])
      await db.query('delete from "user" where id=any($1::text[])', [users])
      await db.end()
    }
  },
)
