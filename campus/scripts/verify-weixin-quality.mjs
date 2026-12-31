import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { asyncBindingIssues } from './weixin-async-bindings.mjs'

const repository = fileURLToPath(new URL('../', import.meta.url))
const mainLimitBytes = 1_500_000
const mediaLimitBytes = 200_000
const metadata = new Set(['project.config.json', 'project.private.config.json'])
const mediaExtensions = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico', '.avif', '.heic', '.mp3', '.wav', '.aac', '.ogg', '.m4a', '.silk', '.flac', '.opus', '.amr'])

function argumentsFrom(values) {
  let output
  let report
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]
    if (value === '--report') {
      report = values[++index]
      if (!report || report.startsWith('--'))
        throw new Error('--report requires a JSON file path.')
    }
    else if (value.startsWith('--') || output) {
      throw new Error('Usage: node scripts/verify-weixin-quality.mjs [output] [--report report.json]')
    }
    else {
      output = value
    }
  }
  return {
    output: path.resolve(repository, output || 'dist/build/mp-weixin'),
    report: report ? path.resolve(process.cwd(), report) : undefined,
  }
}

function filesUnder(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const filename = path.join(directory, entry.name)
    return entry.isDirectory() ? filesUnder(filename) : [filename]
  })
}

function normalize(filename) {
  return filename.split(path.sep).join('/')
}

function pagePaths(app) {
  return [
    ...(app.pages || []).map(page => typeof page === 'string' ? page : page.path),
    ...(app.subPackages || app.subpackages || []).flatMap(sub => (sub.pages || []).map(page => normalize(path.join(sub.root, typeof page === 'string' ? page : page.path)))),
  ]
}

function totalsBy(files, key) {
  const totals = new Map()
  for (const file of files) {
    const name = key(file)
    const total = totals.get(name) || { name, count: 0, bytes: 0 }
    total.count += 1
    total.bytes += file.bytes
    totals.set(name, total)
  }
  return [...totals.values()].sort((left, right) => right.bytes - left.bytes || left.name.localeCompare(right.name))
}

function motionProblems(output, project, packaged, roots) {
  const issues = []
  const folder = 'pages/assistant-motion/static'
  const mark = JSON.parse(readFileSync(path.join(output, 'components/AssistantMark.json'), 'utf8'))
  if (mark.componentPlaceholder?.['assistant-motion'] !== 'view')
    issues.push('missing assistant-motion placeholder')
  if (!roots.includes('pages/assistant-motion/'))
    issues.push('motion subpackage missing')
  if (!project.packOptions?.include?.some(rule => rule.type === 'folder' && rule.value === folder))
    issues.push('motion assets not included')
  // Runtime image paths are invisible to the JS dependency walk. The main
  // portrait must work even when the optional motion package is unavailable.
  for (const file of ['static/assistant/xiaoyue-portrait.png', `${folder}/body.png`, `${folder}/expressions.png`]) {
    const built = packaged.find(item => item.path === file)
    const expectedMain = !file.startsWith(folder)
    if (!built || built.main !== expectedMain || !readFileSync(built.filename).equals(readFileSync(path.join(repository, 'src', file))))
      issues.push(`missing, changed or misplaced ${file}`)
  }
  return issues
}

