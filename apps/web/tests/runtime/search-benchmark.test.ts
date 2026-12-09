import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'

const enabled = Boolean(process.env.VELIN_TEST_DATABASE_URL)
const benchmark = enabled && process.env.VELIN_SEARCH_BENCHMARK === '1'

if (enabled) {
  const url = new URL(process.env.VELIN_TEST_DATABASE_URL!)
  assert.match(url.pathname, /^\/velin_.*test$/)
  process.env.DATABASE_URL = url.href
  process.env.BETTER_AUTH_SECRET =
    'velin-search-benchmark-secret-at-least-32-characters'
  process.env.APP_URL = 'http://localhost:3000'
  process.env.PASSKEY_RP_ID = 'localhost'
  process.env.NODE_ENV = 'test'
  process.env.EMAIL_TRANSPORT = 'console'
}

const conversationCount = 5_000
const messagesPerConversation = 10

type PlanNode = {
  'Node Type'?: string
  'Relation Name'?: string
  'Index Name'?: string
  Plans?: PlanNode[]
}

function collectPlanNodes(node: PlanNode | undefined, out: PlanNode[] = []) {
  if (!node) return out
  out.push(node)
  for (const child of node.Plans ?? []) collectPlanNodes(child, out)
  return out
}

async function medianTime(
  samples: number,
  run: () => Promise<unknown>,
): Promise<number> {
  const values: number[] = []
  for (let index = 0; index < samples; index += 1) {
    const startedAt = performance.now()
    await run()
    values.push(performance.now() - startedAt)
  }
  values.sort((left, right) => left - right)
  return values[Math.floor(values.length / 2)] ?? 0
}

