import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nextTabStop } from '../src/focus-trap.ts'

test('Tab from the dialog container enters the edge control', () => {
  assert.equal(nextTabStop({ shiftKey: false, activeIndex: -1, count: 3 }), 0)
  assert.equal(nextTabStop({ shiftKey: true, activeIndex: -1, count: 3 }), 2)
})

test('Tab wraps between the first and last controls', () => {
  assert.equal(nextTabStop({ shiftKey: false, activeIndex: 2, count: 3 }), 0)
  assert.equal(nextTabStop({ shiftKey: true, activeIndex: 0, count: 3 }), 2)
  assert.equal(nextTabStop({ shiftKey: false, activeIndex: 1, count: 3 }), null)
  assert.equal(nextTabStop({ shiftKey: true, activeIndex: 1, count: 3 }), null)
})

test('an empty dialog keeps native behavior instead of consuming Tab', () => {
  assert.equal(
    nextTabStop({ shiftKey: false, activeIndex: -1, count: 0 }),
    null,
  )
  assert.equal(nextTabStop({ shiftKey: true, activeIndex: -1, count: 0 }), null)
})