function inspect(output) {
  const app = JSON.parse(readFileSync(path.join(output, 'app.json'), 'utf8'))
  const project = JSON.parse(readFileSync(path.join(output, 'project.config.json'), 'utf8'))
  const source = JSON.parse(readFileSync(path.join(repository, 'src/pages.json'), 'utf8'))
  const subpackageRoots = (app.subPackages || app.subpackages || []).map(sub => `${normalize(sub.root).replace(/\/$/, '')}/`)
  const files = filesUnder(output).map((filename) => {
    const relative = normalize(path.relative(output, filename))
    return {
      path: relative,
      bytes: statSync(filename).size,
      filename,
      main: !metadata.has(relative) && !subpackageRoots.some(root => relative.startsWith(root)),
    }
  })
  const packaged = files.filter(file => !metadata.has(file.path))
  const main = packaged.filter(file => file.main)
  const sum = rows => rows.reduce((total, row) => total + row.bytes, 0)
  const media = packaged.filter(file => mediaExtensions.has(path.extname(file.path).toLowerCase()))
  const oversizedMedia = media.filter(file => file.bytes > mediaLimitBytes)
  const errors = []
  const checks = []
  function check(name, success, detail) {
    checks.push({ name, passed: success, detail })
    if (!success)
      errors.push(`${name}: ${detail}`)
  }
  check('mainPackageSize', sum(main) < mainLimitBytes, `${sum(main)} B; required < ${mainLimitBytes} B`)
  check('developerToolsJsMinification', project.setting?.minified === true, `project.config.json setting.minified = ${JSON.stringify(project.setting?.minified)}`)
  check('componentInjection', app.lazyCodeLoading === 'requiredComponents', `app.json lazyCodeLoading = ${JSON.stringify(app.lazyCodeLoading)}`)
  check('mediaSize', oversizedMedia.length === 0, `${oversizedMedia.length} image/audio files exceed ${mediaLimitBytes} B`)

  const motionIssues = motionProblems(output, project, packaged, subpackageRoots)
  check('assistantMotionAssets', motionIssues.length === 0, motionIssues.join(', ') || 'main portrait, async placeholder and both original motion layers packaged')

  const compiledPages = new Set(pagePaths(app))
  const expectedPages = pagePaths(source)
  const missingPages = expectedPages.filter(page => !compiledPages.has(page)
    || ['.js', '.json', '.wxml'].some(extension => !existsSync(path.join(output, `${page}${extension}`))))
  check('sourcePageRoutes', missingPages.length === 0, missingPages.length ? missingPages.join(', ') : `${expectedPages.length} source routes are registered and have compiled page files`)
  const compiledTabs = new Set((app.tabBar?.list || []).map(tab => tab.pagePath))
  const expectedTabs = (source.tabBar?.list || []).map(tab => tab.pagePath)
  const missingTabs = expectedTabs.filter(page => !compiledPages.has(page) || !compiledTabs.has(page))
  check('tabBarRoutes', missingTabs.length === 0, missingTabs.length ? missingTabs.join(', ') : `${expectedTabs.length} source tab routes are registered`)
  if (source.tabBar?.custom) {
    const native = ['index.js', 'index.json', 'index.wxml', 'index.wxss', 'dock.wxs']
    const missing = native.filter(name => !main.some(file => file.path === `custom-tab-bar/${name}` && file.bytes > 0))
    const ordered = expectedTabs.every((route, i) => app.tabBar?.list?.[i]?.pagePath === route)
    check('customTabBar', app.tabBar?.custom === true && ordered && !missing.length, missing.length ? `missing native files: ${missing.join(', ')}` : `custom=${app.tabBar?.custom}, ordered=${ordered}, native bar and gesture packaged`)
  }

  function packagedTarget(owner, reference) {
    const target = reference.startsWith('/') ? path.join(output, reference.slice(1)) : path.resolve(path.dirname(owner), reference)
    const relative = path.relative(output, target)
    return relative.startsWith('..') || path.isAbsolute(relative) ? undefined : target
  }
  const missingComponents = []
  let componentReferences = 0
  for (const file of packaged.filter(file => file.path.endsWith('.json'))) {
    const json = JSON.parse(readFileSync(file.filename, 'utf8'))
    for (const [name, reference] of Object.entries(json.usingComponents || {})) {
      if (/^(?:plugin|dynamicLib):\/\//.test(reference))
        continue
      componentReferences += 1
      const target = packagedTarget(file.filename, reference)
      const missing = ['.js', '.json', '.wxml'].filter(extension => !target || !existsSync(`${target}${extension}`))
      if (missing.length)
        missingComponents.push({ owner: file.path, name, reference, missing })
    }
  }
  check('componentFiles', missingComponents.length === 0, `${componentReferences} local component references; ${missingComponents.length} missing targets`)

  const javascript = packaged.filter(file => file.path.endsWith('.js'))
  const jsByPath = new Map(javascript.map(file => [file.path, file]))
  const requires = new Map()
  const syntaxErrors = []
  const unsafeBindings = []
  const missingRequires = []
  const crossPackageRequires = []
  const subpackageOf = filename => subpackageRoots.find(root => filename.startsWith(root))
  let jsLines = 0
  let relativeRequireReferences = 0
  for (const file of javascript) {
    const ownerPackage = subpackageOf(file.path)
    const children = new Set()
    requires.set(file.path, children)
    const code = readFileSync(file.filename, 'utf8')
    jsLines += code.split(/\r?\n/).length
    try {
      // Parse only. Running a page would require the actual WeChat runtime.
      void new vm.Script(code, { filename: file.path })
      for (const issue of asyncBindingIssues(code))
        unsafeBindings.push(`${file.path}:${issue}`)
    }
    catch (error) {
      syntaxErrors.push({ path: file.path, message: error.message })
    }
    for (const match of code.matchAll(/\brequire\s*\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g)) {
      relativeRequireReferences += 1
      const reference = match[2]
      const target = packagedTarget(file.filename, reference)
      const candidates = target ? [target, `${target}.js`, `${target}.json`, path.join(target, 'index.js')] : []
      const resolved = candidates.find(filename => existsSync(filename) && statSync(filename).isFile())
      if (!resolved) {
        missingRequires.push({ owner: file.path, reference })
      }
      else {
        const child = normalize(path.relative(output, resolved))
        const targetPackage = subpackageOf(child)
        if (targetPackage && targetPackage !== ownerPackage)
          crossPackageRequires.push({ owner: file.path, target: child })
        if (resolved.endsWith('.js'))
          children.add(child)
      }
    }
  }
  check('javascriptSyntax', syntaxErrors.length === 0, `${javascript.length} JS files parsed; ${syntaxErrors.length} syntax errors`)
  check('asyncBindingNames', unsafeBindings.length === 0, unsafeBindings.join(', ') || 'no block binding hides a referenced name after async lowering')
  check('relativeJavascriptRequires', missingRequires.length === 0, `${relativeRequireReferences} literal relative require references; ${missingRequires.length} missing targets`)
  check('synchronousSubpackageRequires', crossPackageRequires.length === 0, crossPackageRequires.length
    ? crossPackageRequires.map(({ owner, target }) => `${owner} → ${target}`).join(', ')
    : 'all literal relative requires stay in the current package or resolve to the main package')
  const entries = ['app.js', ...expectedTabs.map(tab => `${tab}.js`), 'pages/search/index.js']
  const entryDependencies = entries.filter(entry => jsByPath.has(entry)).map((entry) => {
    const reachable = new Set([entry])
    for (const filename of reachable) {
      for (const child of requires.get(filename))
        reachable.add(child)
    }
    const bytes = [...reachable].reduce((total, filename) => total + jsByPath.get(filename).bytes, 0)
    return { entry, jsFiles: reachable.size, bytes }
  })
  const publicFile = file => ({ path: file.path, bytes: file.bytes })
  return {
    output,
    passed: errors.length === 0,
    limits: { mainBytesExclusive: mainLimitBytes, mediaBytesInclusive: mediaLimitBytes },
    package: {
      totalFiles: files.length,
      totalBytesIncludingMetadata: sum(files),
      excludedMetadata: files.filter(file => metadata.has(file.path)).map(publicFile),
      packagedFiles: packaged.length,
      packagedBytes: sum(packaged),
      mainFiles: main.length,
      mainBytes: sum(main),
      subpackageRoots,
      byTopLevelDirectory: totalsBy(main, file => file.path.includes('/') ? file.path.split('/')[0] : '(root)'),
      byExtension: totalsBy(main, file => path.extname(file.path).toLowerCase() || '(none)'),
      largestFiles: [...packaged].sort((left, right) => right.bytes - left.bytes).slice(0, 20).map(publicFile),
    },
    javascript: { files: javascript.length, bytes: sum(javascript), lines: jsLines, syntaxErrors, relativeRequireReferences, missingRequires, crossPackageRequires, entryDependencies },
    media: { files: media.length, bytes: sum(media), oversizedFiles: oversizedMedia.map(publicFile) },
    routes: { sourcePages: expectedPages.length, compiledPages: compiledPages.size, tabBarPages: expectedTabs.length, missingPages, missingTabs },
    components: { references: componentReferences, missingTargets: missingComponents },
    checks,
    errors,
    limitations: [
      'Package sizes use filesystem bytes and exclude the two root project configuration files; WeChat upload measurements may differ.',
      'JS bytes and line counts are diagnostic statistics, not proof of minification. Production compiler configuration and Developer Tools scans must also be checked.',
      'Dependency inspection covers local usingComponents and literal relative require calls; external plugins and dynamic expressions are not resolved.',
      'Entry byte totals count each reachable JS module once per entry. These overlapping sets exclude components injected by the platform, assets and network requests; they are not timings.',
      'Syntax and file checks do not execute components or verify page rendering, lifecycle, native APIs, real devices, or CloudBase services.',
    ],
  }
}

function main() {
  const options = argumentsFrom(process.argv.slice(2))
  const report = inspect(options.output)
  if (options.report) {
    mkdirSync(path.dirname(options.report), { recursive: true })
    writeFileSync(options.report, `${JSON.stringify(report, null, 2)}\n`)
  }
  console.log(`WeChat build quality: ${report.passed ? 'PASS' : 'FAIL'}`)
  console.log(`Main package: ${report.package.mainBytes} B; packaged total: ${report.package.packagedBytes} B (project metadata excluded).`)
  console.log(`JS: ${report.javascript.files} files, ${report.javascript.bytes} B, ${report.javascript.lines} lines (diagnostic only).`)
  for (const check of report.checks)
    console.log(`${check.passed ? 'PASS' : 'FAIL'} ${check.name}: ${check.detail}`)
  for (const file of report.media.oversizedFiles)
    console.log(`Oversized media: ${file.path} (${file.bytes} B)`)
  console.log('Static build checks only; page rendering, native interactions, real devices, and live CloudBase are not verified.')
  if (options.report)
    console.log(`JSON report: ${options.report}`)
  if (!report.passed)
    process.exitCode = 1
}

try {
  main()
}
catch (error) {
  console.error(`WeChat build quality check failed: ${error.message}`)
  process.exitCode = 1
}
