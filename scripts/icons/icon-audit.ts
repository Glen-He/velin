import { parse } from '@babel/parser'
import { posix } from 'node:path'
import type {
  IconDefinition,
  IconSource,
} from '../../packages/ui/src/icons/catalog.js'

export type IconFile = { path: string; content: string }
export type IconImport = {
  source: string
  names: string[]
  locals: string[]
  typeOnly: boolean
  named: boolean
}
export const iconRoot = 'packages/ui/src/icons/'
export const iconStylesheet = 'packages/ui/src/icons.css'
const gateway = `${iconRoot}index`
// 线宽与填充只由共享图标样式和尺寸档决定，调用点不得自带描边属性。
const forbiddenIconProps = new Set([
  'strokeWidth',
  'stroke',
  'fill',
  'strokeLinecap',
  'strokeLinejoin',
  'strokeDasharray',
])
const strokeTokens = new Set([
  'var(--icon-stroke)',
  'var(--icon-stroke-tiny)',
  'var(--icon-stroke-micro)',
  'var(--icon-stroke-compact)',
  'var(--icon-stroke-medium)',
  'var(--icon-stroke-display)',
  'var(--icon-stroke-emphasis)',
])
const sharedStrokeTokens = new Set([
  ...strokeTokens,
  'var(--icon-stroke-dense)',
])
const iconSelectorPattern = /icon|chevron|spinner|arrow|checkmark/i

