import {
  enterpriseGroupInputSchema,
  enterpriseMemberInputSchema,
} from '@velin/contracts/knowledge'
import { knowledgeApi } from '@/lib/knowledge/api'
import { jsonResponse } from '@/lib/http/response'
import {
  readEnterprise,
  saveEnterpriseGroup,
  saveEnterpriseMember,
} from '@/lib/enterprise/access'
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const GET = knowledgeApi(async (_request, userId) =>
  jsonResponse(await readEnterprise(userId)),
)
export const PUT = knowledgeApi(async (request, userId) => {
  const parsed = enterpriseMemberInputSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!parsed.success)
    return jsonResponse({ message: '成员资料无效，请核对后再试。' }, 400)
  await saveEnterpriseMember(userId, parsed.data)
  return jsonResponse({ ok: true })
})
export const POST = knowledgeApi(async (request, userId) => {
  const parsed = enterpriseGroupInputSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!parsed.success) return jsonResponse({ message: '权限组资料无效。' }, 400)
  await saveEnterpriseGroup(userId, parsed.data)
  return jsonResponse({ ok: true })
})
