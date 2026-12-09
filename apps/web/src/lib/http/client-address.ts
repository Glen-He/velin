import { isIP } from 'node:net'
export const clientAddressHeader = 'x-velin-client-address'

function normalizeIp(value: string) {
  const trimmed = value.trim()
  if (!trimmed || !isIP(trimmed)) return null
  return trimmed.startsWith('::ffff:') && isIP(trimmed.slice(7)) === 4
    ? trimmed.slice(7)
    : trimmed
}

// 只有实际 socket 证明直接连接方，代理地址只在该连接方被明确信任时采用。
// 从右向左跳过受信任代理链，取最右侧第一个非代理合法 IP，防止多跳代理退化或左侧伪造干扰。
export function trustedClientAddress(
  address: string | undefined,
  forwarded: string | string[] | undefined,
  trustedPeers: readonly string[],
) {
  const peer = address ? normalizeIp(address) : null
  if (!peer) return null
  if (!trustedPeers.includes(peer) || typeof forwarded !== 'string') return peer
  const chain = forwarded.split(',')
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const candidate = normalizeIp(chain[index] ?? '')
    if (!candidate) return peer
    if (!trustedPeers.includes(candidate)) return candidate
  }
  return peer
}