test(
  'conversation search stays indexed at realistic multi-account scale',
  { skip: !benchmark, timeout: 240_000 },
  async (context) => {
    const { databasePool: db } = await import(
      '../../src/lib/database/connection'
    )
    const { listConversations } = await import('../../src/lib/chat/history')
    const runId = randomUUID()
    const ownerId = `search-owner-${runId}`
    const otherId = `search-other-${runId}`
    const rareToken = `RARE-${runId}`
    const foreignToken = `FOREIGN-${runId}`

    try {
      for (const userId of [ownerId, otherId]) {
        await db.query(
          'insert into "user"(id,name,email,"emailVerified") values($1,$2,$3,true)',
          [userId, 'Search benchmark', `${userId}@example.test`],
        )
        await db.query(
          `insert into chat_conversation(id,user_id,title,model,sort_order)
           select gen_random_uuid(), $1,
             '对话 ' || n || ' ' ||
             (array['项目预算','旅行计划','合同条款','代码重构','会议纪要'])[1 + (n % 5)] ||
             ' ' || md5($1 || n::text),
             'deepseek-flash', n
           from generate_series(1, $2::int) n`,
          [userId, conversationCount],
        )
        // 分批写入，避免单个语句触发 15 秒语句超时。
        for (let start = 1; start <= conversationCount; start += 1_000) {
          const end = Math.min(conversationCount, start + 999)
          await db.query(
            `insert into chat_message(id,conversation_id,role,content,status)
             select gen_random_uuid(), c.id,
               case when n % 2 = 0 then 'user' else 'assistant' end,
               '第' || n || '条消息 ' ||
               (array['预算审批','旅行安排','合同终止','代码审查','会议结论'])[1 + (c.sort_order % 5)] ||
               ' token' || c.sort_order || '-' || n || ' ' || repeat('背景资料。', 20),
               'completed'
             from chat_conversation c cross join generate_series(1, $4::int) n
             where c.user_id = $1 and c.sort_order between $2 and $3`,
            [userId, start, end, messagesPerConversation],
          )
        }
      }

      const markMessage = async (userId: string, token: string) => {
        const target = await db.query<{
          conversation_id: string
          message_id: string
          sort_order: string
        }>(
          `select m.id as message_id, m.conversation_id, c.sort_order::text
           from chat_message m join chat_conversation c on c.id = m.conversation_id
           where c.user_id = $1 and m.active and m.status = 'completed'
           order by c.sort_order desc, m.sequence desc limit 1`,
          [userId],
        )
        const row = target.rows[0]
        assert.ok(row)
        await db.query(
          "update chat_message set content = content || ' ' || $2 where id = $1",
          [row.message_id, token],
        )
        return row
      }

      const rare = await markMessage(ownerId, rareToken)
      await markMessage(otherId, foreignToken)
      // 批量导入会让 GIN 条目留在 pending list；先清理到稳定状态再测计划和延迟。
      await db.query(
        "select gin_clean_pending_list('chat_message_user_content_search_idx')",
      )
      await db.query('vacuum analyze chat_message')
      await db.query('analyze chat_conversation')

      await listConversations(ownerId, { search: `NOT-FOUND-${runId}` })

      const noMatch = await listConversations(ownerId, {
        search: `NOT-FOUND-${runId}`,
      })
      assert.equal(noMatch.conversations.length, 0)

      const rareResult = await listConversations(ownerId, {
        search: rareToken,
      })
      assert.equal(rareResult.conversations.length, 1)
      assert.equal(rareResult.conversations[0]?.id, rare.conversation_id)

      const foreign = await listConversations(ownerId, {
        search: foreignToken,
      })
      assert.equal(foreign.conversations.length, 0)

      const common = await listConversations(ownerId, { search: '背景资料' })
      assert.equal(common.conversations.length, 100)

      const title = await listConversations(ownerId, { search: '项目预算' })
      assert.ok(title.conversations.length > 0)

      const explained = await db.query<{
        'QUERY PLAN': Array<{ Plan: PlanNode }> | string
      }>(
        `explain (analyze, buffers, format json)
         select c.id, c.title, c.model, c.created_at, c.updated_at, c.sort_order::text
         from chat_conversation c
         where c.user_id = '${ownerId}'
           and ('%背景资料%'::text is null or c.title ilike '%背景资料%' or exists (
             select 1 from chat_message m where m.user_id = '${ownerId}'
             and m.conversation_id = c.id
             and m.active and m.status <> 'streaming' and m.content ilike '%背景资料%'
           ))
         order by c.sort_order desc limit 101`,
      )
      const rawPlan = explained.rows[0]?.['QUERY PLAN']
      const plan =
        typeof rawPlan === 'string'
          ? JSON.parse(rawPlan)[0]?.Plan
          : rawPlan?.[0]?.Plan
      const nodes = collectPlanNodes(plan)
      assert.ok(
        nodes.some(
          (node) =>
            node['Node Type'] === 'Bitmap Index Scan' &&
            node['Index Name'] === 'chat_message_user_content_search_idx',
        ),
        'common-term search must use the account-scoped content index',
      )
      assert.ok(
        nodes.every(
          (node) =>
            !(
              node['Node Type'] === 'Seq Scan' &&
              node['Relation Name'] === 'chat_message'
            ),
        ),
        'common-term search must not scan all chat_message rows',
      )

      const budgets = {
        noMatch: await medianTime(3, () =>
          listConversations(ownerId, { search: `NOT-FOUND-${runId}` }),
        ),
        rare: await medianTime(3, () =>
          listConversations(ownerId, { search: rareToken }),
        ),
        common: await medianTime(3, () =>
          listConversations(ownerId, { search: '背景资料' }),
        ),
      }
      assert.ok(budgets.noMatch < 1_500, `no-match ${budgets.noMatch}ms`)
      assert.ok(budgets.rare < 1_500, `rare ${budgets.rare}ms`)
      assert.ok(budgets.common < 3_000, `common ${budgets.common}ms`)
      context.diagnostic(
        `2 accounts × ${conversationCount} conversations × ${messagesPerConversation} messages; ` +
          `median no-match ${budgets.noMatch.toFixed(1)}ms, ` +
          `rare ${budgets.rare.toFixed(1)}ms, ` +
          `common ${budgets.common.toFixed(1)}ms`,
      )
    } finally {
      await db.query('delete from "user" where id = any($1::text[])', [
        [ownerId, otherId],
      ])
    }
  },
)
