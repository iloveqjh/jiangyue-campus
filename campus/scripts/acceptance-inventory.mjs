// One row per tracked path, grouped by its primary use.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const sections = {
  home: '首页与快捷入口',
  student: '学生账号与教务',
  timetable: '课表与调停',
  agenda: '校历、日程与签到',
  time: '共同空档与教室',
  wall: '校园、发布与评论',
  rules: '任务、举报与回收',
  profile: '个人中心与隐私',
  inbox: '消息与意见反馈',
  services: '服务、事务与周边',
  courses: '学习资源',
  materials: '资料收录与审核',
  shops: '店铺与评价',
  assistant: '小粤、查询与动效',
  media: '图片与存储',
  shared: '应用与云端公共层',
  delivery: '构建、验收与交付',
  history: '文档与历史证据',
}

const pages = {
  'index': 'home',
  'account': 'student',
  'academic': 'student',
  'academic/spark': 'agenda',
  'academic/timetable': 'timetable',
  'timetable': 'timetable',
  'calendar': 'agenda',
  'agenda': 'agenda',
  'availability': 'time',
  'rooms': 'time',
  'campus': 'wall',
  'publish': 'wall',
  'community': 'wall',
  'community/my-tasks': 'rules',
  'community/moderation': 'rules',
  'community/recycle': 'rules',
  'profile': 'profile',
  'messages': 'inbox',
  'feedback': 'inbox',
  'services': 'services',
  'student-affairs': 'services',
  'nearby': 'services',
  'course-resources': 'courses',
  'materials': 'materials',
  'shops': 'shops',
  'assistant': 'assistant',
  'assistant-motion': 'assistant',
  'search': 'assistant',
}

// Shared code and tests can serve many pages. Prefer the feature before the transport it uses.
const groups = [
  ['timetable', /timetable|course-credit|course-edit|course-detail|occurrence|personal-course/],
  ['agenda', /calendar|agenda|spark|you-tiao/],
  ['time', /availability|room-search|room-data/],
  ['student', /academic|student-(?!affair)|campus-account|school-auth/],
  ['inbox', /product-feedback|subscriptions?|messages?|notification|wechat-push/],
  ['shops', /shops?\b/],
  ['courses', /course-resource/],
  ['materials', /materials?|propos[ae]|workshop-actor/],
  ['services', /student-affair|affair-updates?|(?:recent|followed)-affair|nearby|campus-services|service-(?:content|image|photo|admin)|(?:data|utils|types)\/services/],
  ['home', /(?:^|\/)home-|first-visit/],
  ['assistant', /assistant|xiaoyue|campus-(?:agent|notice|product|request|sections|task|query)|spoken-score|product-intent|\/search\./],
  ['profile', /profile|avatar|privacy|own-data|community-account/],
  ['media', /media|thumbnail|gallery|photo|jpeg|image-codec|cos-(?:storage|sdk)|pg-(?:storage|role-token)|ims-|private-storage/],
  ['rules', /moderation|recycle|post-lifecycle|report-draft|(?:^|[/-])tasks?\b/],
  ['wall', /community|replies|post-|comment|reply|favorite|\/feed|wall-/],
]

