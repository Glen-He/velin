// Mermaid strict 模式已经做了一层清理；这里再做一次拒绝式检查，
// 不让明显可执行的 SVG 进入 dangerouslySetInnerHTML。CSP 仍是最终防线。
const unsafeSvgPattern =
  /<script|<foreignObject|<iframe|<object|<embed|\son[a-z]+\s*=|javascript:/i

export function isSafeDiagramSvg(svg: string) {
  return !unsafeSvgPattern.test(svg)
}
