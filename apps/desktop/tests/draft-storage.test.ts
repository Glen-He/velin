import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  chatDraftStorageKey,
  readChatDraft,
  storeChatDraft,
  pruneChatDrafts,
} from '../src/renderer/features/chat/draft-storage.ts'

test('draft persistence preserves Unicode, account isolation and retention', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const values: Record<string, string> = {}
  Object.defineProperties(values, {
    getItem: { value: (key: string) => values[key] ?? null },
    setItem: {
      value: (key: string, value: string) => {
        values[key] = value
      },
    },
    removeItem: {
      value: (key: string) => {
        delete values[key]
      },
    },
  })
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: values },
  })
  try {
    const key = chatDraftStorageKey('A', 'conversation')!
    storeChatDraft(key, 'a'.repeat(65535) + '😀')
    assert.equal(readChatDraft(key), 'a'.repeat(65535))
    assert.equal(readChatDraft(chatDraftStorageKey('B', 'conversation')), '')
    assert.equal(chatDraftStorageKey(null), null)
    storeChatDraft(key, '')
    assert.equal(values[key], undefined)
    values[key] = JSON.stringify({
      text: 'expired',
      updatedAt: Date.now() - 86400001,
    })
    assert.equal(readChatDraft(key), '')
    assert.equal(values[key], undefined)
    for (let index = 0; index < 101; index++)
      values[chatDraftStorageKey('A', String(index))!] = JSON.stringify({
        text: 'draft',
        updatedAt: Date.now() - 1000 + index,
      })
    pruneChatDrafts()
    assert.equal(Object.keys(values).length, 100)
    assert.equal(values[chatDraftStorageKey('A', '0')!], undefined)
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'window', descriptor)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})
