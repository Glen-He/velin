// 原生对话框内的 Tab 循环策略：容器聚焦时进入首项，首尾之间显式回绕。
// 返回值是目标控件索引；null 表示保留浏览器默认移动。
export function nextTabStop({
  shiftKey,
  activeIndex,
  count,
}: {
  shiftKey: boolean
  activeIndex: number
  count: number
}): number | null {
  if (count <= 0) return null
  if (activeIndex < 0) return shiftKey ? count - 1 : 0
  if (shiftKey && activeIndex === 0) return count - 1
  if (!shiftKey && activeIndex === count - 1) return 0
  return null
}
