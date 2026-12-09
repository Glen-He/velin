import {
  knowledgeAssetIdFromSource,
  type KnowledgeAssetKind,
} from '@velin/contracts/knowledge-asset'

function placeholder(text: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="480" viewBox="0 0 1200 480"><rect width="1200" height="480" rx="12" fill="rgba(128,128,128,0.08)"/><text x="600" y="244" text-anchor="middle" font-family="sans-serif" font-size="30" fill="#8b8f98">${text}</text></svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

const externalPlaceholder = placeholder('外部图片不会自动加载')
const failedPlaceholder = placeholder('页面附件加载失败')

export function createPageAssetResolver(
  accountId: string,
  onError: (error: unknown) => void,
) {
  const resolved = new Map<string, string>()
  const loading = new Map<string, Promise<string>>()
  const objectUrls = new Set<string>()
  let disposed = false

  async function load(src: string, assetId: string) {
    try {
      const data = await window.velin.knowledge.readAsset(accountId, assetId)
      if (disposed) return failedPlaceholder
      const url = URL.createObjectURL(
        new Blob([data.bytes], { type: data.mimeType }),
      )
      objectUrls.add(url)
      resolved.set(src, url)
      return url
    } catch (error) {
      onError(error)
      resolved.set(src, failedPlaceholder)
      return failedPlaceholder
    } finally {
      loading.delete(src)
    }
  }

  return {
    resolve(src: string): string | Promise<string> {
      const cached = resolved.get(src)
      if (cached) return cached
      if (!src) return ''
      const assetId = knowledgeAssetIdFromSource(src)
      if (!assetId)
        return /^(https?:|data:|blob:)/i.test(src) ? externalPlaceholder : src
      const pending = loading.get(src)
      if (pending) return pending
      if (disposed) return failedPlaceholder
      const task = load(src, assetId)
      loading.set(src, task)
      return task
    },
    dispose() {
      disposed = true
      for (const url of objectUrls) URL.revokeObjectURL(url)
      objectUrls.clear()
      resolved.clear()
      loading.clear()
    },
  }
}

export async function uploadPageAsset(
  accountId: string,
  input: {
    baseId: string
    documentId: string
    kind: KnowledgeAssetKind
    file: File
  },
) {
  return window.velin.knowledge.uploadAsset(accountId, input)
}
