import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { format } from 'prettier'
import {
  iconSources,
  iconCatalog,
  retiredIcons,
  embeddedIconSets,
  iconSizes,
  iconStrokeToken,
  denseIcons,
} from '../../packages/ui/src/icons/catalog.js'
import {
  auditIcons,
  auditIconStyles,
  auditDenseIcons,
  generateIconModules,
  generateIconCatalog,
} from './icon-audit.js'
import type { IconFile } from './icon-audit.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const write = process.argv.includes('--write')
if (process.argv.slice(2).some((argument) => argument !== '--write'))
  throw new Error('Use --write to update the icon catalog; omit it to verify.')
async function sourceFiles(directory: string): Promise<IconFile[]> {
  const files: IconFile[] = []
  for (const entry of await readdir(join(root, directory), {
    withFileTypes: true,
  })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await sourceFiles(path)))
    else if (
      entry.isFile() &&
      /\.tsx?$/.test(entry.name) &&
      !entry.name.endsWith('.d.ts')
    )
      files.push({
        path: relative(root, join(root, path)).replaceAll('\\', '/'),
        content: await readFile(join(root, path), 'utf8'),
      })
  }
  return files
}

async function styleFiles(directory: string): Promise<IconFile[]> {
  const files: IconFile[] = []
  for (const entry of await readdir(join(root, directory), {
    withFileTypes: true,
  })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await styleFiles(path)))
    else if (entry.isFile() && entry.name.endsWith('.css'))
      files.push({
        path: relative(root, join(root, path)).replaceAll('\\', '/'),
        content: await readFile(join(root, path), 'utf8'),
      })
  }
  return files
}
const versions = new Map<string, string>()
for (const path of [
  'package.json',
  'apps/desktop/package.json',
  'apps/web/package.json',
  'packages/ui/package.json',
]) {
  const parsed: unknown = JSON.parse(await readFile(join(root, path), 'utf8'))
  if (!parsed || typeof parsed !== 'object')
    throw new Error(`Invalid package manifest: ${path}`)
  const manifest = parsed as Record<string, unknown>
  for (const field of ['dependencies', 'peerDependencies', 'devDependencies']) {
    const dependencies = manifest[field]
    if (dependencies && typeof dependencies === 'object')
      for (const [name, version] of Object.entries(dependencies))
        if (typeof version === 'string') {
          const previous = versions.get(name)
          if (
            previous &&
            previous !== version &&
            iconSources.some((source) => source.packageName === name)
          )
            throw new Error(`Conflicting icon source versions: ${name}`)
          versions.set(name, version)
        }
  }
}
const generated = generateIconModules(iconSources, iconCatalog, denseIcons)
auditDenseIcons(denseIcons, iconCatalog)
const files = (
  await Promise.all(
    ['apps/web/src', 'apps/desktop/src', 'packages/ui/src'].map(sourceFiles),
  )
).flat()
const usages = auditIcons(files, iconSources, iconCatalog)
const styles = (
  await Promise.all(
    ['apps/web/src', 'apps/desktop/src', 'packages/ui/src'].map(styleFiles),
  )
).flat()
auditIconStyles(styles, iconSizes, iconStrokeToken)
generated.set(
  'docs/icon-catalog.md',
  generateIconCatalog(
    iconSources,
    iconCatalog,
    retiredIcons,
    usages,
    versions,
    embeddedIconSets,
  ),
)
for (const [path, content] of generated) {
  const expected = await format(content, {
    filepath: path,
    singleQuote: true,
    semi: false,
    trailingComma: 'all',
  })
  let actual: string | undefined
  try {
    actual = await readFile(join(root, path), 'utf8')
  } catch (cause) {
    if (!(cause instanceof Error && 'code' in cause && cause.code === 'ENOENT'))
      throw cause
  }
  // 用途或文案变更不应重写未变化的组件入口，避免开发期间无意义的热更新。
  if (actual === expected) continue
  if (!write)
    throw new Error(
      `${actual === undefined ? 'Missing' : 'Stale'} generated icon file ${path}; run pnpm icons:sync.`,
    )
  await mkdir(dirname(join(root, path)), { recursive: true })
  await writeFile(join(root, path), expected)
}
process.stdout.write(
  `Icon catalog ${write ? 'synchronized' : 'verified'}: ${iconCatalog.length} semantic icons, ${iconSources.length} sources.\n`,
)
