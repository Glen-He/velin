import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  ResourceSidebarCollapseIcon,
  ResourceSidebarExpandIcon,
} from '../src/icons/custom/resource-sidebar.ts'

test('resource sidebar directions share a filled outline with three rounded corners', () => {
  const expand = renderToStaticMarkup(
    createElement(ResourceSidebarExpandIcon, { 'aria-hidden': true, size: 16 }),
  )
  const collapse = renderToStaticMarkup(
    createElement(ResourceSidebarCollapseIcon, {
      'aria-hidden': true,
      size: 16,
    }),
  )
  const direction = (svg: string) =>
    svg.match(/<path[^>]*d="([^"]*A[^"]*)"[^>]*>/)?.[0]
  assert.ok(direction(expand))
  assert.equal(direction(expand)!.match(/A/g)?.length, 3)
  assert.match(direction(expand)!, /fill="currentColor"/)
  assert.match(direction(collapse)!, /translate\(24 0\) scale\(-1 1\)/)
  assert.equal(
    direction(expand)!.match(/d="([^"]+)"/)?.[1],
    direction(collapse)!.match(/d="([^"]+)"/)?.[1],
  )
  assert.doesNotMatch(expand + collapse, /<title| title=/)
})
