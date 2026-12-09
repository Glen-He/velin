// 登录设备列表的统一顺序：当前设备置顶，其余按最近活跃时间倒序。
export function compareSessionRecency(
  left: { isCurrent: boolean; updatedAt: string },
  right: { isCurrent: boolean; updatedAt: string },
) {
  if (left.isCurrent !== right.isCurrent) return left.isCurrent ? -1 : 1
  return (
    new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime()
  )
}
