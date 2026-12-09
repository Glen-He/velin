import 'server-only'
import { createHash } from 'node:crypto'

import { chatTimeouts } from '@velin/contracts/policy'
import { defaultChatModel } from '@velin/contracts/chat'
import OpenAI from 'openai'
import { config } from '../config'

export const chatModel = defaultChatModel

// 支持 DeepSeek 及任意兼容 OpenAI Responses 协议的企业模型网关（通过 CHAT_API_BASE_URL / CHAT_API_KEY 配置）。
export const chatClient = config.chat.apiKey
  ? new OpenAI({
      apiKey: config.chat.apiKey,
      baseURL: config.chat.apiBaseUrl,
      maxRetries: 0,
      timeout: chatTimeouts.generationMs,
    })
  : null

export const deepseek = chatClient

export function providerUserId(userId: string) {
  return createHash('sha256').update('velin:').update(userId).digest('hex')
}
