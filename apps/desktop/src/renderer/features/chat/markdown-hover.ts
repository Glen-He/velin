import { isRecord } from '@velin/contracts/value'

// 在现有 rehype 渲染链末端去掉原生提示，包括公式错误回退生成的 title。
// 保留正文、链接、MathML 与可访问名称，不改变上游清理和链接授权规则。
export function rehypeWithoutHoverTitles() {
  return (tree: unknown) => {
    const nodes = [tree]
    while (nodes.length) {
      const node = nodes.pop()
      if (!isRecord(node)) continue
      if (isRecord(node.properties)) delete node.properties.title
      if (Array.isArray(node.children)) nodes.push(...node.children)
    }
  }
}
