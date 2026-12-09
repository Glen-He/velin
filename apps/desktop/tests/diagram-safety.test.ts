import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isSafeDiagramSvg } from '../src/renderer/features/chat/diagram-safety.ts'

test('normal Mermaid SVG passes the post-render safety check', () => {
  assert.equal(
    isSafeDiagramSvg(
      '<svg xmlns="http://www.w3.org/2000/svg"><g><path d="M0 0"/><text>开始</text></g></svg>',
    ),
    true,
  )
  assert.equal(
    isSafeDiagramSvg('<svg><style>.node{fill:#fff}</style></svg>'),
    true,
  )
})

test('scriptable SVG content is rejected before innerHTML injection', () => {
  for (const svg of [
    '<svg><script>alert(1)</script></svg>',
    '<svg><foreignObject><div>label</div></foreignObject></svg>',
    '<svg><iframe src="https://example.test"/></svg>',
    '<svg><object data="https://example.test"/></svg>',
    '<svg><embed src="https://example.test"/></svg>',
    '<svg onload="alert(1)"></svg>',
    '<svg><a href="javascript:alert(1)">x</a></svg>',
  ]) {
    assert.equal(isSafeDiagramSvg(svg), false, svg)
  }
})
