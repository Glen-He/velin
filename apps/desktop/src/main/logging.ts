// 终端关闭或父进程回收管道后，写入 stdout/stderr 会同步抛 EPIPE。
// 日志写不出去不应中断 Main，因此只吞掉这一种错误，其余仍交给默认处理。
export function installLogStreamGuards() {
  for (const stream of [process.stdout, process.stderr])
    stream.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE') throw error
    })
}

// Main 只记录固定事件和分类，不输出原始异常、URL、Cookie 或请求参数。
export function logIpcFailure(channel: string, name: string) {
  console.error(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'error',
      event: 'ipc.failed',
      message: 'IPC operation failed',
      channel,
      error: { name },
    }),
  )
}
