// Offline H5 smoke checks. Parameterized pages still need their real entry flows.
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const process = require('node:process')

const origin = 'http://127.0.0.1:18496'
const redirects = new Map([
  ['pages/search/index', '/pages/assistant/query'],
  ['pages/academic/timetable', '/pages/timetable/index?source=personal'],
])

function inspectPage(body) {
  // eslint-disable-next-line unicorn/prefer-dom-node-text-content -- Hidden controls must not make a blank screen pass.
  const excerpt = body.innerText.trim().slice(0, 100)
  const paper = getComputedStyle(body).getPropertyValue('--ny-paper').trim()
  const brokenImages = [...body.querySelectorAll('img[src]')].filter(image => image.getBoundingClientRect().width && image.complete && !image.naturalWidth).length
  const overflow = []
  const small = []
  for (const el of body.querySelectorAll('uni-text, uni-button, uni-input, uni-textarea, [role="button"]')) {
    const rect = el.getBoundingClientRect()
    if (!rect.width || !rect.height || el.closest('.wd-popup'))
      continue
    const label = (el.getAttribute('aria-label') || el.textContent || el.className).trim().slice(0, 32)
    if ((rect.left < -2 || rect.right > innerWidth + 2) && !el.closest('uni-scroll-view,.uni-scroll-view'))
      overflow.push(label)
    if (el.matches('uni-button,[role="button"]') && Math.min(rect.width, rect.height) < 31)
      small.push(label)
  }
  return { width: document.documentElement.scrollWidth, height: body.scrollHeight, excerpt, paper, brokenImages, overflow, small }
}

// Exercise the compiled uni storage adapter, which repository-only tests cannot see.
async function checkBookshop(page) {
  const review = page.locator('.reviews:visible')
  const button = label => review.locator('uni-button').filter({ hasText: label })
  const content = '窗边留了两张自习桌。'
  const saved = review.locator('.row .copy').filter({ hasText: content })
  await page.locator('.place-row').filter({ hasText: '演示 · 校园书屋' }).tap()
  await review.locator('.count,.error').first().waitFor()
  if (await review.locator('.error').count())
    throw new Error('Workshop reviews failed to load on the compiled H5 page')
  await button('同学甲').tap()
  await button('写评价').tap()
  await button('4 分').tap()
  await review.locator('textarea').fill(content)
  await button('保存评价').tap()
  await saved.waitFor()
  await page.reload()
  await saved.waitFor()
  await button('同学乙').tap()
  await button('举报评价').waitFor()
  if (await button('撤回我的评价').count())
    throw new Error('Another student can withdraw the review')
  await button('同学甲').tap()
  await button('撤回我的评价').tap()
  await page.locator('uni-modal .uni-modal__btn_primary').tap()
  await review.getByText('暂无公开评价').waitFor()
  await page.reload()
  await review.getByText('暂无公开评价').waitFor()
  if (await saved.count())
    throw new Error('Withdrawn workshop review was restored')
}

// Simulate a shorter visual area. This does not exercise a native input method.
async function checkAssistantViewport(page, body) {
  const viewport = page.viewportSize()
  const input = body.locator('.field input')
  const draft = '907 去哪里坐？'
  await input.fill(draft)
  // The 72px dock and the input must leave the last row of shortcuts reachable
  // on both sides of the compact welcome layout, including keyboard resizes.
  const heights = [viewport.width === 320 ? 422 : 606, 380, 352, 401, 505, 590, 651, 667, 737, viewport.height]
  for (const height of heights) {
    await page.setViewportSize({ ...viewport, height })
    const visible = await body.evaluate((root) => {
      const composer = root.querySelector('.composer').getBoundingClientRect()
      const content = root.querySelector('.assistant-content').getBoundingClientRect()
      const targets = [...root.querySelectorAll('.welcome-mark .mark, .heading, .example')]
      return composer.bottom <= window.innerHeight + 1 && targets.length === 6 && targets.every((target) => {
        const box = target.getBoundingClientRect()
        return box.width > 0 && box.height > 0 && box.top >= content.top - 1 && box.bottom <= composer.top + 1
      })
    })
    if (!visible)
      throw new Error(`Assistant content clipped at ${viewport.width} × ${height}`)
    if (await input.inputValue() !== draft)
      throw new Error('Assistant lost the draft after resizing')
  }
  return heights
}

