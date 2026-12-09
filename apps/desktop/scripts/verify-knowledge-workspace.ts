import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
const directory = await mkdtemp(join(tmpdir(), 'velin-knowledge-native-'))
try {
  if (process.env.VELIN_TEST_NATIVE_POINTER === '1') {
    if (process.platform !== 'darwin')
      throw new Error('Native pointer verification requires macOS.')
    execFileSync('swiftc', [
      fileURLToPath(
        new URL(
          '../tests/native/knowledge/macos-pointer.swift',
          import.meta.url,
        ),
      ),
      '-o',
      join(directory, 'macos-pointer'),
    ])
  }
  const root = fileURLToPath(
    new URL('../tests/native/knowledge/', import.meta.url),
  )
  await build({
    root,
    base: './',
    configFile: false,
    define: { __VELIN_APP_VERSION__: JSON.stringify('native-fixture') },
    logLevel: 'error',
    build: { outDir: join(directory, 'renderer'), emptyOutDir: false },
  })
  for (const [entry, name, format] of [
    ['../src/preload/index.ts', 'preload.cjs', 'cjs'],
    ['../tests/native/knowledge/probe.ts', 'probe.mjs', 'es'],
  ] as const) {
    await build({
      configFile: false,
      resolve: { conditions: ['node', 'import', 'default'] },
      logLevel: 'error',
      build: {
        outDir: directory,
        emptyOutDir: false,
        minify: false,
        lib: {
          entry: fileURLToPath(new URL(entry, import.meta.url)),
          formats: [format],
          fileName: () => name,
        },
        rolldownOptions: { external: ['electron', /^node:/] },
      },
    })
  }
  const electron: unknown = createRequire(import.meta.url)('electron')
  assert.equal(typeof electron, 'string')
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    VELIN_TEST_DIRECTORY: directory,
    VELIN_TEST_EVIDENCE: resolve(
      process.env.VELIN_TEST_EVIDENCE ??
        fileURLToPath(
          new URL('../../../.review.local/native-knowledge', import.meta.url),
        ),
    ),
  }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(electron as string, [join(directory, 'probe.mjs')], {
    env,
    stdio: 'inherit',
    timeout: 190_000,
  })
  const status = await new Promise<number | null>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', resolve)
  })
  assert.equal(status, 0, 'Native knowledge workspace verification failed.')
  process.stdout.write(
    'Native knowledge workspace editing, recovery, hierarchy, focus and layout verified.\n',
  )
} finally {
  await rm(directory, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  })
}
