import { knowledgeBaseInputSchema } from '@velin/contracts/knowledge'
import { knowledgeApi } from '@/lib/knowledge/api'
import { listKnowledgeBases, saveKnowledgeBase } from '@/lib/knowledge/bases'
import { jsonResponse } from '@/lib/http/response'
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const GET = knowledgeApi(async (_request, userId) =>
  jsonResponse(await listKnowledgeBases(userId)),
)
export const PUT = knowledgeApi(async (request, userId) => {
  const input = knowledgeBaseInputSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!input.success)
    return jsonResponse(
      { message: '知识库资料无效，请核对名称、说明和权限组。' },
      400,
    )
  await saveKnowledgeBase(userId, input.data)
  return jsonResponse({ ok: true })
})
