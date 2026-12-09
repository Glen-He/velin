import { z } from 'zod'
import { knowledgeApi } from '@/lib/knowledge/api'
import { jsonResponse } from '@/lib/http/response'
import { readKnowledgeSource } from '@/lib/knowledge/sources'
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const GET = knowledgeApi<{ params: Promise<{ versionId: string }> }>(
  async (request, userId, context) => {
    const id = z.uuid().safeParse((await context.params).versionId)
    const query = new URL(request.url).searchParams
    const after = z
      .string()
      .regex(/^(0|[1-9]\d{0,8})$/)
      .optional()
      .safeParse(query.get('after') ?? undefined)
    if (!id.success || !after.success || query.getAll('after').length > 1)
      return jsonResponse({ message: '资料或分页参数无效。' }, 400)
    return jsonResponse(
      await readKnowledgeSource(
        userId,
        id.data,
        null,
        after.data === undefined ? -1 : Number(after.data),
      ),
    )
  },
)
