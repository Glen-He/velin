import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'

const enabled = Boolean(process.env.VELIN_TEST_DATABASE_URL)
if (enabled) {
  const url = new URL(process.env.VELIN_TEST_DATABASE_URL!)
  assert.match(url.pathname, /^\/velin_.*test$/)
  Object.assign(process.env, {
    DATABASE_URL: url.href,
    NODE_ENV: 'test',
    BETTER_AUTH_SECRET: 'multi-instance-fixture-secret-32-characters',
    APP_URL: 'http://localhost:3000',
    PASSKEY_RP_ID: 'localhost',
    EMAIL_TRANSPORT: 'console',
  })
}

async function waitUntil(check: () => boolean, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline)
      throw new Error('Timed out waiting for condition.')
    await delay(25)
  }
}

test(
  'separate instances keep one generation per account and deliver jobs once',
  { skip: !enabled, timeout: 60_000 },
  async (suite) => {
    const { Pool } = await import('pg')
    const { PgBoss } = await import('pg-boss')
    const { reserveChatRequest, finishChatRequest } = await import(
      '../src/lib/chat/usage'
    )
    const connectionString = process.env.DATABASE_URL!
    // 两个独立连接池模拟两个 Web 进程；数据库约束必须自行保证互斥。
    const pools = [
      new Pool({ connectionString, max: 2 }),
      new Pool({ connectionString, max: 2 }),
    ]
    const userIds: string[] = []
    const queueName = 'velin-multi-instance-fixture'
    const bosses: InstanceType<typeof PgBoss>[] = []

    async function createIdentity() {
      const id = crypto.randomUUID()
      await pools[0].query(
        `insert into "user"(id,name,email,"emailVerified")
         values($1,'Multi instance fixture',$2,true)`,
        [id, `${id}@example.test`],
      )
      userIds.push(id)
      return id
    }

    try {
      await suite.test(
        'concurrent reservations from two pools elect exactly one request',
        async () => {
          const identities = await Promise.all(
            Array.from({ length: 4 }, createIdentity),
          )
          const requests = identities.map((userId) => [
            { userId, requestId: crypto.randomUUID() },
            { userId, requestId: crypto.randomUUID() },
          ])
          const results = await Promise.all(
            requests.flatMap((pair) => [
              reserveChatRequest(
                pair[0].userId,
                pair[0].requestId,
                'deepseek-flash',
                pools[0],
              ),
              reserveChatRequest(
                pair[1].userId,
                pair[1].requestId,
                'deepseek-flash',
                pools[1],
              ),
            ]),
          )

          for (const [index] of requests.entries()) {
            const outcomes = results.slice(index * 2, index * 2 + 2)
            assert.deepEqual([...outcomes].sort(), ['busy', null])
            const winner = outcomes[0] === null ? 0 : 1
            await finishChatRequest(
              requests[index][winner].requestId,
              'completed',
            )
          }
        },
      )

      await suite.test(
        'two queue consumers receive each job exactly once',
        async () => {
          const options = {
            retryLimit: 0,
            deleteAfterSeconds: 60,
          }
          for (const [index, connection] of [
            connectionString,
            connectionString,
          ].entries()) {
            bosses.push(
              await new PgBoss({
                connectionString: connection,
                schema: 'pgboss',
                application_name: `velin-multi-instance-${index}`,
                max: 2,
              }).start(),
            )
          }
          const [first, second] = bosses
          const existing = await first.getQueue(queueName)
          if (existing) await first.deleteQueue(queueName)
          await first.createQueue(queueName, options)

          const handled = new Map<string, number>()
          const handler = async (jobs: { id: string }[]) => {
            for (const job of jobs) {
              handled.set(job.id, (handled.get(job.id) ?? 0) + 1)
            }
          }
          await first.work(
            queueName,
            { localConcurrency: 1, batchSize: 1 },
            handler,
          )
          await second.work(
            queueName,
            { localConcurrency: 1, batchSize: 1 },
            handler,
          )

          const ids = await Promise.all(
            Array.from({ length: 10 }, (_, index) =>
              first.send(queueName, { index }),
            ),
          )
          assert.equal(
            ids.filter((id) => id !== null).length,
            10,
            'every job is accepted by the queue',
          )
          await waitUntil(
            () =>
              handled.size === 10 &&
              [...handled.values()].every((n) => n === 1),
            15_000,
          )
          // 再多等一轮轮询，确认没有被第二个实例重复领取。
          await delay(300)
          assert.equal(handled.size, 10)
          for (const count of handled.values()) assert.equal(count, 1)
        },
      )
    } finally {
      for (const boss of bosses) {
        await boss
          .deleteQueue(queueName)
          .catch(() => {})
          .finally(() =>
            boss.stop({ graceful: false, close: true }).catch(() => {}),
          )
      }
      if (userIds.length) {
        await pools[0]
          .query('delete from chat_request_usage where user_id = any($1)', [
            userIds,
          ])
          .catch(() => {})
        await pools[0]
          .query('delete from chat_quota_day where subject = any($1)', [
            userIds,
          ])
          .catch(() => {})
        await pools[0]
          .query('delete from "user" where id = any($1)', [userIds])
          .catch(() => {})
      }
      await Promise.all(pools.map((pool) => pool.end()))
    }
  },
)
