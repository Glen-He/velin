// 菜单键盘导航的纯索引转换；-1 表示焦点还在菜单容器上。
export function nextMenuItemIndex(
  key: string,
  current: number,
  length: number,
) {
  if (length <= 0) return null
  if (key === 'ArrowDown') return current < 0 ? 0 : (current + 1) % length
  if (key === 'ArrowUp')
    return current < 0 ? length - 1 : (current - 1 + length) % length
  if (key === 'Home') return 0
  if (key === 'End') return length - 1
  return null
}
