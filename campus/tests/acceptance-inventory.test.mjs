/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { checkoutDifferences, inventory } from '../scripts/acceptance-inventory.mjs'

const home = { path: 'pages/index' }
const student = { path: 'grades' }
const config = { pages: [home], subPackages: [{ root: 'pages/academic', pages: [student] }], tabBar: { list: [{ pagePath: home.path, text: '首页' }] } }
const sample = ['src/pages/index.vue', 'src/pages/academic/grades.vue', 'cloudfunctions/communityApi/test/student-records.test.js', 'docs/旧记录.md'].map(path => ({ path, bytes: 9 }))

test('换机恢复按磁盘原始字节核对换行、等长改写、二进制与缺失文件', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jy-git-'))
  t.after(() => rmdirSync(root))
  const filename = '验收 文件'
  const target = join(root, filename)
  const entry = data => ({
    path: filename,
    bytes: data.length,
    oid: execFileSync('git', ['hash-object', '--stdin'], { input: data, encoding: 'utf8', windowsHide: true }).trim(),
  })
  const plain = Buffer.from('a\nb\n')
  const files = [entry(plain)]
  assert.deepEqual(checkoutDifferences(root, files), [filename])
  try {
    writeFileSync(target, plain)
    assert.deepEqual(checkoutDifferences(root, files), [])
    writeFileSync(target, 'a\r\nb\r\n')
    assert.deepEqual(checkoutDifferences(root, files), [filename])
    writeFileSync(target, 'b\na\n')
    assert.deepEqual(checkoutDifferences(root, files), [filename])
    const binary = Buffer.from([0, 13, 10, 255])
    writeFileSync(target, binary)
    assert.deepEqual(checkoutDifferences(root, [entry(binary)]), [])
  }
  finally {
    unlinkSync(target)
  }
})

test('按提交逐文件归类，区分子包、首页和后端测试', () => {
  const { files, summary, routes } = inventory(config, sample)
  assert.equal(summary.reduce((n, s) => n + s.files, 0), sample.length)
  assert.equal(summary.reduce((n, s) => n + s.bytes, 0), 36)
  assert.equal(routes[0].tab, '首页')
  assert.equal(routes[1].bundle, 'pages/academic')
  assert.equal(files[2].section, 'student')
  assert.equal(files[2].layer, 'tests')
  assert.equal(files[3].layer, 'docs')
})

test('缺页、重复注册、新功能未归类或底栏指向分包时给出具体位置', () => {
  assert.throws(() => inventory(config, sample.slice(0, 1)), /缺少页面 src\/pages\/academic\/grades/)
  assert.throws(() => inventory({ pages: [home, home] }, sample), /重复页面 pages\/index/)
  assert.throws(() => inventory({ pages: [{ path: 'pages/unassigned/index' }] }, sample), /新页面尚未分组 pages\/unassigned/)
  assert.throws(() => inventory({ ...config, tabBar: { list: [{ pagePath: 'pages/academic/grades' }] } }, sample), /底栏入口无效/)
})

test('正在开发的路由也能定位主责模块和真实源码', () => {
  const current = JSON.parse(readFileSync(new URL('../src/pages.json', import.meta.url), 'utf8'))
  const paths = [...current.pages.map(p => p.path), ...current.subPackages.flatMap(pkg => pkg.pages.map(p => `${pkg.root}/${p.path}`))]
  const files = paths.map(p => ({ path: `src/${p}.vue`, bytes: readFileSync(new URL(`../src/${p}.vue`, import.meta.url)).length }))
  const result = inventory(current, files)
  assert.equal(result.routes.filter(p => p.tab).length, current.tabBar.list.length)
  assert.deepEqual(result.routes.map(row => row.section), result.files.map(row => row.section))
  assert.equal(result.summary.reduce((n, s) => n + s.routes, 0), paths.length)
})