// Exercise the compiled button adapter. Its mousedown payload differs from a DOM MouseEvent.
async function checkPhotoOrder(page, body, root) {
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), body.locator('.local-photo-add').tap()])
  await picker.setFiles(['home', 'profile', 'community'].map(name => path.join(root, 'static/tabbar', `${name}-active.png`)))
  const grid = body.locator('.post-photo-grid')
  const handle = grid.locator('.post-photo-handle:not([disabled])').nth(2)
  await handle.waitFor()
  await grid.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }))
  const sources = () => grid.locator('img').evaluateAll(images => images.map(image => image.src))
  const initial = await sources()
  if (initial.length !== 3 || !initial.every(Boolean) || new Set(initial).size !== 3)
    throw new Error('Three distinct draft photos were expected')
  const start = await handle.boundingBox()
  const end = await grid.locator('.post-photo-tile').first().boundingBox()
  for (const action of ['right', 'blur', 'left']) {
    const button = action === 'right' ? 'right' : 'left'
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down({ button })
    // A drop near the lower edge also detects a misplaced navigation-bar offset.
    await page.mouse.move(end.x + end.width / 2, end.y + end.height - 12, { steps: 12 })
    if (action === 'blur') {
      await page.evaluate(() => window.dispatchEvent(new Event('blur')))
      if (await grid.locator('.dragging,.target').count())
        throw new Error('A cancelled drag must release the selected tile')
    }
    await page.mouse.up({ button })
    const order = (await sources()).map(source => initial.indexOf(source) + 1)
    if (order.join() !== (action === 'left' ? '3,1,2' : '1,2,3'))
      throw new Error(`Unexpected photo order after ${action} drag: ${order.join()}`)
  }
}

async function checkDockMotion(page) {
  const items = page.locator('.jy-dock .uni-tabbar__item')
  const landings = []
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.locator('.jy-dock:not(.jy-quiet)').waitFor()
  // Press and landing must not compete for the same transform during repeated taps.
  for (const index of [0, 1, 2, 3, 4]) {
    await items.nth(index).tap()
    await page.locator(`.jy-dock [data-slot="${index}"][aria-current="page"]`).waitFor()
    const moving = await items.evaluateAll(tabs => tabs.flatMap((tab, i) => {
      const icon = tab.querySelector('.uni-tabbar__icon')
      const image = icon.querySelector('img')
      if (getComputedStyle(icon).animationName !== 'none')
        throw new Error('Tab press and landing share the same layer')
      const name = getComputedStyle(image).animationName
      return name === 'none' ? [] : [{ i, name }]
    }))
    if (moving.length !== 1 || moving[0].i !== index)
      throw new Error(`Expected a single landing on tab ${index}`)
    landings.push(moving[0].name)
  }
  if (new Set(landings).size !== 5)
    throw new Error('Missing distinct landing for one or more tabs')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.locator('.jy-dock.jy-quiet').waitFor()
  await items.first().tap()
  await page.locator('.jy-dock [data-slot="0"][aria-current="page"]').waitFor()
  if (await page.locator('.jy-dock').evaluate(bar => bar.getAnimations({ subtree: true }).length))
    throw new Error('Reduced motion must keep the active tab still')
  return landings
}

