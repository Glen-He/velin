import 'server-only'
import { resolve } from 'node:path'
import { z } from 'zod'
import { attachmentLimits } from '@velin/contracts/attachments'
import type { ExtractedDocument } from './extract'

const resultSchema = z.discriminatedUnion('ok', [
  z
    .object({
      ok: z.literal(true),
      text: z.string().max(attachmentLimits.characters + 200),
      extractionStatus: z.enum(['complete', 'partial']),
      thumbnail: z
        .string()
        .max(attachmentLimits.thumbnailCharacters)
        .optional(),
    })
    .strict(),
  z.object({ ok: z.literal(false), message: z.string().max(200) }).strict(),
])

export class DocumentProcessingError extends Error {}

// 解析库会持有整份输入；按文件大小给子进程留出内存余量，进程仍受超时约束。
function documentWorkerHeapMb(sizeBytes: number) {
  return Math.min(
    6144,
    Math.max(256, 256 + Math.ceil(sizeBytes / (1024 * 1024)) * 3),
  )
}

export function processDocument(
  mimeType: string,
  filePath: string,
  sizeBytes: number,
  signal?: AbortSignal,
) {
  // 使用真实 Node 入口；Next 的 fork 静态追踪会把 TS 子进程路径改写为打包模块路径。
  const { fork } = process.getBuiltinModule('node:child_process')
  return new Promise<ExtractedDocument & { thumbnail?: string }>(
    (resolveResult, reject) => {
      if (signal?.aborted) {
        reject(new DocumentProcessingError('文件处理已取消。'))
        return
      }
      const child = fork(
        resolve(process.cwd(), 'scripts/document-worker.ts'),
        [],
        {
          execArgv: [
            `--max-old-space-size=${documentWorkerHeapMb(sizeBytes)}`,
            '--conditions=react-server',
            '--import',
            'tsx',
          ],
          // 文档进程不继承数据库、SMTP、模型和认证凭据。
          env: {
            NODE_ENV: process.env.NODE_ENV,
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            TMPDIR: process.env.TMPDIR,
            TEMP: process.env.TEMP,
          },
          serialization: 'advanced',
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        },
      )
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const abort = () => fail(new DocumentProcessingError('文件处理已取消。'))
      const settle = () => {
        settled = true
        if (timer) clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        child.kill('SIGKILL')
      }
      const succeed = (result: ExtractedDocument & { thumbnail?: string }) => {
        if (settled) return
        settle()
        resolveResult(result)
      }
      const fail = (error: Error) => {
        if (settled) return
        settle()
        reject(error)
      }
      timer = setTimeout(
        () =>
          fail(new DocumentProcessingError('文件处理超时，请精简文件后重试。')),
        attachmentLimits.documentProcessingTimeoutMs,
      )
      signal?.addEventListener('abort', abort, { once: true })
      child.once('message', (value: unknown) => {
        const parsed = resultSchema.safeParse(value)
        if (!parsed.success) {
          fail(new DocumentProcessingError('文件处理返回无效结果。'))
          return
        }
        if (!parsed.data.ok) {
          fail(new DocumentProcessingError(parsed.data.message))
          return
        }
        succeed(parsed.data)
      })
      child.once('error', () =>
        fail(new DocumentProcessingError('文件处理暂时不可用，请稍后重试。')),
      )
      child.once('exit', () =>
        fail(
          new DocumentProcessingError(
            '文件处理超出资源限制或意外中断，请精简后重试。',
          ),
        ),
      )
      child.send({ mimeType, filePath, sizeBytes }, (error) => {
        if (error) fail(new DocumentProcessingError('无法开始文件处理。'))
      })
    },
  )
}
