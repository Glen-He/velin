import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const css = readFileSync(new URL('../src/themes.css', import.meta.url), 'utf8')
function declarations(block: string) {
  return Object.fromEntries(
    [...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((match) => [
      match[1],
      match[2].trim(),
    ]),
  )
}
const blocks = [...css.matchAll(/:root[^{}]*\{([^{}]*)\}/g)].map((match) =>
  declarations(match[1]),
)

function luminance(hex: string) {
  assert.match(hex, /^#[\da-f]{6}$/i)
  const channels = [1, 3, 5].map((offset) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
}

function resolveColor(tokens: Record<string, string>, name: string): string {
  const value = tokens[`--${name}`]
  assert.ok(value, name)
  const referenced = value.match(/^var\((--[\w-]+)\)$/)?.[1]
  return referenced ? resolveColor(tokens, referenced.slice(2)) : value
}

function contrastRatio(
  tokens: Record<string, string>,
  foreground: string,
  background: string,
) {
  const [low, high] = [
    luminance(resolveColor(tokens, foreground)),
    luminance(resolveColor(tokens, background)),
  ].sort((a, b) => a - b)
  return (high + 0.05) / (low + 0.05)
}

test('neutral, link and primary text satisfy 4.5:1 on their intended surfaces', () => {
  for (const theme of ['light', 'dark']) {
    const tokens = { ...blocks[0], ...(theme === 'dark' ? blocks[1] : {}) }
    const pairs = [
      ['color-ink', 'color-canvas'],
      ['color-ink', 'color-surface'],
      ['color-secondary', 'color-sidebar'],
      ['color-secondary', 'color-sunken'],
      ['color-blue-text', 'color-blue-soft'],
      ['color-blue-text', 'color-surface'],
      ['color-on-primary', 'color-primary'],
      ['color-on-primary', 'color-ink-hover'],
      ['color-on-accent', 'color-accent-fill'],
      ['color-success-text', 'color-surface'],
    ]
    for (const [foreground, background] of pairs) {
      const ratio = contrastRatio(tokens, foreground, background)
      assert.ok(ratio >= 4.5, `${theme} ${foreground}/${background}: ${ratio}`)
    }
  }
})

test('system dark mode and explicit dark mode resolve the same palette', () => {
  assert.deepEqual(blocks[1], blocks[2])
})

test('danger icon hover pairs danger foreground and background without overriding disabled state', () => {
  const panelCss = readFileSync(
    new URL('../src/panel.css', import.meta.url),
    'utf8',
  )
  const hover = panelCss.match(
    /\.panel-icon-action\[data-tone='danger'\]:hover:not\(:disabled\)\s*\{([^}]+)\}/,
  )?.[1]
  assert.ok(hover, 'danger hover must exclude disabled controls')
  assert.match(hover, /background:\s*var\(--color-danger-soft\);/)
  assert.match(hover, /color:\s*var\(--color-danger-text\);/)
  assert.match(
    panelCss,
    /\.panel-icon-action:disabled\s*\{[^}]*color:\s*var\(--color-secondary\);/,
  )
})

test('danger roles separate accent, text and fill', () => {
  assert.equal(blocks[0]['--color-danger'], '#ff383c')
  assert.equal(blocks[0]['--color-danger-text'], '#dc142b')
  assert.equal(blocks[0]['--color-danger-fill'], '#e9152d')
  assert.equal(blocks[0]['--palette-dark-color-danger'], '#ff4245')
  assert.equal(blocks[0]['--palette-dark-color-danger-text'], '#ff6165')
  assert.equal(blocks[0]['--palette-dark-color-danger-fill'], '#e9152d')
  for (const block of [blocks[1], blocks[2]]) {
    assert.equal(
      block['--color-danger-fill'],
      'var(--palette-dark-color-danger-fill)',
    )
  }
})

test('default danger text and fills satisfy 4.5:1 on actual surfaces', () => {
  for (const theme of ['light', 'dark']) {
    const tokens = { ...blocks[0], ...(theme === 'dark' ? blocks[1] : {}) }
    for (const surface of [
      'color-canvas',
      'color-surface',
      'color-sidebar',
      'color-sunken',
      'color-danger-soft',
    ]) {
      const ratio = contrastRatio(tokens, 'color-danger-text', surface)
      assert.ok(ratio >= 4.5, `${theme} color-danger-text/${surface}: ${ratio}`)
    }
    const fill = contrastRatio(tokens, 'color-on-accent', 'color-danger-fill')
    assert.ok(fill >= 4.5, `${theme} color-on-accent/danger-fill: ${fill}`)
  }
})

test('danger button hover keeps an accessible text surface', () => {
  const buttonCss = readFileSync(
    new URL('../src/button.css', import.meta.url),
    'utf8',
  )
  const hover = buttonCss.match(
    /\.pill-button\[data-variant='danger'\]:hover:not\(:disabled\)\s*\{([^}]+)\}/,
  )?.[1]
  assert.ok(hover, 'danger button hover rule')
  assert.match(hover, /background:\s*var\(--color-danger-soft-hover\);/)
  assert.match(hover, /color:\s*var\(--color-danger-text-hover\);/)
  assert.doesNotMatch(hover, /border-color|color-mix/)
})

test('danger hover text and fills satisfy contrast in both themes', () => {
  for (const theme of ['light', 'dark']) {
    const tokens = { ...blocks[0], ...(theme === 'dark' ? blocks[1] : {}) }
    for (const [foreground, background] of [
      ['color-danger-text-hover', 'color-danger-soft-hover'],
      ['color-on-accent', 'color-danger-fill-hover'],
    ]) {
      const ratio = contrastRatio(tokens, foreground, background)
      assert.ok(ratio >= 4.5, `${theme} ${foreground}/${background}: ${ratio}`)
    }
    assert.notEqual(
      resolveColor(tokens, 'color-danger-soft'),
      resolveColor(tokens, 'color-danger-soft-hover'),
    )
    assert.notEqual(
      resolveColor(tokens, 'color-danger-fill'),
      resolveColor(tokens, 'color-danger-fill-hover'),
    )
  }
})

test('enhanced contrast danger roles satisfy 4.5:1 on actual surfaces', () => {
  assert.ok(
    css.indexOf('@media (prefers-contrast: more)') >
      css.indexOf('@media (prefers-color-scheme: dark)'),
  )
  assert.deepEqual(blocks[4], blocks[5])
  for (const theme of ['light', 'dark']) {
    const tokens = {
      ...blocks[0],
      ...(theme === 'dark' ? blocks[1] : {}),
      ...blocks[3],
      ...(theme === 'dark' ? blocks[4] : {}),
    }
    for (const [foreground, background] of [
      ['color-danger-text', 'color-danger-soft'],
      ['color-danger-text', 'color-surface'],
      ['color-danger-text-hover', 'color-danger-soft-hover'],
      ['color-on-accent', 'color-danger-fill'],
      ['color-on-accent', 'color-danger-fill-hover'],
    ]) {
      const ratio = contrastRatio(tokens, foreground, background)
      assert.ok(ratio >= 4.5, `${theme} ${foreground}/${background}: ${ratio}`)
    }
  }
})
