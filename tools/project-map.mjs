import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inventory } from '../campus/scripts/acceptance-inventory.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = file => readFileSync(join(root, file), 'utf8')
const check = process.argv[2] === '--check'
if (process.argv.length > 2 && (!check || process.argv.length > 3))
  throw new Error('Usage: node tools/project-map.mjs [--check]')

function verifyOrWrite(file, content) {
  if (check) assert.equal(read(file) === content, true, '索引已过期，运行 node tools/project-map.mjs 后检查 ' + file)
  else writeFileSync(join(root, file), content)
}

function list(dir) {
  return readdirSync(join(root, 'campus', dir), { withFileTypes: true }).flatMap(item => {
    const path = dir + '/' + item.name
    if (item.isDirectory()) return list(path)
    return item.isFile() && path.endsWith('.vue') ? [{ path, bytes: 0 }] : []
  })
}

const { routes, summary } = inventory(JSON.parse(read('campus/src/pages.json')), list('src/pages'))
const groups = JSON.parse(read('tools/acceptance.json'))
assert.deepEqual(groups.map(g => g.id), summary.map(g => g.id))
const link = f => {
  const target = posix.normalize('campus/' + f)
  assert.match(target, /^(campus|tools|docs)\/[a-z0-9._/-]+$|^(README|AI_CONTEXT)\.md$/i)
  assert.ok(!target.includes('../') && existsSync(join(root, target)), '引用不存在 ' + target)
  return { name: basename(target), path: target }
}
const issues = new Map()
const plain = value => value.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replaceAll(String.fromCharCode(96), '')
for (const line of read('docs/REVIEW.md').split('\n')) {
  const [, entry, symptom, next] = line.split('|').map(s => s.trim())
  if (!entry?.startsWith('JY-')) continue
  const [id, priority, state] = entry.split(' · ')
  assert.ok(!issues.has(id) && symptom && next, 'Invalid review row: ' + entry)
  const title = symptom.match(/^\*\*([^*]+)\*\*\s*(.+)$/)
  assert.ok(title && (!priority || (/^P[012]$/.test(priority) && state)), 'Invalid review title or priority: ' + entry)
  issues.set(id, { id, order: issues.size + 1, title: title[1], priority, state: state || '本轮已复验', symptom: plain(title[2]), next: plain(next) })
}
const covered = new Set(groups.flatMap(g => g.review))
assert.deepEqual(covered, new Set(issues.keys()))
const issueIndex = [...issues.values()].map(item => ({
  ...item,
  open: Boolean(item.priority),
  modules: groups.filter(g => g.review.includes(item.id)).map(g => g.id),
}))
verifyOrWrite('docs/REVIEW.json', JSON.stringify(issueIndex, null, 2) + '\n')
const records = groups.map((item, index) => {
  const pages = routes.filter(r => r.section === item.id)
    .map(r => ({ ...link(r.source), name: (r.tab ? '底栏 · ' : '') + r.title, route: r.route }))
  return {
    ...item, title: summary[index].label, pages, review: item.review.map(id => issues.get(id)),
    code: item.code.map(link), checks: item.checks.map(link),
  }
})
const md = [
  '# 从学生入口查到实现',
  '',
  '[项目首页](../README.md) · [运行方法](SETUP.md) · [实测记录](VALIDATION.md) · [下载后打开交互验收表](ACCEPTANCE.html)',
  '',
  '共 ' + records.length + ' 组、' + routes.length + ' 条页面路由。下表按主职责分组，图片、权限和公共层横跨多页。每组的预期行为供复验使用，实际跑过的项目单独记录。部分路由需要上游页面传入条目编号，直接打开只能验证空状态。',
  '',
  '| 模块 | 配置 | 页面 | 从哪里进 |',
  '| --- | --- | ---: | --- |',
]
const number = i => String(i + 1).padStart(2, '0')
const links = rows => rows.map(r => '[' + r.name + '](../' + r.path + ')').join(' · ')
for (const [i, g] of records.entries())
  md.push('| [' + number(i) + ' ' + g.title + '](#' + g.id + ') | ' + g.mode + ' | ' + g.pages.length + ' | ' + g.entry + ' |')
for (const [i, g] of records.entries()) {
  md.push('', '<a id="' + g.id + '"></a>', '', '## ' + number(i) + ' ' + g.title, '',
    '**' + g.mode + '**　' + g.entry, '', g.step, '', '**预期**　' + g.expect, '',
    '**实现**　' + links(g.code), '', '**复查**　' + links(g.checks), '', '**[问题记录](REVIEW.md)**　' + g.review.map(item => item.id).join(' · '))
  if (g.pages.length) {
    md.push('', '| 页面 | 路由 |', '| --- | --- |')
    for (const page of g.pages) md.push('| ' + links([page]) + ' | `' + page.route + '` |')
  }
}
md.push('', '页面由 [pages.json](../campus/src/pages.json) 读取，复验说明由 [acceptance.json](../tools/acceptance.json) 提供。修改后在仓库根目录运行 `node tools/project-map.mjs`。', '')
verifyOrWrite('docs/PROJECT_MAP.md', md.join('\n'))

// The single HTML file remains usable via file:// with no HTTP server or external assets.
const html = read('docs/ACCEPTANCE.html')
const embedded = /(<script id="catalog" type="application\/json">)[\s\S]*?(<\/script>)/
assert.match(html, embedded)
verifyOrWrite('docs/ACCEPTANCE.html', html.replace(embedded, (_, open, close) =>
  open + '\n' + JSON.stringify(records, null, 2).replaceAll('<', '\\u003c') + '\n' + close))
console.log((check ? 'Verified ' : 'Generated ') + records.length + ' groups, ' + routes.length + ' routes.')
