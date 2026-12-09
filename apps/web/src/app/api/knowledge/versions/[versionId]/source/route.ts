import { z } from 'zod'
import { knowledgeApi } from '@/lib/knowledge/api'
import { jsonResponse } from '@/lib/http/response'
import { downloadKnowledgeSource } from '@/lib/knowledge/sources'
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const GET = knowledgeApi<{ params: Promise<{ versionId: string }> }>(
  async (request, userId, context) => {
    const id = z.uuid().safeParse((await context.params).versionId)
    if (!id.success) return jsonResponse({ message: '资料标识无效。' }, 400)
    return downloadKnowledgeSource(userId, id.data, request.signal)
  },
  { admin: false },
)
