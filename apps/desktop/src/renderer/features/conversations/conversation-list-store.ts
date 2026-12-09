import type { ConversationListPage } from '@velin/contracts/chat'
import type { ChatListRequest } from '@velin/contracts/chat-protocol'
import { errorMessage } from '@velin/contracts/error-copy'
import { truncateText } from '@velin/contracts/policy'

type ListSnapshot = {
  query: string
  search: string
  status: 'idle' | 'loading' | 'loaded' | 'error'
  ids: string[]
  nextCursor: string | null
  loadingMore: boolean
  error: string | null
}

const initialSnapshot: ListSnapshot = {
  query: '',
  search: '',
  status: 'idle',
  ids: [],
  nextCursor: null,
  loadingMore: false,
  error: null,
}

// 查询词、分页和请求代次由同一边界管理；IPC 无取消句柄，失效结果只允许丢弃。
export function createConversationListStore(dependencies: {
  fetchPage: (request: ChatListRequest) => Promise<ConversationListPage>
  onPage: (page: ConversationListPage, append: boolean) => void
}) {
  let snapshot = initialSnapshot
  let accountId: string | null = null
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let failedBefore: string | undefined
  const listeners = new Set<() => void>()
  const update = (next: ListSnapshot) => {
    snapshot = next
    for (const listener of listeners) listener()
  }
  const invalidate = () => {
    generation++
    clearTimeout(timer)
    timer = undefined
  }
  async function request(before?: string) {
    invalidate()
    if (!accountId) return
    const version = generation
    const search = snapshot.search
    failedBefore = undefined
    update({
      ...snapshot,
      status: before ? 'loaded' : 'loading',
      loadingMore: Boolean(before),
      error: null,
    })
    try {
      const page = await dependencies.fetchPage({
        ...(search ? { search } : {}),
        ...(before ? { before } : {}),
      })
      if (generation !== version) return
      dependencies.onPage(page, Boolean(before) || Boolean(search))
      if (generation !== version) return
      update({
        ...snapshot,
        status: 'loaded',
        ids: [
          ...new Set([
            ...(before ? snapshot.ids : []),
            ...page.conversations.map((item) => item.id),
          ]),
        ],
        nextCursor: page.nextCursor,
        loadingMore: false,
        error: null,
      })
    } catch (error) {
      if (generation !== version) return
      failedBefore = before
      update({
        ...snapshot,
        status: 'error',
        loadingMore: false,
        error: errorMessage(error, '读取对话列表失败，请稍后重试。'),
      })
    }
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getSnapshot: () => snapshot,
    getServerSnapshot: () => initialSnapshot,
    setAccount(next: string | null) {
      if (next === accountId) return
      invalidate()
      accountId = next
      failedBefore = undefined
      update(initialSnapshot)
      if (next) void request()
    },
    setSearch(query: string) {
      query = truncateText(query, 100)
      const search = query.trim()
      if (search === snapshot.search) {
        update({ ...snapshot, query })
        return
      }
      invalidate()
      failedBefore = undefined
      update({
        ...initialSnapshot,
        query,
        search,
        status: accountId ? 'loading' : 'idle',
      })
      if (accountId) timer = setTimeout(() => void request(), 200)
    },
    reload() {
      void request()
    },
    retry() {
      if (snapshot.status === 'error' && !snapshot.loadingMore)
        void request(failedBefore)
    },
    loadMore() {
      if (snapshot.loadingMore || !snapshot.nextCursor) return
      if (snapshot.status === 'error' && failedBefore !== undefined) {
        void request(failedBefore)
        return
      }
      if (snapshot.status !== 'loaded') return
      void request(snapshot.nextCursor)
    },
  }
}
