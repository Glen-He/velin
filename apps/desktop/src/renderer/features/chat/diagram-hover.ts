// SVG 的 title 既用于可访问名称，也会触发浏览器气泡。
// 改为 desc 并保留 ID，让 aria-labelledby 的引用继续有效。
export function withoutDiagramHoverTitles(svg: string) {
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml')
  if (
    parsed.doctype ||
    parsed.getElementsByTagName('parsererror').length ||
    parsed.documentElement.localName !== 'svg' ||
    parsed.documentElement.namespaceURI !== 'http://www.w3.org/2000/svg'
  )
    throw new Error('Invalid diagram SVG')
  for (const element of parsed.querySelectorAll('[title]'))
    element.removeAttribute('title')
  for (const title of parsed.querySelectorAll('title')) {
    const description = parsed.createElementNS(
      'http://www.w3.org/2000/svg',
      'desc',
    )
    for (const attribute of title.attributes)
      description.setAttributeNS(
        attribute.namespaceURI,
        attribute.name,
        attribute.value,
      )
    description.textContent = title.textContent
    title.replaceWith(description)
  }
  return new XMLSerializer().serializeToString(parsed.documentElement)
}
