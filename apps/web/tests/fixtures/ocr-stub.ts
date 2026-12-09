import { createServer, type Server } from 'node:http'

// 远端识别服务的本地替身：只验证请求边界、重试与失败语义，不代替真实质量评测。
export type OcrStubReply = { status: number; body: unknown }

const pageBodies: Record<number, string> = {
  1: 'Velin Quarterly Report\n\nPage one body: revenue grew.\n\n| Region | Revenue |\n|--------|---------|\n| North  | 120     |\n| South | 90      |\n\nConfidential',
  2: 'Velin Quarterly Report\n\nPage two body: costs fell.\n\n| Region | Revenue |\n|--------|---------|\n| North  | 130     |\n| South | 80      |\n\nConfidential',
  3: 'Velin Quarterly Report\n\nPage three body: margin improved.\n\n| Region | Revenue |\n|--------|---------|\n| North  | 150     |\n| South | 95      |\n\nConfidential',
}

export function ocrStubPageText(pageNumber: number | null) {
  return (
    pageBodies[pageNumber ?? 0] ??
    'Velin Quarterly Report\n\nScanned page body.\n\nConfidential'
  )
}

export function ocrStubReply(text: string): OcrStubReply {
  return {
    status: 200,
    body: { pages: [{ index: 0, text, finish_reason: 'stop' }] },
  }
}

export function startOcrStub() {
  let responder: (
    page: number | null,
  ) => OcrStubReply | Promise<OcrStubReply> = (page) =>
    ocrStubReply(ocrStubPageText(page))
  let requests = 0
  const server: Server = createServer((request, response) => {
    // 被杀掉的 worker 会留下已断开的连接，写入失败不应中断测试进程。
    response.on('error', () => {})
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.once('end', async () => {
      requests += 1
      const body = Buffer.concat(chunks).toString('latin1')
      const page = /filename="page-(\d+)\.jpg"/.exec(body)?.[1]
      try {
        const reply = await responder(page ? Number(page) : null)
        response.writeHead(reply.status, { 'content-type': 'application/json' })
        response.end(JSON.stringify(reply.body))
      } catch {
        response.destroy()
      }
    })
  })
  return {
    async listen() {
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      )
      const address = server.address()
      if (!address || typeof address === 'string') {
        throw new Error('OCR stub address unavailable.')
      }
      return `http://127.0.0.1:${address.port}`
    },
    respond(
      next: (page: number | null) => OcrStubReply | Promise<OcrStubReply>,
    ) {
      responder = next
    },
    requests: () => requests,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
