import { attachmentUploadHeaders } from '@velin/contracts/attachments'
import {
  trustedClientAddress,
  clientAddressHeader,
} from '../src/lib/http/client-address'
import { config } from '../src/lib/config'

// 生产上传只有原始二进制流；测试里仍用 FormData 书写用例，由夹具转换成同一协议。
async function rawAttachmentRequest(request: Request) {
  if (
    request.method !== 'POST' ||
    request.headers.get('content-type')?.split(';', 1)[0].trim() !==
      'multipart/form-data'
  )
    return request
  const form = await request.formData()
  const file = form.get('file')
  if (!(file instanceof File)) return request
  const bytes = new Uint8Array(await file.arrayBuffer())
  const headers = new Headers(request.headers)
  headers.delete('content-type')
  headers.set('content-type', 'application/octet-stream')
  headers.set('content-length', String(bytes.byteLength))
  headers.set(
    attachmentUploadHeaders.accountId,
    String(form.get('accountId') ?? ''),
  )
  headers.set(attachmentUploadHeaders.fileName, encodeURIComponent(file.name))
  const pageRange = form.get('pageRange')
  if (typeof pageRange === 'string') {
    headers.set(
      attachmentUploadHeaders.pageRange,
      encodeURIComponent(pageRange),
    )
  }
  const conversationId = form.get('conversationId')
  if (typeof conversationId === 'string') {
    headers.set(attachmentUploadHeaders.conversationId, conversationId)
  }
  return new Request(request.url, {
    method: 'POST',
    headers,
    body: bytes,
  })
}

