import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
// eslint-disable-next-line test/no-import-node-test -- This project uses Node's built-in test runner.
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { verifyTabbar } from '../scripts/verify-tabbar.mjs'

const source = fileURLToPath(new URL('../src/', import.meta.url))

test('navigation validates all five icons in both themes and selected states', () => {
  const manifest = JSON.parse(readFileSync(path.join(source, 'pages.json'), 'utf8'))
  assert.deepEqual(manifest.tabBar.list.map(tab => tab.text), ['首页', '校园', '发布', '助手', '我的'])
  assert.equal(manifest.tabBar.list[3].pagePath, 'pages/assistant/index')
  const pages = new Set(manifest.pages.map(page => page.path))
  assert.ok(manifest.tabBar.list.every(tab => pages.has(tab.pagePath)), 'WeChat tabs must be main package pages')
  assert.ok(pages.has('pages/messages'), 'the inbox is available as a normal page')
  assert.deepEqual(verifyTabbar(source), { entries: 5, assets: 20 })
})

test('native package inspection catches the old iconless pack, stale themes and missing/corrupt PNGs', () => {
  const output = mkdtempSync(path.join(tmpdir(), 'campus-tabbar-'))
  const pages = JSON.parse(readFileSync(path.join(source, 'pages.json'), 'utf8'))
  const theme = JSON.parse(readFileSync(path.join(source, 'theme.json'), 'utf8'))
  const { height, iconWidth, fontSize, spacing, ...tabBar } = pages.tabBar
  assert.deepEqual([height, iconWidth, fontSize, spacing], ['72px', '25px', '11px', '2px'])
  const app = { darkmode: true, themeLocation: 'theme.json', tabBar }
  const saveApp = value => writeFileSync(path.join(output, 'app.json'), JSON.stringify(value))
  const saveTheme = value => writeFileSync(path.join(output, 'theme.json'), JSON.stringify(value))
  try {
    cpSync(path.join(source, 'static/tabbar'), path.join(output, 'static/tabbar'), { recursive: true })
    saveApp(app)
    saveTheme(theme)
    assert.deepEqual(verifyTabbar(source, output), { entries: 5, assets: 20 })
    saveApp({ ...app, tabBar: { ...tabBar, custom: false } })
    assert.throws(() => verifyTabbar(source, output), /navigation differs from source/)
    saveApp({ ...app, tabBar: { ...tabBar, list: tabBar.list.toReversed() } })
    assert.throws(() => verifyTabbar(source, output), /navigation differs from source/)
    const stale = structuredClone(app)
    for (const item of stale.tabBar.list) {
      delete item.iconPath
      delete item.selectedIconPath
    }
    saveApp(stale)
    assert.throws(() => verifyTabbar(source, output), /navigation differs from source/)
    saveApp(app)
    const staleTheme = structuredClone(theme)
    staleTheme.dark.tabHomeIcon = staleTheme.light.tabHomeIcon
    saveTheme(staleTheme)
    assert.throws(() => verifyTabbar(source, output), /themes differ from source/)
    saveTheme(theme)
    const icon = path.join(output, theme.dark.tabProfileSelectedIcon)
    rmSync(icon)
    assert.throws(() => verifyTabbar(source, output), /ENOENT/)
    writeFileSync(icon, 'synthetic invalid PNG')
    assert.throws(() => verifyTabbar(source, output), /stale packaged icon/)
  }
  finally {
    rmSync(output, { recursive: true, force: true })
  }
})