function sectionForRoute(route) {
  const name = route.replace(/^pages\//, '')
  const key = Object.hasOwn(pages, name) ? name : name.split('/')[0]
  if (Object.hasOwn(pages, key))
    return pages[key]
}

function sectionForFile(file) {
  if (file.startsWith('docs/') || (!file.includes('/') && file.endsWith('.md')))
    return 'history'
  if (file.startsWith('src/pages/'))
    return sectionForRoute(file.slice(4).replace(/\.\w+$/, '')) ?? 'shared'
  if (!/^(?:src|tests|cloudfunctions|cloudbase)\//.test(file))
    return 'delivery'
  const hint = file.replace(/^cloudfunctions\/communityApi\//, '').replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()
  return groups.find(([, re]) => re.test(hint))?.[0] ?? 'shared'
}

function layer(file) {
  if (file.startsWith('src/'))
    return 'app'
  if (file.startsWith('tests/') || /^cloudfunctions\/[^/]+\/(?:test|test-support)\//.test(file))
    return 'tests'
  if (/^(?:cloudfunctions|cloudbase)\//.test(file))
    return 'cloud'
  return sectionForFile(file) === 'history' ? 'docs' : 'tools'
}

export function inventory(config, files) {
  const paths = new Set(files.map(f => f.path))
  const routes = new Map()
  function register(page, prefix = '') {
    const route = prefix + page.path
    const section = sectionForRoute(route)
    if (!section)
      throw new Error(`新页面尚未分组 ${route}`)
    if (routes.has(route))
      throw new Error(`重复页面 ${route}`)
    const source = `src/${route}.vue`
    if (!paths.has(source))
      throw new Error(`缺少页面 ${source}`)
    routes.set(route, { route, source, section, title: page.style?.navigationBarTitleText ?? page.path, bundle: prefix.slice(0, -1) || 'main' })
  }
  for (const page of config.pages)
    register(page)
  for (const pkg of config.subPackages ?? config.subpackages ?? []) {
    for (const page of pkg.pages)
      register(page, `${pkg.root}/`)
  }
  for (const tab of config.tabBar?.list ?? []) {
    const page = routes.get(tab.pagePath)
    if (!page || page.bundle !== 'main' || page.tab !== undefined)
      throw new Error(`底栏入口无效 ${tab.pagePath}`)
    page.tab = tab.text
  }
  const entries = files.map(f => ({ ...f, section: sectionForFile(f.path), layer: layer(f.path) }))
  const summary = Object.entries(sections).map(([id, label]) => {
    const selected = entries.filter(f => f.section === id)
    return { id, label, routes: [...routes.values()].filter(r => r.section === id).length, files: selected.length, bytes: selected.reduce((sum, f) => sum + f.bytes, 0) }
  })
  return { summary, routes: [...routes.values()], files: entries }
}

// A clean "git status" can hide newline conversion. Hash the actual checkout without Git filters.
export function checkoutDifferences(root, files) {
  const base = realpathSync.native(root)
  const mismatches = []
  for (const file of files) {
    const target = resolve(base, file.path)
    const st = lstatSync(target, { throwIfNoEntry: false })
    if (!st?.isFile() || st.size !== file.bytes || realpathSync.native(target) !== target) {
      mismatches.push(file.path)
      continue
    }
    const hash = createHash(file.oid.length === 64 ? 'sha256' : 'sha1')
    hash.update(`blob ${file.bytes}\0`).update(readFileSync(target))
    if (hash.digest('hex') !== file.oid)
      mismatches.push(file.path)
  }
  return mismatches
}

function main() {
  if (process.argv.length > 3 || (process.argv[2] && !['--json', '--verify'].includes(process.argv[2])))
    throw new Error('用法 pnpm inventory [--json | --verify]')
  const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args], {
    cwd: new URL('..', import.meta.url),
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  })
  // Read the same commit even if another process switches branches. Never read untracked user data.
  const head = git('rev-parse', '--verify', 'HEAD').trim()
  const prefix = git('rev-parse', '--show-prefix').trim()
  const files = git('ls-tree', '-r', '-z', '-l', head, '--', '.').split('\0').filter(Boolean).map((row) => {
    const tab = row.indexOf('\t')
    const [mode, type, oid, size] = row.slice(0, tab).split(/\s+/)
    if (type !== 'blob' || !/^(?:100644|100755)$/.test(mode))
      throw new Error(`请单独核对链接或外部引用 ${row.slice(tab + 1)}`)
    return { path: row.slice(tab + 1), oid, bytes: Number(size) }
  })
  const data = inventory(JSON.parse(git('show', `${head}:${prefix}src/pages.json`)), files)
  const dirty = Boolean(git('status', '--porcelain=v1', '-z'))
  if (process.argv[2] === '--verify') {
    const diff = checkoutDifferences(fileURLToPath(new URL('..', import.meta.url)), files)
    if (diff.length) {
      console.error('与提交的原始字节不一致，请检查文件与换行设置。共', diff.length, '项，前 12 项为', diff.slice(0, 12))
      process.exitCode = 1
      return
    }
    if (dirty || git('rev-parse', 'HEAD').trim() !== head || git('status', '--porcelain=v1', '-z'))
      throw new Error('验收需要干净且稳定的工作区。请核对 git status -sb 和当前提交。')
    console.log('工作区与提交逐字节一致', head, files.length, '个文件')
    return
  }
  if (process.argv[2] === '--json') {
    process.stdout.write(`${JSON.stringify({ head, dirty, ...data }, null, 2)}\n`)
    return
  }
  console.log('已提交版本', head, dirty ? '工作区另有差异，未包含' : '工作区干净')
  console.table(data.summary.map(s => ({ 分组: s.label, 页面: s.routes, 文件: s.files, 字节: s.bytes })))
  console.log(data.routes.length, '个页面，', files.length, '个文件。文件按首要用途归类。')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main()