// 只认图标角色：独立的 svg 元素选择器，或类名明确表达图标/箭头/加载含义的规则。
function selectorTargetsIcons(selector: string) {
  if (/(?:^|[\s,>+~])svg(?:[\s,>+~.#[:]|$)/.test(selector)) return true
  const classes = [...selector.matchAll(/\.([\w-]+)/g)].map((match) => match[1])
  return classes.some((name) => iconSelectorPattern.test(name))
}

export function inspectIconFile(file: IconFile) {
  const ast = parse(file.content, {
    sourceType: 'unambiguous',
    plugins: ['typescript', 'jsx'],
  })
  const imports: IconImport[] = []
  for (const statement of ast.program.body) {
    if (statement.type === 'ImportDeclaration') {
      const names: string[] = []
      const locals: string[] = []
      for (const specifier of statement.specifiers) {
        if (
          specifier.type === 'ImportSpecifier' &&
          specifier.importKind !== 'type'
        ) {
          names.push(
            specifier.imported.type === 'Identifier'
              ? specifier.imported.name
              : specifier.imported.value,
          )
          locals.push(specifier.local.name)
        }
      }
      imports.push({
        source: statement.source.value,
        names,
        locals,
        typeOnly: statement.importKind === 'type',
        named: statement.specifiers.every(
          (specifier) => specifier.type === 'ImportSpecifier',
        ),
      })
    } else if (
      statement.type === 'ExportNamedDeclaration' &&
      statement.source
    ) {
      imports.push({
        source: statement.source.value,
        names: statement.specifiers.flatMap((specifier) =>
          specifier.type === 'ExportSpecifier' &&
          specifier.exportKind !== 'type'
            ? [specifier.local.name]
            : [],
        ),
        locals: [],
        typeOnly: statement.exportKind === 'type',
        named: true,
      })
    } else if (statement.type === 'ExportAllDeclaration') {
      imports.push({
        source: statement.source.value,
        names: [],
        locals: [],
        typeOnly: statement.exportKind === 'type',
        named: false,
      })
    }
  }
  const iconLocals = new Set(
    imports
      .filter((item) => !item.typeOnly && isGateway(file.path, item.source))
      .flatMap((item) => item.locals),
  )
  let inlineSvg = false
  const iconPropViolations: string[] = []
  function visit(value: unknown) {
    if (Array.isArray(value)) {
      for (const child of value) visit(child)
      return
    }
    if (!value || typeof value !== 'object') return
    const record = value as Record<string, unknown>
    if (
      record.type === 'JSXOpeningElement' &&
      record.name &&
      typeof record.name === 'object'
    ) {
      const name = record.name as Record<string, unknown>
      if (name.type === 'JSXIdentifier') {
        if (name.name === 'svg') inlineSvg = true
        if (iconLocals.has(name.name as string)) {
          for (const attribute of (record.attributes as unknown[]) ?? []) {
            const attributeRecord = attribute as Record<string, unknown>
            if (attributeRecord.type !== 'JSXAttribute') continue
            const attributeName = attributeRecord.name as Record<string, unknown>
            if (
              attributeName?.type === 'JSXIdentifier' &&
              forbiddenIconProps.has(attributeName.name as string)
            )
              iconPropViolations.push(`${name.name}:${attributeName.name}`)
          }
        }
      }
    }
    for (const [key, child] of Object.entries(record))
      if (!['loc', 'start', 'end', 'comments', 'tokens'].includes(key))
        visit(child)
  }
  visit(ast.program)
  const visualization =
    ast.comments?.some(
      (comment) => comment.value.trim() === 'icon-catalog: visualization',
    ) ?? false
  return { imports, inlineSvg, visualization, iconPropViolations }
}

function isGateway(file: string, source: string) {
  if (source === '@velin/ui/icons/index.ts') return true
  return (
    source.startsWith('.') &&
    posix
      .normalize(posix.join(posix.dirname(file), source))
      .replace(/\.tsx?$/, '') === gateway
  )
}

export function auditIcons(
  files: readonly IconFile[],
  sources: readonly IconSource[],
  icons: readonly IconDefinition[],
) {
  const sourceIds = new Set<string>(),
    names = new Set<string>()
  for (const source of sources) {
    if (sourceIds.has(source.id))
      throw new Error(`Duplicate icon source: ${source.id}`)
    sourceIds.add(source.id)
    if (
      source.adapter &&
      (!/^[\w/-]+\.tsx?$/.test(source.adapter) || source.adapter.includes('..'))
    )
      throw new Error(`Invalid icon adapter: ${source.adapter}`)
  }
  for (const icon of icons) {
    if (names.has(icon.name))
      throw new Error(`Duplicate semantic icon: ${icon.name}`)
    if (!sourceIds.has(icon.sourceId))
      throw new Error(`Unknown icon source: ${icon.sourceId}`)
    if (!/^[A-Z][A-Za-z0-9]*Icon$/.test(icon.name))
      throw new Error(`Invalid semantic icon name: ${icon.name}`)
    if (!/^[$A-Za-z_][$A-Za-z0-9_]*$/.test(icon.symbol))
      throw new Error(`Invalid source icon symbol: ${icon.symbol}`)
    if (
      icon.implementation &&
      (icon.implementation.includes('..') ||
        !/^\w[\w/.-]*\.tsx?$/.test(icon.implementation))
    )
      throw new Error(`Invalid icon implementation: ${icon.implementation}`)
    names.add(icon.name)
  }
  const implementations = new Set(
    icons.flatMap((icon) =>
      icon.implementation ? [iconRoot + icon.implementation] : [],
    ),
  )
  const adapters = new Set(
    sources.flatMap((source) =>
      source.adapter ? [iconRoot + source.adapter] : [],
    ),
  )
  const packages = sources.flatMap((source) =>
    source.kind === 'library' && source.packageName ? [source.packageName] : [],
  )
  const usages = new Map(icons.map((icon) => [icon.name, new Set<string>()]))
  for (const file of files) {
    const scanned = inspectIconFile(file)
    if (
      scanned.inlineSvg &&
      !implementations.has(file.path) &&
      !adapters.has(file.path) &&
      !scanned.visualization
    )
      throw new Error(
        `Unregistered SVG in ${file.path}; register an icon implementation or classify a non-icon visualization.`,
      )
    if (!file.path.startsWith(iconRoot) && scanned.iconPropViolations.length > 0)
      throw new Error(
        `Icon stroke and fill belong to the shared icon stylesheet: ${file.path} -> ${scanned.iconPropViolations.join(', ')}`,
      )
    for (const item of scanned.imports) {
      const resolved = item.source.startsWith('.')
        ? posix.normalize(posix.join(posix.dirname(file.path), item.source))
        : item.source
      const iconInternal =
        resolved === iconRoot.slice(0, -1) ||
        resolved.startsWith(iconRoot) ||
        resolved === '@velin/ui/icons' ||
        resolved.startsWith('@velin/ui/icons/')
      if (
        iconInternal &&
        !file.path.startsWith(iconRoot) &&
        !isGateway(file.path, item.source)
      )
        throw new Error(
          `Import icons through the shared semantic entry: ${file.path} -> ${item.source}`,
        )
      const declaredLibrary = packages.some(
        (name) => item.source === name || item.source.startsWith(name + '/'),
      )
      const iconLibrary =
        declaredLibrary ||
        /^(?:lucide-|react-icons(?:\/|$)|phosphor-react(?:\/|$)|@heroicons\/|@tabler\/icons(?:[-/]|$)|@phosphor-icons\/|@iconify\/)/.test(
          item.source,
        )
      if (
        iconLibrary &&
        !adapters.has(file.path) &&
        !implementations.has(file.path)
      )
        throw new Error(
          `Import icons through the shared semantic entry: ${file.path} -> ${item.source}`,
        )
      if (!isGateway(file.path, item.source)) continue
      if (!item.named)
        throw new Error(`Use named icon imports for tree shaking: ${file.path}`)
      if (item.typeOnly) continue
      for (const name of item.names) {
        const usage = usages.get(name)
        if (!usage)
          throw new Error(`Unregistered semantic icon ${name} in ${file.path}`)
        usage.add(file.path)
      }
    }
  }
  for (const icon of icons)
    if (!usages.get(icon.name)?.size)
      throw new Error(
        `Unused active icon ${icon.name}; remove the binding and retain a retired record if needed.`,
      )
  for (const implementation of implementations)
    if (!files.some((file) => file.path === implementation))
      throw new Error(`Missing icon implementation: ${implementation}`)
  for (const source of sources)
    if (
      source.adapter &&
      !source.generated &&
      !files.some((file) => file.path === iconRoot + source.adapter)
    )
      throw new Error(`Missing icon adapter: ${source.adapter}`)
  return usages
}

// 样式侧校验：线宽只能引用共享令牌，图标尺寸必须登记，极小尺寸必须显式使用对应档位。
export function auditIconStyles(
  files: readonly IconFile[],
  sizes: readonly number[],
  strokeToken: (size: number) => string,
) {
  const allowedSizes = new Set(sizes)
  for (const file of files) {
    const shared = file.path === iconStylesheet
    for (const match of file.content.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = match[1].replace(/\s+/g, ' ').trim()
      const body = match[2]
      const stroke = /(?:^|[\s;])stroke-width:\s*([^;]+);/.exec(body)?.[1]?.trim()
      const width = /(?:^|[\s;])width:\s*([^;]+);/.exec(body)?.[1]?.trim()
      const px = width ? /^(\d+(?:\.\d+)?)px$/.exec(width) : null
      const size = px ? Number(px[1]) : null

      if (stroke && !shared && !strokeTokens.has(stroke))
        throw new Error(
          `Icon stroke-width must use a shared token: ${file.path} -> ${selector} (${stroke})`,
        )
      if (stroke && shared && !sharedStrokeTokens.has(stroke))
        throw new Error(
          `Shared icon stylesheet must use icon stroke tokens: ${file.path} -> ${selector} (${stroke})`,
        )
      if (
        stroke &&
        stroke !== 'var(--icon-stroke)' &&
        stroke !== 'var(--icon-stroke-emphasis)' &&
        size !== null
      ) {
        const expected = strokeToken(size)
        if (expected !== stroke)
          throw new Error(
            `Icon stroke tier does not match its size: ${file.path} -> ${selector} (${width}, ${stroke})`,
          )
      }
      if (!selectorTargetsIcons(selector) || size === null) continue
      if (!allowedSizes.has(size))
        throw new Error(
          `Unregistered icon size ${width} in ${file.path} -> ${selector}; register it in iconSizes.`,
        )
      if (size <= 13 && stroke !== strokeToken(size))
        throw new Error(
          `Icons at ${width} need ${strokeToken(size)}: ${file.path} -> ${selector}`,
        )
    }
  }
}

// 仅生成静态命名导出，业务运行时不读取清单，也不按字符串加载整套图标库。
export function generateIconModules(
  sources: readonly IconSource[],
  icons: readonly IconDefinition[],
  dense: readonly { symbol: string; className: string }[] = [],
) {
  const files = new Map<string, string>()
  const banner =
    '// 由 pnpm icons:sync 生成；来源与用途在 catalog.ts 中维护。\n'
  const entries: string[] = []
  for (const icon of icons) {
    const source = sources.find((source) => source.id === icon.sourceId)
    if (!source) throw new Error(`Unknown icon source: ${icon.sourceId}`)
    const module = icon.implementation ?? source.adapter
    if (!module) throw new Error(`Missing icon module for ${icon.name}`)
    entries.push(
      `export { ${icon.symbol}${icon.symbol === icon.name ? '' : ` as ${icon.name}`} } from './${module}'`,
    )
  }
  files.set(
    iconRoot + 'index.ts',
    banner +
      entries.sort().join('\n') +
      "\nexport type { IconComponent, IconProps } from './types'\n",
  )
  for (const source of sources) {
    if (!source.generated) continue
    if (!source.packageName || !source.adapter)
      throw new Error(`Missing generated adapter settings: ${source.id}`)
    const symbols = [
      ...new Set(
        icons
          .filter((icon) => icon.sourceId === source.id && !icon.implementation)
          .map((icon) => icon.symbol),
      ),
    ].sort()
    files.set(
      iconRoot + source.adapter,
      `${banner}export {\n${symbols.map((name) => `  ${name},`).join('\n')}\n} from '${source.packageName}'\n`,
    )
  }
  files.set(
    iconStylesheet,
    `/* 由 pnpm icons:sync 生成；来源、尺寸与线宽档位在 catalog.ts 中维护。 */\n:where(svg.lucide) {\n  stroke-width: var(--icon-stroke);\n}\n\n/* 密集图标在常规导航与菜单档使用略细一档，避免内部线条粘连；使用 :where 保证显式角色档位（tiny/micro/compact/medium/display/emphasis）可干净覆盖。 */\n:where(\n${dense
      .map((item) => `  svg.lucide-${item.className}`)
      .join(',\n')}\n) {\n  stroke-width: var(--icon-stroke-dense);\n}\n`,
  )
  return files
}

// 密集图标必须来自已登记的图库符号，避免样式与清单脱节。
export function auditDenseIcons(
  dense: readonly { symbol: string; className: string }[],
  icons: readonly IconDefinition[],
) {
  for (const item of dense) {
    const icon = icons.find(
      (candidate) =>
        candidate.symbol === item.symbol && candidate.sourceId === 'lucide',
    )
    if (!icon)
      throw new Error(
        `Dense icon ${item.symbol} is not a registered Lucide symbol.`,
      )
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(item.className))
      throw new Error(`Invalid dense icon class name: ${item.className}`)
  }
  const seen = new Set<string>()
  for (const item of dense) {
    if (seen.has(item.className))
      throw new Error(`Duplicate dense icon class name: ${item.className}`)
    seen.add(item.className)
  }
}

export function generateIconCatalog(
  sources: readonly IconSource[],
  icons: readonly IconDefinition[],
  retired: readonly IconDefinition[],
  usages: ReadonlyMap<string, ReadonlySet<string>>,
  versions: ReadonlyMap<string, string>,
  embedded: readonly {
    sourceId: string
    name: string
    owner: string
    purpose: string
  }[],
) {
  const lines = [
    '# 项目图标清单',
    '',
    '<!-- 由 pnpm icons:sync 生成；请维护 packages/ui/src/icons/catalog.ts。 -->',
    '',
    '图标按来源登记，业务代码按用途从共享入口导入。相同操作复用同一个语义名称；调用方不直接选择图库中的另一款图标。尺寸、颜色和命中区继续使用设计令牌。品牌标记保留原配色，不能当作普通动作图标替换。',
    '',
    '```tsx',
    "import { CloseIcon } from '@velin/ui/icons/index.ts'",
    'const closeIcon = <CloseIcon size={16} aria-hidden="true" />',
    '```',
    '',
    '## 维护与扩展',
    '',
    '1. 先按下表用途查找已有名称。同一操作需要换图标时，修改清单中的来源绑定，让所有调用点一起更新。',
    '2. 新增图库时在 iconSources 中登记独立来源与适配模块；普通命名导出可自动生成适配模块，需要转换属性的图库自行实现适配。组件接口只依赖 React/SVG，不绑定 Lucide。',
    '图标资源须随构建发布，不能依赖运行时外部 CDN；接入时核对维护状态、许可、版本与本地渲染方式。',
    '3. 自绘图标放在共享 icons/custom 下，品牌标记放在 icons/brands 下；登记用途和实现文件。删除运行代码后可保留 retiredIcons 记录及替代名称，不保留旧组件兼容分支。',
    '4. 渲染尺寸与线宽档位登记在 catalog.ts 的 iconSizes 与 iconStrokeTiers；样式只能使用登记尺寸，线宽只引用共享令牌，调用点不得自带描边或填充属性。',
    '5. 执行 pnpm icons:sync 更新静态导出和本清单；pnpm icons:check（也由 pnpm lint 执行）检查来源、用途名称、SVG 归属、尺寸线宽与清单是否同步。',
    '',
    '图表等非图标 SVG 可在所属文件使用 icon-catalog: visualization 注释明确分类，不能用它绕过业务图标登记。编辑器内置图标按来源集记录，由上游维护，不复制整套图标。',
  ]
  for (const source of sources) {
    lines.push(
      '',
      `## ${source.name}（${source.kind === 'library' ? '图标库' : source.kind === 'custom' ? '自绘' : source.kind === 'brand' ? '品牌' : '组件内置'}）`,
      '',
      `来源：${source.packageName ? `${source.packageName} ${versions.get(source.packageName) ?? '（版本见依赖声明）'}；` : ''}${source.license}。`,
      '',
    )
    const bindings = icons.filter((icon) => icon.sourceId === source.id)
    if (bindings.length) {
      lines.push(
        '| 共享名称 | 原图标／实现 | 用途 | 直接引用位置 |',
        '| --- | --- | --- | --- |',
      )
      for (const icon of bindings) {
        const locations = [...(usages.get(icon.name) ?? [])]
          .sort()
          .map((path) => `[${path}](../${path})`)
          .join('<br>')
        const implementation = icon.implementation
          ? `[${icon.symbol}](../${iconRoot}${icon.implementation})`
          : `\`${icon.symbol}\``
        lines.push(
          `| \`${icon.name}\` | ${implementation} | ${icon.purpose} | ${locations} |`,
        )
      }
    }
    for (const set of embedded.filter((set) => set.sourceId === source.id))
      lines.push(`- ${set.name}：[使用方](../${set.owner})。${set.purpose}。`)
  }
  lines.push(
    '',
    '## 已停用记录',
    '',
    '历史记录用于避免重复采用已替换方案，不会生成运行时导出。',
    '',
    '| 来源 | 原图标 | 原用途 | 替代名称 |',
    '| --- | --- | --- | --- |',
  )
  for (const icon of retired)
    lines.push(
      `| ${icon.sourceId} | \`${icon.symbol}\` | ${icon.purpose} | ${icon.replacement ?? '—'} |`,
    )
  return lines.join('\n') + '\n'
}
