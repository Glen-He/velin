import { z } from 'zod'
import { knowledgeApi } from '@/lib/knowledge/api'
import { jsonResponse } from '@/lib/http/response'
import { databasePool } from '@/lib/database/connection'
import {
  deletePendingAttachment,
  loadAttachmentStatus,
} from '@/lib/chat/attachments'
type RouteContext = { params: Promise<{ attachmentId: string }> }
async function uploadId(userId: string, context: RouteContext) {
  const parsed = z.uuid().safeParse((await context.params).attachmentId)
  if (!parsed.success) return null
  const result = await databasePool.query(
    "select 1 from chat_attachment where id=$1 and user_id=$2 and purpose='knowledge' and message_id is null",
    [parsed.data, userId],
  )
  return result.rowCount ? parsed.data : null
}
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const GET = knowledgeApi<RouteContext>(
  async (_request, userId, context) => {
    const id = await uploadId(userId, context)
    if (!id) return jsonResponse({ message: '暂存文件不存在或已过期。' }, 404)
    const attachment = await loadAttachmentStatus(userId, id)
    return attachment
      ? jsonResponse({ attachment })
      : jsonResponse({ message: '暂存文件不存在或已过期。' }, 404)
  },
)
export const DELETE = knowledgeApi<RouteContext>(
  async (_request, userId, context) => {
    const id = await uploadId(userId, context)
    if (!id) return jsonResponse({ ok: true })
    await deletePendingAttachment(userId, id)
    return jsonResponse({ ok: true })
  },
)
