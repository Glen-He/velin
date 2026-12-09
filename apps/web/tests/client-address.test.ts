import assert from 'node:assert/strict'
import { test } from 'node:test'
import { trustedClientAddress } from '../src/lib/http/client-address'

test('untrusted peers cannot choose the authentication rate-limit address', () => {
  assert.equal(
    trustedClientAddress('203.0.113.77', '198.51.100.88', ['127.0.0.1']),
    '203.0.113.77',
  )
  assert.equal(
    trustedClientAddress('::ffff:127.0.0.1', '198.51.100.88, 203.0.113.78', [
      '127.0.0.1',
    ]),
    '203.0.113.78',
  )
  // 攻击者在请求头左侧注入非法值时，仍取受信任代理追加在右侧的真实客户端 IP。
  assert.equal(
    trustedClientAddress('127.0.0.1', 'malformed, 198.51.100.88', [
      '127.0.0.1',
    ]),
    '198.51.100.88',
  )
  // 最右侧本身非法时回退到直接连接方，不向左侧不可信段穿透。
  assert.equal(
    trustedClientAddress('127.0.0.1', '198.51.100.88, malformed', [
      '127.0.0.1',
    ]),
    '127.0.0.1',
  )
  // 多级受信任代理应从右向左跳过中间代理 IP，定位真实客户端。
  assert.equal(
    trustedClientAddress('127.0.0.1', '203.0.113.78, 10.0.0.2', [
      '127.0.0.1',
      '10.0.0.2',
    ]),
    '203.0.113.78',
  )
  assert.equal(
    trustedClientAddress(undefined, '198.51.100.88', ['127.0.0.1']),
    null,
  )
})
