import 'server-only'

import { attachmentLimits } from '@velin/contracts/attachments'
import { databasePool } from '../database/connection'

// 缓存按页存行：单用户保留约 20 份、全体保留约 66 份最大页数的识别结果。
export const pdfPageCacheLimits = {
  totalRows: attachmentLimits.pdfPages * 66,
  userRows: attachmentLimits.pdfPages * 20,
} as const

type PdfPageCacheLimits = {
  totalRows: number
  userRows: number
}

export async function prunePdfPageCache(
  userId: string,
  limits: PdfPageCacheLimits = pdfPageCacheLimits,
) {
  const client = await databasePool.connect()
  try {
    await client.query('begin')
    // 串行化缓存裁剪，避免多实例 OCR worker 并发按 ctid 删除时发生死锁。
    await client.query('select pg_advisory_xact_lock(20261204, 1)')
    const total = await client.query(
      `delete from chat_pdf_page_cache
       where ctid in (
         select ctid from chat_pdf_page_cache
         order by updated_at desc, user_id, sha256, engine_version, page_number
         offset $1::int
       )`,
      [limits.totalRows],
    )
    const user = await client.query(
      `delete from chat_pdf_page_cache
       where ctid in (
         select ctid from chat_pdf_page_cache
         where user_id = $1
         order by updated_at desc, sha256, engine_version, page_number
         offset $2::int
       )`,
      [userId, limits.userRows],
    )
    await client.query('commit')
    return {
      totalDeleted: total.rowCount ?? 0,
      userDeleted: user.rowCount ?? 0,
    }
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}
