// 只把句首或标点后的明确祈使句视为需要阻塞等待的指令；
// 普通叙述中的“我记得/我想记住”由完成后的后台任务处理。
export function isExplicitMemoryAction(content: string) {
  return /(?:^|[。！？!?；;，,\n]\s*)(?:(?:请|麻烦|务必)\s*)?(?:帮我\s*)?(?:你\s*)?(?:记住|记下|记好|忘记|别再记|不要记|别忘了|不要忘记)|(?:^|[.!?]\s*)(?:please\s+)?(?:remember|forget)\b/im.test(
    content,
  )
}
