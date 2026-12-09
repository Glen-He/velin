import assert from 'node:assert/strict'
import { test } from 'node:test'
import { preservedScrollTop } from '../src/renderer/features/chat/scroll-compensation.ts'

test('prepending messages keeps the current content anchored', () => {
  assert.equal(
    preservedScrollTop({ scrollHeight: 1_000, scrollTop: 100 }, 1_600),
    700,
  )
})

test('scroll compensation never produces a negative offset', () => {
  assert.equal(
    preservedScrollTop({ scrollHeight: 1_000, scrollTop: 40 }, 900),
    0,
  )
  assert.equal(preservedScrollTop({ scrollHeight: 0, scrollTop: 0 }, 0), 0)
})
