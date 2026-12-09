export type ResourceExpansion = {
  selection: string | null
  belongs: boolean
  path: string
  expanded: boolean
  expandedPages: ReadonlyMap<string, boolean>
}

export function initialResourceExpansion(expanded: boolean): ResourceExpansion {
  return {
    selection: null,
    belongs: false,
    path: '',
    expanded,
    expandedPages: new Map(),
  }
}

// 导航进入该空间时只展开目标路径；离开时保留所有展开选择，不反向折叠。
export function revealResourceSelection(
  previous: ResourceExpansion,
  selection: string | null,
  belongs: boolean,
  ancestors: readonly string[],
): ResourceExpansion {
  const path = ancestors.join('/')
  if (
    previous.selection === selection &&
    previous.belongs === belongs &&
    previous.path === path
  )
    return previous
  if (!belongs) return { ...previous, selection, belongs, path }
  const expandedPages = new Map(previous.expandedPages)
  for (const id of ancestors) expandedPages.set(id, true)
  return { selection, belongs, path, expanded: true, expandedPages }
}

export function toggleResourcePage(
  previous: ResourceExpansion,
  id: string,
): ResourceExpansion {
  const expandedPages = new Map(previous.expandedPages)
  expandedPages.set(id, !expandedPages.get(id))
  return { ...previous, expandedPages }
}
