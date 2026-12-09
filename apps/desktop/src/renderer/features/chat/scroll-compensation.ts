// 在列表前插入消息后，用高度差还原原来的可见位置。
export function preservedScrollTop(
  previous: { scrollHeight: number; scrollTop: number },
  nextScrollHeight: number,
) {
  return Math.max(
    0,
    nextScrollHeight - previous.scrollHeight + previous.scrollTop,
  )
}
