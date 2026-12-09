import { z } from 'zod'
import { knowledgeApi } from '@/lib/knowledge/api'
import { readKnowledgeAsset } from '@/lib/knowledge/assets'
import { jsonResponse } from '@/lib/http/response'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Context = { params: Promise<{ assetId: string }> }
const identifier = z.uuid()

export const GET = knowledgeApi<Context>(
  async (_request, userId, context) => {
    const assetId = identifier.safeParse((await context.params).assetId)
    if (!assetId.success)
      return jsonResponse({ message: '页面附件请求无效。' }, 400)
    const asset = await readKnowledgeAsset(userId, assetId.data)
    if (!asset)
      return jsonResponse({ message: '页面附件不存在或无权读取。' }, 404)
    const inline = /^(image|video)\//.test(asset.mime_type)
    const encodedName = encodeURIComponent(asset.name).replace(
      /['()*]/g,
      (character) => `%${character.codePointAt(0)!.toString(16).toUpperCase()}`,
    )
    return new Response(new Uint8Array(asset.data), {
      status: 200,
      headers: {
        'Content-Type': asset.mime_type,
        'Content-Length': asset.size_bytes,
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodedName}`,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    })
  },
  { admin: false, workspace: true },
)
