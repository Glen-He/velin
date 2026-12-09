import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareSessionRecency } from '../src/session-order.ts'

test('current session sorts first, then sessions by recent activity', () => {
  const sessions = [
    { id: 'older', isCurrent: false, updatedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'current', isCurrent: true, updatedAt: '2025-01-01T00:00:00.000Z' },
    { id: 'recent', isCurrent: false, updatedAt: '2026-02-01T00:00:00.000Z' },
  ]
  assert.deepEqual(
    [...sessions].sort(compareSessionRecency).map((session) => session.id),
    ['current', 'recent', 'older'],
  )
})
