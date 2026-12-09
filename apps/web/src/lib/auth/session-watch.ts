export type SessionWatchFailure = 'session-revoked' | 'session-check-failed'

// 每轮结束后再排下一轮，避免慢数据库累积并发查询；取消后丢弃迟到结果。
export function watchSession(input: {
  check: () => Promise<boolean>
  signal: AbortSignal
  onFailure: (reason: SessionWatchFailure) => void
  intervalMs?: number
  timeoutMs?: number
}) {
  let active = !input.signal.aborted
  let timer: ReturnType<typeof setTimeout> | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  let cancelCheck: (() => void) | undefined

  function stop() {
    active = false
    clearTimeout(timer)
    clearTimeout(deadline)
    cancelCheck?.()
    input.signal.removeEventListener('abort', stop)
  }

  async function check() {
    let failure: SessionWatchFailure | undefined
    try {
      const accepted = await Promise.race([
        input.check(),
        new Promise<boolean>((resolve, reject) => {
          cancelCheck = () => resolve(false)
          deadline = setTimeout(
            () => reject(new Error('Session check timed out.')),
            input.timeoutMs ?? 5_000,
          )
        }),
      ])
      if (!accepted) failure = 'session-revoked'
    } catch {
      // 读取失败时停止处理，而不是把无法验证的会话视为有效。
      failure = 'session-check-failed'
    } finally {
      clearTimeout(deadline)
      cancelCheck = undefined
    }
    if (!active) return
    if (failure) {
      stop()
      input.onFailure(failure)
      return
    }
    timer = setTimeout(() => void check(), input.intervalMs ?? 5_000)
    timer.unref()
  }

  if (active) {
    input.signal.addEventListener('abort', stop, { once: true })
    void check()
  }
  return { stop }
}