// 集成测试调用实际 Next Route Handlers，不保留第二套路由实现。
export async function createApiFixture() {
  const knowledgeWorkspace = await import(
    '../src/app/api/knowledge/workspace/route'
  )
  const enterpriseGroup = await import(
    '../src/app/api/enterprise/groups/[groupId]/route'
  )
  const enterprise = await import('../src/app/api/enterprise/route')
  const knowledgeChunks = await import(
    '../src/app/api/knowledge/versions/[versionId]/chunks/route'
  )
  const knowledgeRetrieval = await import(
    '../src/app/api/knowledge/retrieval/route'
  )
  const knowledgeBases = await import('../src/app/api/knowledge/bases/route')
  const knowledgeDocuments = await import(
    '../src/app/api/knowledge/documents/route'
  )
  const knowledgeUploads = await import(
    '../src/app/api/knowledge/uploads/route'
  )
  const knowledgeUpload = await import(
    '../src/app/api/knowledge/uploads/[attachmentId]/route'
  )
  const knowledgeSource = await import(
    '../src/app/api/knowledge/versions/[versionId]/source/route'
  )
  const auth = await import('../src/app/api/auth/[...all]/route')
  const capabilities = await import('../src/app/api/auth/capabilities/route')
  const avatars = await import('../src/app/api/avatars/route')
  const avatar = await import('../src/app/api/avatars/[userId]/route')
  const requirements = await import(
    '../src/app/api/security/requirements/route'
  )
  const code = await import('../src/app/api/security/step-up/email-code/route')
  const verify = await import('../src/app/api/security/step-up/route')
  const options = await import(
    '../src/app/api/security/step-up/passkey-options/route'
  )
  const passkey = await import(
    '../src/app/api/security/step-up/passkey-verify/route'
  )
  const conversations = await import('../src/app/api/chat/conversations/route')
  const conversation = await import(
    '../src/app/api/chat/conversations/[conversationId]/route'
  )
  const messages = await import(
    '../src/app/api/chat/conversations/[conversationId]/messages/route'
  )
  const order = await import('../src/app/api/chat/conversations/order/route')
  const attachments = await import('../src/app/api/chat/attachments/route')
  const attachment = await import(
    '../src/app/api/chat/attachments/[attachmentId]/route'
  )
  const attachmentReprocess = await import(
    '../src/app/api/chat/attachments/[attachmentId]/reprocess/route'
  )
  const attachmentCancel = await import(
    '../src/app/api/chat/attachments/[attachmentId]/cancel/route'
  )
  const memory = await import('../src/app/api/chat/memory/route')
  const stream = await import('../src/app/api/chat/stream/route')
  const versions = await import(
    '../src/app/api/chat/conversations/[conversationId]/versions/route'
  )
  const endpoints: Record<string, (request: Request) => Promise<Response>> = {
    '/api/chat/stream': (request) => stream.POST(request, undefined),
    '/api/chat/memory': (request) =>
      request.method === 'GET'
        ? memory.GET(request, undefined)
        : memory.POST(request, undefined),
    '/api/auth/capabilities': (request) => capabilities.GET(request, undefined),
    '/api/knowledge/workspace': (request) =>
      knowledgeWorkspace.POST(request, undefined),
    '/api/avatars': (request) => avatars.POST(request, undefined),
    '/api/security/requirements': (request) =>
      requirements.GET(request, undefined),
    '/api/security/step-up/email-code': (request) =>
      code.POST(request, undefined),
    '/api/security/step-up': (request) => verify.POST(request, undefined),
    '/api/security/step-up/passkey-options': (request) =>
      options.POST(request, undefined),
    '/api/security/step-up/passkey-verify': (request) =>
      passkey.POST(request, undefined),
  }
  return {
    async request(
      input: string | Request,
      init?: RequestInit,
      peer?: { incoming: { socket: { remoteAddress: string } } },
    ) {
      let request =
        typeof input === 'string'
          ? new Request(new URL(input, config.appUrl), init)
          : input
      const headers = new Headers(request.headers)
      headers.delete(clientAddressHeader)
      const address = trustedClientAddress(
        peer?.incoming.socket.remoteAddress,
        headers.get('x-forwarded-for') ?? undefined,
        config.trustedProxyAddresses,
      )
      if (address) headers.set(clientAddressHeader, address)
      request = new Request(request, { headers })
      const path = new URL(request.url).pathname
      if (path === '/api/enterprise')
        return request.method === 'GET'
          ? enterprise.GET(request, undefined)
          : request.method === 'PUT'
            ? enterprise.PUT(request, undefined)
            : enterprise.POST(request, undefined)
      if (path.startsWith('/api/enterprise/groups/'))
        return request.method === 'GET'
          ? enterpriseGroup.GET(request, undefined)
          : request.method === 'PATCH'
            ? enterpriseGroup.PATCH(request, undefined)
            : enterpriseGroup.DELETE(request, undefined)
      if (path === '/api/knowledge/retrieval')
        return knowledgeRetrieval.POST(request, undefined)
      if (
        path.startsWith('/api/knowledge/versions/') &&
        path.endsWith('/chunks')
      )
        return knowledgeChunks.GET(request, {
          params: Promise.resolve({ versionId: path.split('/')[4] }),
        })
      if (path === '/api/knowledge/bases')
        return request.method === 'GET'
          ? knowledgeBases.GET(request, undefined)
          : knowledgeBases.PUT(request, undefined)
      if (path === '/api/knowledge/documents')
        return request.method === 'GET'
          ? knowledgeDocuments.GET(request, undefined)
          : request.method === 'PATCH'
            ? knowledgeDocuments.PATCH(request, undefined)
            : knowledgeDocuments.POST(request, undefined)
      if (path === '/api/knowledge/uploads')
        return request.method === 'GET'
          ? knowledgeUploads.GET(request, undefined)
          : knowledgeUploads.POST(request, undefined)
      if (path.startsWith('/api/knowledge/uploads/')) {
        const context = {
          params: Promise.resolve({ attachmentId: path.split('/')[4] }),
        }
        return request.method === 'GET'
          ? knowledgeUpload.GET(request, context)
          : knowledgeUpload.DELETE(request, context)
      }
      if (path.startsWith('/api/knowledge/versions/'))
        return knowledgeSource.GET(request, {
          params: Promise.resolve({ versionId: path.split('/')[4] }),
        })
      if (path.startsWith('/api/avatars/'))
        return avatar.GET(request, {
          params: Promise.resolve({ userId: path.split('/').at(-1)! }),
        })
      if (path === '/api/chat/conversations')
        return conversations.GET(request, undefined)
      if (path === '/api/chat/conversations/order')
        return order.PUT(request, undefined)
      if (path === '/api/chat/attachments') {
        if (request.method === 'GET') return attachments.GET(request, undefined)
        return attachments.POST(await rawAttachmentRequest(request), undefined)
      }
      if (path.startsWith('/api/chat/attachments/')) {
        const segments = path.split('/')
        const attachmentId = segments[4]!
        const context = { params: Promise.resolve({ attachmentId }) }
        if (segments[5] === 'reprocess') {
          return attachmentReprocess.POST(request, context)
        }
        if (segments[5] === 'cancel') {
          return attachmentCancel.POST(request, context)
        }
        if (request.method === 'GET') {
          return attachment.GET(request, context)
        }
        return attachment.DELETE(request, context)
      }
      if (path.startsWith('/api/chat/conversations/')) {
        const segments = path.split('/')
        const conversationId = segments[4]
        const context = {
          params: Promise.resolve({ conversationId }),
        }
        if (segments[5] === 'versions')
          return request.method === 'GET'
            ? versions.GET(request, context)
            : versions.POST(request, context)
        if (segments[5] === 'messages') {
          return messages.GET(request, context)
        }
        if (request.method === 'PATCH') {
          return conversation.PATCH(request, context)
        }
        return conversation.DELETE(request, context)
      }
      const endpoint = endpoints[path]
      if (endpoint) return endpoint(request)
      if (path.startsWith('/api/auth/'))
        return request.method === 'GET'
          ? auth.GET(request, undefined)
          : auth.POST(request, undefined)
      return Response.json({ message: '资源不存在。' }, { status: 404 })
    },
  }
}
