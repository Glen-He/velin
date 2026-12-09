'use client'

import './truncated-text.css'

type TruncatedTextProps = {
  children: string
  className?: string
}

// CSS 只省略视觉展示，完整文字保留在 DOM，不生成原生悬停提示。
export function TruncatedText({
  children,
  className = '',
}: TruncatedTextProps) {
  return (
    <span className={`truncated-text ${className}`.trim()}>{children}</span>
  )
}
