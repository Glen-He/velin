import { chatLimits, chatTimeouts } from '@velin/contracts/policy'
import { errorMessage, UserFacingError } from '@velin/contracts/error-copy'
import { createParser } from 'eventsource-parser'
import type {
  ChatEvent,
  SendMessageRequest,
} from '@velin/contracts/chat-protocol'
import { chatEventSchema } from '@velin/contracts/chat-validation'

type ChatEventEmitter = (event: ChatEvent) => void

type ChatTask = {
  request: SendMessageRequest
  controller: AbortController
  emit: ChatEventEmitter
  stopped: boolean
}

function readErrorMessage(value: unknown, fallback: string) {
  if (
    typeof value === 'object' &&
    value !== null &&
    'message' in value &&
    typeof value.message === 'string' &&
    value.message.length <= 200
  ) {
    return value.message
  }

  return fallback
}

type RuntimeDependencies = {
  endpoint: string
  getCookie: () => string
  onUnauthorized: () => void
  request?: typeof fetch
  timeoutMs?: number
  captureScope?: () => {
    isCurrent: () => boolean
    signal?: AbortSignal
    cookie?: string
  }
}

export class ChatStreamRuntime {
  private readonly tasks = new Map<string, ChatTask>()
  private readonly conversationRequests = new Map<string, string>()
  private readonly lateTitleControllers = new Set<AbortController>()
  private readonly dependencies: RuntimeDependencies

  constructor(dependencies: RuntimeDependencies) {
    this.dependencies = dependencies
  }

  start(request: SendMessageRequest, emit: ChatEventEmitter) {
    if (
      this.tasks.has(request.requestId) ||
      this.conversationRequests.has(request.conversationId)
    )
      return false

    const task: ChatTask = {
      request,
      controller: new AbortController(),
      emit,
      stopped: false,
    }
    this.tasks.set(request.requestId, task)
    this.conversationRequests.set(request.conversationId, request.requestId)
    void this.run(task)
    return true
  }

  stop(requestId: string, conversationId: string) {
    const task = this.tasks.get(requestId)
    if (!task || task.request.conversationId !== conversationId) return false
    task.stopped = true
    task.controller.abort('stopped')
    this.release(task)
    task.emit({ type: 'message-stopped', requestId, conversationId })
    return true
  }

  stopAll() {
    for (const task of [...this.tasks.values()]) {
      this.stop(task.request.requestId, task.request.conversationId)
    }
    for (const controller of [...this.lateTitleControllers]) {
      controller.abort('stopped')
    }
    this.lateTitleControllers.clear()
  }

  private release(task: ChatTask) {
    const { request } = task
    if (this.tasks.get(request.requestId) !== task) return
    this.tasks.delete(request.requestId)
    if (
      this.conversationRequests.get(request.conversationId) ===
      request.requestId
    )
      this.conversationRequests.delete(request.conversationId)
  }

