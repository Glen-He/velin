import { knowledgeRetrievalInputSchema } from '@velin/contracts/knowledge'
import { knowledgeApi } from '@/lib/knowledge/api'
import { jsonResponse } from '@/lib/http/response'
import { testKnowledgeRetrieval } from '@/lib/knowledge/retrieval'
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const POST = knowledgeApi(async (request, userId) => {
  const input = knowledgeRetrievalInputSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!input.success)
    return jsonResponse({ message: '请输入 1–1000 个字符的检索问题。' }, 400)
  return jsonResponse(
    await testKnowledgeRetrieval(
      userId,
      input.data.baseId,
      input.data.query,
      request.signal,
    ),
  )
})
