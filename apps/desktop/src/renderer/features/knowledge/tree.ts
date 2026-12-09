import type { WorkspaceDocument } from '@velin/contracts/knowledge-workspace'
export function documentPath(
  documents: readonly WorkspaceDocument[],
  id: string | null,
) {
  const byId = new Map(documents.map((document) => [document.id, document]))
  const result: WorkspaceDocument[] = [],
    visited = new Set<string>()
  let current = id
  while (current) {
    if (visited.has(current) || result.length >= 32)
      throw new Error('资料目录结构无效，请重新读取。')
    visited.add(current)
    const document = byId.get(current)
    if (!document) throw new Error('资料目录已变化，请重新读取。')
    result.unshift(document)
    current = document.parentId
  }
  return result
}
