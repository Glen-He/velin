// 直接业务测试也走同一原始流接收和容量预留，不再有绕过上传边界的字节入口。
export async function storeTestAttachment(
  userId: string,
  input: {
    name: string
    bytes: Uint8Array
    pageRange?: string
    conversationId?: string
    signal?: AbortSignal
  },
) {
  const { storeAttachment } = await import('../../src/lib/chat/attachments')
  return storeAttachment(userId, {
    name: input.name,
    sizeBytes: input.bytes.byteLength,
    pageRange: input.pageRange,
    conversationId: input.conversationId,
    request: new Request('http://localhost/api/chat/attachments', {
      method: 'POST',
      body: Buffer.from(input.bytes),
      signal: input.signal,
    }),
  })
}