async function check(browser, root, destination, row, workshop) {
  const { route, width, theme } = row
  const issues = []
  const screen = `${[width, theme, route.slice(6).replaceAll('/', '-')].join('-')}.png`
  const record = { ...row, screen, issues }
  const page = await browser.newPage({
    viewport: { width, height: width === 320 ? 590 : 844 },
    colorScheme: theme,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    isMobile: true,
    hasTouch: true,
    serviceWorkers: 'block',
  })
  try {
    page.setDefaultTimeout(9000)
    page.on('pageerror', error => issues.push(error.message.slice(0, 160)))
    await page.route('**/*', async (request) => {
      const url = new URL(request.request().url())
      if (url.origin !== origin) {
        issues.push('unexpected external request')
        return request.abort()
      }
      let file
      try {
        const name = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)
        file = await fs.realpath(path.resolve(root, `.${name}`))
        if (!file.startsWith(root + path.sep) || !(await fs.stat(file)).isFile())
          throw new Error('missing')
      }
      catch {
        issues.push(`missing local asset ${url.pathname}`)
        return request.fulfill({ status: 404 })
      }
      return request.fulfill({ path: file })
    })
    const expected = redirects.get(route) || `/${route}`
    await page.goto(`${origin}/#/${route}`)
    await page.waitForURL(url => url.hash === `#${expected}`)
    const body = page.locator('uni-page:visible uni-page-body').last()
    await body.waitFor({ state: 'attached' })
    await page.evaluate(() => document.fonts.ready.then(() => true))
    await page.waitForTimeout(450)
    let view = await body.evaluate(inspectPage)
    if (/正在读取|正在加载|加载中/.test(view.excerpt) || !view.excerpt) {
      await page.waitForTimeout(1200)
      view = await body.evaluate(inspectPage)
    }
    record.view = view
    record.actual = new URL(page.url()).hash.slice(1)
    if (record.actual !== expected)
      issues.push('unexpected navigation')
    if (!view.excerpt || /正在读取|正在加载|加载中/.test(view.excerpt))
      issues.push('empty or still loading')
    if (view.brokenImages)
      issues.push('broken image')
    if (!view.paper)
      issues.push('missing theme color')
    if (view.width > width || view.overflow.length)
      issues.push('horizontal overflow')
    await page.screenshot({ path: path.join(destination, screen), animations: 'disabled' })
    if (route === 'pages/index') {
      const icons = await page.evaluate(async () => (await document.fonts.load('19px wd-icons')).length)
      if (icons !== 1)
        issues.push('expected one offline Wot icon font')
      // This context has no prior visit, course selection or student account.
      const start = body.locator('.daily-card').filter({ hasText: '选择专业' })
      await start.tap({ timeout: 4000 })
      await page.locator('uni-page:visible .class-option').first().waitFor({ timeout: 4000 })
      record.firstVisit = 'major-selection'
    }
    if (route === 'pages/publish') {
      await checkPhotoOrder(page, body, root)
      record.photoOrder = true
    }
    if (route === 'pages/assistant/index')
      record.assistantHeights = await checkAssistantViewport(page, body)
    if (route === 'pages/profile')
      record.dockLandings = await checkDockMotion(page)
    if (workshop && route === 'pages/nearby/index') {
      await checkBookshop(page)
      record.bookshop = true
    }
  }
  catch (error) {
    issues.push(error.message.slice(0, 300))
  }
  finally {
    await page.close()
  }
  return record
}

async function main() {
  const [build, output, mode] = process.argv.slice(2)
  if (!build || !output || (mode && mode !== '--workshop'))
    throw new Error('Usage: node scripts/verify-h5-routes.cjs <local H5 build> <new evidence directory> [--workshop]')
  const { chromium } = require(process.env.JY_PLAYWRIGHT || 'playwright')
  const root = await fs.realpath(build)
  const index = await fs.readFile(path.join(root, 'index.html'))
  const config = JSON.parse(await fs.readFile(path.join(__dirname, '../src/pages.json'), 'utf8'))
  const routes = [...config.pages, ...config.subPackages.flatMap(group => group.pages.map(page => ({ ...page, path: `${group.root}/${page.path}` })))]
  const jobs = routes.flatMap(page => [320, 390].flatMap(width => ['light', 'dark'].map(theme => ({
    route: page.path,
    title: page.style.navigationBarTitleText,
    width,
    theme,
  }))))
  const total = jobs.length
  const results = []
  await fs.mkdir(output)
  const browser = await chromium.launch({ executablePath: process.env.JY_CHROMIUM })
  try {
    async function worker() {
      while (jobs.length)
        results.push(await check(browser, root, output, jobs.shift(), mode === '--workshop'))
    }
    await Promise.all(Array.from({ length: 3 }, worker))
  }
  finally {
    await browser.close()
  }
  results.sort((a, b) => a.screen.localeCompare(b.screen))
  for (const row of results) {
    const peer = results.find(other => other.route === row.route && other.width === row.width && other.theme !== row.theme)
    if (row.view?.paper && row.view.paper === peer?.view?.paper)
      row.issues.push('dark and light themes share the same page color')
  }
  const failed = results.filter(row => row.issues.length)
  const summary = { browser: browser.version(), entrySha256: createHash('sha256').update(index).digest('hex'), routes: routes.length, total, checked: results.length, failed: failed.length }
  if (mode === '--workshop')
    summary.bookshop = results.filter(row => row.bookshop).length
  await fs.writeFile(path.join(output, 'report.json'), `${JSON.stringify({ summary, results }, null, 2)}\n`)
  console.log(summary)
  for (const row of failed)
    console.error(row.screen, row.issues)
  if (failed.length || total !== results.length || routes.length === 0 || (mode === '--workshop' && !summary.bookshop))
    process.exitCode = 1
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
