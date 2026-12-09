import 'server-only'

import { open } from 'node:fs/promises'
import type { PoolClient } from 'pg'
import { databasePool } from '../database/connection'

// PostgreSQL 的 bytea 单字段可到 1GB，但一次写入过大的值会同时占用连接、
// WAL 与应用内存；4MB 分块让 512MB 源文件可以稳定落库与恢复。
export const attachmentSourceChunkBytes = 4 * 1024 * 1024

export class AttachmentSourceUnavailableError extends Error {}

export async function writeAttachmentSourceChunks(input: {
  attachmentId: string
  userId: string
  filePath: string
  sizeBytes: number
  signal?: AbortSignal
}) {
  const handle = await open(input.filePath, 'r')
  let chunkIndex = 0
  let written = 0
  try {
    while (true) {
      if (input.signal?.aborted) {
        throw new AttachmentSourceUnavailableError(
          'Attachment upload was interrupted.',
        )
      }
      const buffer = Buffer.allocUnsafe(attachmentSourceChunkBytes)
      const { bytesRead } = await handle.read(
        buffer,
        0,
        attachmentSourceChunkBytes,
        null,
      )
      if (bytesRead === 0) break
      written += bytesRead
      if (written > input.sizeBytes) {
        throw new AttachmentSourceUnavailableError(
          'Attachment source exceeded its declared size.',
        )
      }
      const inserted = await databasePool.query(
        `insert into chat_attachment_source_chunk
           (attachment_id, chunk_index, data)
         select $1, $2, $3
         where exists (
           select 1 from chat_attachment_source
           where attachment_id = $1 and user_id = $4
         )`,
        [
          input.attachmentId,
          chunkIndex,
          buffer.subarray(0, bytesRead),
          input.userId,
        ],
      )
      if (inserted.rowCount !== 1) {
        throw new AttachmentSourceUnavailableError(
          'Attachment source was removed during upload.',
        )
      }
      chunkIndex += 1
    }
  } finally {
    await handle.close()
  }

  if (written !== input.sizeBytes || chunkIndex === 0) {
    throw new AttachmentSourceUnavailableError(
      'Attachment source was not fully received.',
    )
  }
  const updated = await databasePool.query(
    `update chat_attachment_source
     set chunk_count = $2, size_bytes = $3
     where attachment_id = $1 and user_id = $4`,
    [input.attachmentId, chunkIndex, written, input.userId],
  )
  if (updated.rowCount !== 1) {
    throw new AttachmentSourceUnavailableError(
      'Attachment source was removed during upload.',
    )
  }
  return chunkIndex
}

// OCR 进程只接受文件路径；从分块顺序重建临时 PDF，避免把整份源文件读入主进程内存。
export async function materializeAttachmentSource(
  attachmentId: string,
  userId: string,
  targetPath: string,
) {
  const client = await databasePool.connect()
  try {
    const source = await client.query<{
      size_bytes: number
      chunk_count: number
    }>(
      `select size_bytes, chunk_count
       from chat_attachment_source
       where attachment_id = $1 and user_id = $2`,
      [attachmentId, userId],
    )
    const metadata = source.rows[0]
    if (!metadata || metadata.chunk_count <= 0) return null

    const handle = await open(targetPath, 'w', 0o600)
    let total = 0
    try {
      for (let index = 0; index < metadata.chunk_count; index += 1) {
        const chunk = await client.query<{ data: Buffer }>(
          `select data from chat_attachment_source_chunk
           where attachment_id = $1 and chunk_index = $2`,
          [attachmentId, index],
        )
        const data = chunk.rows[0]?.data
        if (!data) {
          throw new AttachmentSourceUnavailableError(
            'Attachment source chunk is missing.',
          )
        }
        total += data.length
        if (total > metadata.size_bytes) {
          throw new AttachmentSourceUnavailableError(
            'Attachment source exceeded its recorded size.',
          )
        }
        await handle.writeFile(data)
      }
    } finally {
      await handle.close()
    }
    if (total !== metadata.size_bytes) {
      throw new AttachmentSourceUnavailableError(
        'Attachment source size does not match its chunks.',
      )
    }
    return { sizeBytes: metadata.size_bytes }
  } finally {
    client.release()
  }
}

export async function hasAttachmentSource(
  client: Pick<PoolClient, 'query'>,
  attachmentId: string,
) {
  const result = await client.query(
    `select 1 from chat_attachment_source
     where attachment_id = $1 and chunk_count > 0`,
    [attachmentId],
  )
  return result.rowCount === 1
}
