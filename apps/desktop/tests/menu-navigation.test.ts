import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nextMenuItemIndex } from '../src/renderer/shared/menu-navigation.ts'

test('menu navigation wraps and handles focus starting on the container', () => {
  assert.equal(nextMenuItemIndex('ArrowDown', -1, 3), 0)
  assert.equal(nextMenuItemIndex('ArrowUp', -1, 3), 2)
  assert.equal(nextMenuItemIndex('ArrowDown', 2, 3), 0)
  assert.equal(nextMenuItemIndex('ArrowUp', 0, 3), 2)
  assert.equal(nextMenuItemIndex('Home', 2, 3), 0)
  assert.equal(nextMenuItemIndex('End', 0, 3), 2)
  assert.equal(nextMenuItemIndex('Enter', 1, 3), null)
  assert.equal(nextMenuItemIndex('ArrowDown', 0, 0), null)
})
