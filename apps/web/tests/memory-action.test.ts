import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isExplicitMemoryAction } from '../src/lib/chat/memory-action'

test('only imperative memory commands block the reply path', () => {
  for (const content of [
    '记住我喜欢简洁的回答。',
    '请帮我记住这个项目的代号。',
    '你记住：以后都用中文。',
    '第一点。忘记之前的偏好。',
    '别忘了我的时区。',
    'Please remember that I prefer concise answers.',
    'Forget my previous preference.',
  ]) {
    assert.equal(isExplicitMemoryAction(content), true, content)
  }

  for (const content of [
    '我记得上次讨论过这个方案。',
    '我想记住这个思路，但先继续阅读。',
    '你能记住这么多细节吗？',
    '这段代码里有一个 remember 变量。',
    'I remember discussing this last week.',
    'The forget operation was mentioned in the docs.',
  ]) {
    assert.equal(isExplicitMemoryAction(content), false, content)
  }
})