  private async run(task: ChatTask) {
    const { request, emit, controller } = task
    let terminal = false
    const scope = this.dependencies.captureScope?.()
    const idleTimeoutMs =
      this.dependencies.timeoutMs ?? chatTimeouts.transportMs
    // 按分片空闲时间重置超时，既能及时中断静默断连，又不会误杀持续输出的超长推理回复。
    let timeout = setTimeout(() => controller.abort('timeout'), idleTimeoutMs)
    const refreshTimeout = () => {
      clearTimeout(timeout)
      timeout = setTimeout(() => controller.abort('timeout'), idleTimeoutMs)
    }
    // 兜底硬上限（30 分钟），防止异常慢滴响应无限占用资源。
    const hardDeadline = setTimeout(
      () => controller.abort('timeout'),
      Math.max(idleTimeoutMs, 30 * 60_000),
    )

    try {
      const response = await (this.dependencies.request ?? fetch)(
        this.dependencies.endpoint,
        {
          method: 'POST',
          redirect: 'error',
          credentials: 'omit',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            Cookie: scope?.cookie ?? this.dependencies.getCookie(),
          },
          body: JSON.stringify({
            ...request,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          }),
          signal: scope?.signal
            ? AbortSignal.any([scope.signal, controller.signal])
            : controller.signal,
        },
      )

      if (task.stopped || (scope && !scope.isCurrent())) {
        await response.body?.cancel()
        return
      }
      if (!response.ok) {
        const body: unknown = await response.json().catch(() => null)
        if (task.stopped) return
        if (response.status === 401 && (!scope || scope.isCurrent()))
          this.dependencies.onUnauthorized()
        throw new UserFacingError(
          readErrorMessage(body, '发送消息失败，请稍后重试。'),
        )
      }

      if (
        !response.body ||
        !response.headers.get('content-type')?.startsWith('text/event-stream')
      ) {
        await response.body?.cancel().catch(() => {})
        throw new UserFacingError('模型服务返回了无效的流式响应。')
      }

      let messageId: string | null = null
      // 只有服务端明确标记标题仍在生成时，才在终态后继续读取补发事件。
      let readingLateTitle = false
      const decoder = new TextDecoder()
      const parser = createParser({
        maxBufferSize: chatLimits.streamBufferCharacters,
        onEvent: (message) => {
          if (
            message.event !== 'chat' ||
            task.stopped ||
            (scope && !scope.isCurrent())
          )
            return
          let value: unknown
          try {
            value = JSON.parse(message.data)
          } catch {
            return
          }
          const parsed = chatEventSchema.safeParse(value)
          const event = parsed.success ? parsed.data : null
          if (
            !event ||
            event.requestId !== request.requestId ||
            event.conversationId !== request.conversationId
          )
            return
          // 终态已经释放请求；只允许补发的会话标题继续到达，其他迟到事件一律丢弃。
          if (terminal && event.type !== 'conversation-title') return

          if ('messageId' in event && event.messageId) {
            if (messageId && messageId !== event.messageId) return
            if (
              [
                'text-delta',
                'reasoning-delta',
                'context-ready',
                'message-complete',
              ].includes(event.type) &&
              !messageId
            )
              return
            messageId = event.messageId
          }
          if (
            event.type === 'message-complete' ||
            event.type === 'error' ||
            event.type === 'message-stopped'
          ) {
            terminal = true
            if (event.type === 'message-complete' && event.titlePending) {
              readingLateTitle = true
              this.lateTitleControllers.add(controller)
            }
            this.release(task)
          }
          if (event.type === 'conversation-title') {
            readingLateTitle = false
            this.lateTitleControllers.delete(controller)
          }
          emit(
            event.type === 'error'
              ? {
                  ...event,
                  message: errorMessage(event, '生成回复失败，请稍后重试。'),
                }
              : event,
          )
          if (
            event.type === 'error' &&
            event.code === 'SESSION_EXPIRED' &&
            !task.stopped &&
            (!scope || scope.isCurrent())
          ) {
            this.dependencies.onUnauthorized()
          }
        },
      })

      for await (const chunk of response.body) {
        refreshTimeout()
        parser.feed(decoder.decode(chunk, { stream: true }))
        if (terminal && !readingLateTitle) break
      }
      parser.feed(decoder.decode())
      parser.reset({ consume: true })

      if (!terminal && !task.stopped) {
        throw new UserFacingError('模型服务连接提前中断，请重试。')
      }
    } catch (error) {
      if (!task.stopped && !terminal && (!scope || scope.isCurrent())) {
        this.release(task)
        emit({
          type: 'error',
          requestId: request.requestId,
          conversationId: request.conversationId,
          message:
            controller.signal.reason === 'timeout'
              ? '生成超时，请重试。'
              : errorMessage(error, '发送消息失败，请稍后重试。'),
        })
      }
    } finally {
      clearTimeout(timeout)
      clearTimeout(hardDeadline)
      this.lateTitleControllers.delete(controller)
      this.release(task)
    }
  }
}
