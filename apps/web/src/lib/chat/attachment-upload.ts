import 'server-only'

import { attachmentLimits } from '@velin/contracts/attachments'
import { createHash } from 'node:crypto'
import type { FileHandle } from 'node:fs/promises'

export class AttachmentUploadTooLargeError extends Error {}
export class AttachmentUploadIncompleteError extends Error {
  constructor(
    message: string,
    readonly interrupted = false,
  ) {
    super(message)
  }
}

// 直接消费原始请求流并写入临时文件；不在 Web 进程内拼出完整 512MB 缓冲区。
export async function receiveAttachmentStream(
  request: Request,
  handle: FileHandle,
  expectedBytes: number,
  signal: AbortSignal = request.signal,
  timeoutMs = attachmentLimits.uploadTimeoutMs,
) {
  const receptionSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(timeoutMs),
  ])
  const body = request.body
  if (!body) {
    throw new AttachmentUploadIncompleteError('Attachment request has no body.')
  }
  const reader = body.getReader()
  const interrupted = new AttachmentUploadIncompleteError(
    'Attachment reception was interrupted.',
    true,
  )
  let rejectRead: (reason: unknown) => void = () => {}
  const cancellation = new Promise<never>((_, reject) => {
    rejectRead = reject
  })
  const abort = () => {
    void reader.cancel().catch(() => {})
    rejectRead(interrupted)
  }
  if (receptionSignal.aborted) abort()
  else receptionSignal.addEventListener('abort', abort, { once: true })
  const hash = createHash('sha256')
  const header = Buffer.alloc(Math.min(1024, expectedBytes))
  let headerLength = 0
  let size = 0
  try {
    while (true) {
      let chunk: ReadableStreamReadResult<Uint8Array>
      try {
        chunk = await Promise.race([reader.read(), cancellation])
        if (receptionSignal.aborted) throw interrupted
      } catch {
        // 客户端断开或超时与本地写盘失败必须区分：前者是上传不完整，后者是服务故障。
        if (receptionSignal.aborted) throw interrupted
        throw new AttachmentUploadIncompleteError(
          'Attachment request could not be read.',
        )
      }
      const { done, value } = chunk
      if (done) break
      size += value.byteLength
      if (size > attachmentLimits.fileBytes || size > expectedBytes) {
        throw new AttachmentUploadTooLargeError(
          'Attachment exceeded the declared size.',
        )
      }
      hash.update(value)
      if (headerLength < header.length) {
        const length = Math.min(header.length - headerLength, value.byteLength)
        header.set(value.subarray(0, length), headerLength)
        headerLength += length
      }
      await handle.writeFile(value)
    }
  } catch (error) {
    void reader.cancel().catch(() => {})
    throw error
  } finally {
    receptionSignal.removeEventListener('abort', abort)
    reader.releaseLock()
  }
  if (size !== expectedBytes) {
    throw new AttachmentUploadIncompleteError(
      'Attachment request ended before all bytes arrived.',
    )
  }
  return {
    sizeBytes: size,
    sha256: hash.digest('hex'),
    headerBytes: header.subarray(0, headerLength),
  }
}
