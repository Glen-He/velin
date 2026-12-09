import { createLucideIcon } from 'lucide-react'

// 三个顶点使用相切圆弧；16px 实际尺寸仍保留可见倒角，不依靠描边的 linejoin。
const roundedDirection =
  'M4 12.372A1.1 1.1 0 0 1 5.811 11.532L9.508 14.66A1.1 1.1 0 0 1 9.508 16.34L5.811 19.468A1.1 1.1 0 0 1 4 18.628Z'

export const ResourceSidebarExpandIcon = /* @__PURE__ */ createLucideIcon(
  'ResourceSidebarExpand',
  [
    ['path', { d: 'M4 5h16', key: 'top' }],
    ['path', { d: 'M14 12h6M14 19h6', key: 'rows' }],
    [
      'path',
      {
        d: roundedDirection,
        fill: 'currentColor',
        strokeWidth: 0,
        key: 'direction',
      },
    ],
  ],
)

export const ResourceSidebarCollapseIcon = /* @__PURE__ */ createLucideIcon(
  'ResourceSidebarCollapse',
  [
    ['path', { d: 'M4 5h16', key: 'top' }],
    ['path', { d: 'M4 12h6M4 19h6', key: 'rows' }],
    [
      'path',
      {
        d: roundedDirection,
        transform: 'translate(24 0) scale(-1 1)',
        fill: 'currentColor',
        strokeWidth: 0,
        key: 'direction',
      },
    ],
  ],
)
