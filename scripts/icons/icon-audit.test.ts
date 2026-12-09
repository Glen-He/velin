import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  auditIcons,
  generateIconModules,
  generateIconCatalog,
  inspectIconFile,
} from './icon-audit.js'
import type {
  IconDefinition,
  IconSource,
} from '../../packages/ui/src/icons/catalog.js'

const sources: readonly IconSource[] = [
  {
    id: 'example',
    name: 'Example',
    kind: 'library',
    packageName: 'example-icons',
    adapter: 'providers/example.ts',
    license: 'MIT',
    generated: true,
  },
]
const icons: readonly IconDefinition[] = [
  { name: 'CloseIcon', sourceId: 'example', symbol: 'X', purpose: '关闭' },
]

test('icon discovery parses TypeScript imports, aliases and JSX rather than comments or string samples', () => {
  const result = inspectIconFile({
    path: 'apps/web/src/Test.tsx',
    content: `
    // import { WrongIcon } from 'ignored'
    import { CloseIcon as Dismiss, type IconComponent } from '@velin/ui/icons/index.ts'
    import type { IconProps } from '@velin/ui/icons/index.ts'
    const sample = '<svg />'
    export const Item = () => <Dismiss aria-label="关闭" />
  `,
  })
  assert.deepEqual(
    result.imports.map((item) => [item.names, item.typeOnly]),
    [
      [['CloseIcon'], false],
      [['IconProps'], true],
    ],
  )
  assert.equal(result.inlineSvg, false)
  assert.equal(
    inspectIconFile({
      path: 'shape.tsx',
      content: 'export const Shape = () => <svg><path /></svg>',
    }).inlineSvg,
    true,
  )
})

test('audit rejects unregistered choices and direct icon library imports including re-exports', () => {
  for (const content of [
    "import { X } from 'example-icons'",
    "export { X } from 'example-icons'",
    "import type { Icon } from 'example-icons'",
    "import { IconX } from '@tabler/icons-react'",
    "import { X } from '@velin/ui/icons/providers/lucide.ts'",
    "import { Sidebar } from '@velin/ui/icons/custom/sidebar.tsx'",
    "import { MissingIcon } from '@velin/ui/icons/index.ts'",
    "import * as Icons from '@velin/ui/icons/index.ts'",
    "export * from '@velin/ui/icons/index.ts'",
    'export const Hidden = () => <svg />',
  ])
    assert.throws(
      () =>
        auditIcons(
          [{ path: 'apps/web/src/Test.tsx', content }],
          sources,
          icons,
        ),
      /shared semantic|Unregistered|named icon/,
    )
})

test('new provider identifiers and custom implementations work without changing the component boundary', () => {
  const extended: IconSource[] = [
    ...sources,
    {
      id: 'another-vendor',
      name: 'Vendor',
      kind: 'library',
      packageName: 'another-svg-kit',
      adapter: 'providers/vendor.tsx',
      license: 'MIT',
    },
    { id: 'own', name: 'Own', kind: 'custom', license: 'project' },
  ]
  const additional: IconDefinition[] = [
    ...icons,
    {
      name: 'SearchIcon',
      sourceId: 'another-vendor',
      symbol: 'Search',
      purpose: '搜索',
    },
    {
      name: 'SidebarIcon',
      sourceId: 'own',
      symbol: 'Sidebar',
      implementation: 'custom/sidebar.tsx',
      purpose: '侧栏',
    },
  ]
  const usage = auditIcons(
    [
      {
        path: 'apps/web/src/Test.tsx',
        content:
          "import { CloseIcon, SearchIcon, SidebarIcon } from '@velin/ui/icons/index.ts'",
      },
      {
        path: 'packages/ui/src/icons/providers/vendor.tsx',
        content: "import { Search } from 'another-svg-kit'; export { Search }",
      },
      {
        path: 'packages/ui/src/icons/custom/sidebar.tsx',
        content: 'export const Sidebar = () => <svg />',
      },
    ],
    extended,
    additional,
  )
  assert.deepEqual([...usage.get('SearchIcon')!], ['apps/web/src/Test.tsx'])
  const generated = generateIconModules(extended, additional)
  assert.match(
    generated.get('packages/ui/src/icons/index.ts')!,
    /Search as SearchIcon.*providers\/vendor.tsx/,
  )
  assert.equal(
    generated.has('packages/ui/src/icons/providers/vendor.tsx'),
    false,
  )
  assert.doesNotMatch(
    generated.get('packages/ui/src/icons/index.ts')!,
    /export \*|import\(/,
  )
})

test('duplicate roles, invalid source references and unused active records cannot silently enter the catalog', () => {
  const file = {
    path: 'apps/web/src/Test.tsx',
    content: "import { CloseIcon } from '@velin/ui/icons/index.ts'",
  }
  assert.throws(
    () => auditIcons([file], sources, [...icons, ...icons]),
    /Duplicate semantic/,
  )
  assert.throws(
    () => auditIcons([file], sources, [{ ...icons[0]!, sourceId: 'missing' }]),
    /Unknown icon source/,
  )
  assert.throws(() => auditIcons([], sources, icons), /Unused active icon/)
  assert.throws(
    () =>
      auditIcons([file], sources, [
        { ...icons[0]!, implementation: '../escape.tsx' },
      ]),
    /Invalid icon implementation/,
  )
})

test('non-icon visualization SVG requires explicit classification and history remains separate from runtime exports', () => {
  const files = [
    {
      path: 'apps/web/src/Test.tsx',
      content: "import { CloseIcon } from '@velin/ui/icons/index.ts'",
    },
    {
      path: 'apps/web/src/Chart.tsx',
      content:
        '// icon-catalog: visualization\nexport const Chart=()=> <svg role="img" />',
    },
  ]
  const usage = auditIcons(files, sources, icons)
  const retired = [
    {
      name: 'OldCloseIcon',
      sourceId: 'example',
      symbol: 'OldX',
      purpose: '旧关闭',
      retired: true,
      replacement: 'CloseIcon',
    },
  ]
  const document = generateIconCatalog(
    sources,
    icons,
    retired,
    usage,
    new Map([['example-icons', '1.0.0']]),
    [],
  )
  assert.match(document, /example-icons 1.0.0/)
  assert.match(document, /apps\/web\/src\/Test.tsx/)
  assert.match(document, /OldX/)
  assert.doesNotMatch(
    generateIconModules(sources, icons).get('packages/ui/src/icons/index.ts')!,
    /OldClose/,
  )
})
