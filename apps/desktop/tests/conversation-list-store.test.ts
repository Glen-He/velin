import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { test } from 'node:test'
import type { ConversationListPage } from '@velin/contracts/chat'
import type { ChatListRequest } from '@velin/contracts/chat-protocol'
import { createConversationListStore } from '../src/renderer/features/conversations/conversation-list-store.ts'

function page(
  ids: string[],
  nextCursor: string | null = null,
): ConversationListPage {
  return {
    conversations: ids.map((id) => ({
      id,
      title: '不含查询词的标题',
      model: 'deepseek-flash',
      createdAt: 1,
      updatedAt: 2,
    })),
    nextCursor,
  }
}
function fixture() {
  const requests: Array<{
    input: ChatListRequest
    resolve: (page: ConversationListPage) => void
    reject: (error: Error) => void
  }> = []
  const hydrated: Array<{ ids: string[]; append: boolean }> = []
  const store = createConversationListStore({
    fetchPage: (input) =>
      new Promise((resolve, reject) =>
        requests.push({ input, resolve, reject }),
      ),
    onPage: (result, append) =>
      hydrated.push({
        ids: result.conversations.map((item) => item.id),
        append,
      }),
  })
  return { store, requests, hydrated }
}

test('typing immediately invalidates older responses and debounces the latest query', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { store, requests, hydrated } = fixture()
  store.setAccount('A')
  store.setSearch('first')
  store.setSearch(' 正文关键字 ')
  requests[0].resolve(page(['outdated']))
  await flush()
  assert.deepEqual(hydrated, [])
  assert.equal(requests.length, 1)
  t.mock.timers.tick(200)
  assert.deepEqual(requests[1].input, { search: '正文关键字' })
  requests[1].resolve(page(['body-match']))
  await flush()
  assert.deepEqual(store.getSnapshot().ids, ['body-match'])
  assert.equal(store.getSnapshot().query, ' 正文关键字 ')
  assert.deepEqual(hydrated, [{ ids: ['body-match'], append: true }])
  store.setAccount(null)
})

test('out-of-order query success and failure cannot replace a newer result', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { store, requests } = fixture()
  store.setAccount('A')
  requests[0].resolve(page(['initial']))
  await flush()
  store.setSearch('old')
  t.mock.timers.tick(200)
  store.setSearch('new')
  t.mock.timers.tick(200)
  requests[2].resolve(page(['new']))
  await flush()
  requests[1].reject(new Error('Late failure'))
  await flush()
  assert.deepEqual(store.getSnapshot().ids, ['new'])
  assert.equal(store.getSnapshot().error, null)
  store.setAccount(null)
})

test('failed pagination keeps prior pages and retries the same cursor once', async () => {
  const { store, requests } = fixture()
  store.setAccount('A')
  requests[0].resolve(page(['a', 'b'], '200'))
  await flush()
  store.loadMore()
  store.loadMore()
  assert.equal(requests.length, 2)
  requests[1].reject(new Error('Network unavailable'))
  await flush()
  assert.deepEqual(store.getSnapshot().ids, ['a', 'b'])
  assert.equal(store.getSnapshot().nextCursor, '200')
  assert.equal(store.getSnapshot().status, 'error')
  store.retry()
  store.retry()
  assert.equal(requests.length, 3)
  assert.deepEqual(requests[2].input, { before: '200' })
  requests[2].resolve(page(['b', 'c']))
  await flush()
  assert.deepEqual(store.getSnapshot().ids, ['a', 'b', 'c'])
  assert.equal(store.getSnapshot().nextCursor, null)
  assert.equal(store.getSnapshot().status, 'loaded')
  store.setAccount(null)
})

test('logout and account reuse discard old results and cancel pending searches', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { store, requests, hydrated } = fixture()
  store.setAccount('A')
  store.setSearch('private')
  store.setAccount(null)
  t.mock.timers.tick(200)
  assert.equal(requests.length, 1)
  store.setAccount('A')
  requests[0].resolve(page(['old-session']))
  requests[1].resolve(page(['new-session']))
  await flush()
  assert.deepEqual(
    hydrated.map((item) => item.ids),
    [['new-session']],
  )
  assert.equal(store.getSnapshot().query, '')
  store.setAccount('B')
  assert.deepEqual(store.getSnapshot().ids, [])
  requests[2].resolve(page(['B']))
  await flush()
  assert.deepEqual(store.getSnapshot().ids, ['B'])
  store.setAccount(null)
})

test('refresh preserves the current query and search limits do not split emoji', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { store, requests } = fixture()
  store.setAccount('A')
  store.setSearch('a'.repeat(99) + '😀')
  assert.equal(store.getSnapshot().query, 'a'.repeat(99))
  t.mock.timers.tick(200)
  requests[1].resolve(page(['match']))
  await flush()
  store.reload()
  assert.equal(requests[2].input.search, 'a'.repeat(99))
  requests[2].resolve(page(['refreshed']))
  await flush()
  assert.deepEqual(store.getSnapshot().ids, ['refreshed'])
  store.setAccount(null)
})
