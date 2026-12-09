import { workspaceCommandSchema } from '@velin/contracts/knowledge-workspace'
import { knowledgeApi } from '@/lib/knowledge/api'
import { executeKnowledgeWorkspace } from '@/lib/knowledge/workspace'
import { jsonResponse } from '@/lib/http/response'
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const POST = knowledgeApi(
  async (request, userId) => {
    const input = workspaceCommandSchema.safeParse(
      await request.json().catch(() => null),
    )
    if (!input.success)
      return jsonResponse({ message: '知识库请求无效，请核对内容。' }, 400)
    return jsonResponse(
      await executeKnowledgeWorkspace(
        userId,
        input.data,
        AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]),
      ),
    )
  },
  { admin: false, workspace: true },
)
