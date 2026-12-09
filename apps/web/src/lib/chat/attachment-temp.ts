import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, stat, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'

const attachmentTempRoot = join(tmpdir(), 'velin-attachments')
function attachmentScope() {
  try {
    const database = new URL(process.env.DATABASE_URL ?? '')
    return `${database.host}${database.pathname}`
  } catch {
    return process.cwd()
  }
}
// 同一主机不同数据库的部署分别清理自己的文件；密码轮换不改变目录。
export const attachmentTempDirectory = join(
  attachmentTempRoot,
  createHash('sha256').update(attachmentScope()).digest('hex').slice(0, 24),
)

const tempFilePattern = /^[0-9a-f-]{36}\.bin$/

export async function createAttachmentTempPath() {
  await mkdir(attachmentTempDirectory, { recursive: true, mode: 0o700 })
  return join(attachmentTempDirectory, `${randomUUID()}.bin`)
}

export async function createAttachmentUploadTempFile(leaseId: string) {
  if (!/^[0-9a-f-]{36}$/.test(leaseId))
    throw new Error('Invalid upload reservation identity.')
  await mkdir(attachmentTempDirectory, { recursive: true, mode: 0o700 })
  const path = join(attachmentTempDirectory, `${leaseId}.upload`)
  return { path, handle: await open(path, 'wx', 0o600) }
}

// 多个服务实例共用数据库，但只清理本机文件；过期租约不能被续期后复活。
export async function pruneAttachmentUploadFiles(
  activeIds: ReadonlySet<string>,
  maxAgeMs: number,
) {
  const entries = await readdir(attachmentTempDirectory, {
    withFileTypes: true,
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  for (const entry of entries) {
    if (!entry.isFile() || !/^[0-9a-f-]{36}\.upload$/.test(entry.name)) continue
    if (activeIds.has(entry.name.slice(0, -7))) continue
    const path = join(attachmentTempDirectory, entry.name)
    try {
      const info = await stat(path)
      if (info.mtimeMs < Date.now() - maxAgeMs) await unlink(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
}

export async function removeAttachmentTempFile(path: string) {
  await unlink(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
}

export function isAttachmentTempPath(filePath: string) {
  return resolve(filePath).startsWith(`${resolve(attachmentTempRoot)}${sep}`)
}

export async function pruneAttachmentTempFiles(maxAgeMs = 24 * 60 * 60_000) {
  const entries = await readdir(attachmentTempDirectory, {
    withFileTypes: true,
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const cutoff = Date.now() - maxAgeMs
  let removed = 0
  for (const entry of entries) {
    if (!entry.isFile() || !tempFilePattern.test(entry.name)) continue
    const path = join(attachmentTempDirectory, entry.name)
    try {
      const info = await stat(path)
      if (info.mtimeMs >= cutoff) continue
      await unlink(path)
      removed += 1
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
  }
  return removed
}
