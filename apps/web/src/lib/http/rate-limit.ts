import 'server-only'
import type { Pool } from 'pg'

// 复用认证计数表；数据库时钟和单次 upsert 使不同会话、进程共享同一个固定窗口。
export function createRequestLimiter(database: Pick<Pool, 'query'>) {
  return async (key: string, rule: { max: number; windowMs: number }) => {
    const result = await database.query<{
      count: number
      lastRequest: string
      currentTime: string
    }>(
      `with instant as (select floor(extract(epoch from now()) * 1000)::bigint as time)
       insert into "rateLimit" (id, key, count, "lastRequest")
       select $1, $2, 1, time from instant
       on conflict (key) do update set
         count = case when "rateLimit"."lastRequest" <= (select time from instant) - $4
           then 1 else least("rateLimit".count + 1, $3::int + 1) end,
         "lastRequest" = case when "rateLimit"."lastRequest" <= (select time from instant) - $4
           then (select time from instant) else "rateLimit"."lastRequest" end
       returning count, "lastRequest", (select time from instant) as "currentTime"`,
      [crypto.randomUUID(), key, rule.max, rule.windowMs],
    )
    const row = result.rows[0]
    return {
      allowed: row.count <= rule.max,
      retryAfterSeconds: Math.max(
        1,
        Math.ceil(
          (Number(row.lastRequest) + rule.windowMs - Number(row.currentTime)) /
            1000,
        ),
      ),
    }
  }
}
