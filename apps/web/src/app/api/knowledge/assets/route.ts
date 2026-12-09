import { z } from 'zod'
import { attachmentUploadHeaders } from '@velin/contracts/attachments'
import {
  knowledgeAssetHeaders,
  knowledgeAssetKindSchema,
} from '@velin/contracts/knowledge-asset'
import { knowledgeApi } from '@/lib/knowledge/api'
import { storeKnowledgeAsset } from '@/lib/knowledge/assets'
import { jsonResponse } from '@/lib/http/response'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const identifier = z.uuid()

export const POST = knowledgeApi(
  async (request, userId) => {
    const kind = knowledgeAssetKindSchema.safeParse(
      request.headers.get(knowledgeAssetHeaders.kind),
    )
    const baseId = identifier.safeParse(
      request.headers.get(knowledgeAssetHeaders.baseId),
    )
    const documentId = identifier.safeParse(
      request.headers.get(knowledgeAssetHeaders.documentId),
    )
    let name = ''
    try {
      name = decodeURIComponent(
        request.headers.get(attachmentUploadHeaders.fileName) ?? '',
      )
    } catch {
      return jsonResponse({ message: '文件名无效。' }, 400)
    }
    if (
      request.headers.get('content-type')?.split(';', 1)[0].trim() !==
        'application/octet-stream' ||
      !kind.success ||
      !baseId.success ||
      !documentId.success ||
      !name ||
      name.length > 200
    )
      return jsonResponse({ message: '页面附件请求无效。' }, 400)
    return jsonResponse({
      asset: await storeKnowledgeAsset(userId, {
        name,
        baseId: baseId.data,
        documentId: documentId.data,
        kind: kind.data,
        request,
      }),
    })
  },
  { admin: false, workspace: true, rawBody: true },
)
