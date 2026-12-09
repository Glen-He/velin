import type { ComponentType, ComponentPropsWithoutRef } from 'react'

// 图标接口只依赖 React/SVG；其他库可在各自的来源模块中适配 size 和 SVG 属性。
export type IconProps = ComponentPropsWithoutRef<'svg'> & { size?: number }
export type IconComponent = ComponentType<IconProps>
